package mailbox

import (
	"bytes"
	"cmp"
	"context"
	"fmt"
	"io"
	"slices"
	"strconv"
	"strings"
	"time"

	"golang.org/x/net/html/charset"
)

const (
	// MaxFullAttachmentScanUIDs is the candidate count up to which attachment
	// filtering scans every matching UID to compute an exact total and preserve
	// full-folder conversation indexing. Above this threshold, paginated listing
	// switches to a newest-first early-exit BODYSTRUCTURE scan.
	MaxFullAttachmentScanUIDs = 2000

	// attachmentBatchSize is the number of UIDs fetched per BODYSTRUCTURE batch.
	attachmentBatchSize = 500
)

// attachmentScanBudget bounds how long a single paginated BODYSTRUCTURE scan
// may run before returning the matches found so far. Checked strictly between
// batches so an in-flight IMAP command is never aborted mid-stream.
var attachmentScanBudget = 4 * time.Second

type attachmentScanBudgetKey struct{}

// withAttachmentScanBudget attaches a soft per-folder attachment scan budget to
// ctx without introducing a canceling deadline that would abort the shared IMAP
// connection mid-read.
func withAttachmentScanBudget(ctx context.Context, budget time.Duration) context.Context {
	if budget <= 0 {
		return ctx
	}
	return context.WithValue(ctx, attachmentScanBudgetKey{}, budget)
}

func resolveAttachmentScanDeadline(ctx context.Context) time.Time {
	budget := attachmentScanBudget
	if override, ok := ctx.Value(attachmentScanBudgetKey{}).(time.Duration); ok && override > 0 && override < budget {
		budget = override
	}
	deadline := time.Now().Add(budget)
	if ctxDeadline, ok := ctx.Deadline(); ok {
		// Leave headroom before the hard context deadline so we stop cleanly
		// between IMAP batches instead of timing out mid-command.
		if safe := ctxDeadline.Add(-500 * time.Millisecond); safe.Before(deadline) {
			deadline = safe
		}
	}
	return deadline
}

type attachmentPageResult struct {
	page        []uint32
	nextCursor  uint32
	total       int
	cursorReset bool
	truncated   bool
}

// MIME metadata is read from Dovecot BODYSTRUCTURE, never inferred from a
// message subject, top-level Content-Type, or an untrusted cached flag.
func (c *imapConn) filterAttachmentUIDsWithFilter(ctx context.Context, uids []uint32, filenameFilter string) ([]uint32, error) {
	if len(uids) > 20000 {
		return nil, fmt.Errorf("%w: narrow attachment search to at most 20000 candidates", ErrInvalidSearchQuery)
	}
	var result []uint32
	for offset := 0; offset < len(uids); offset += attachmentBatchSize {
		end := min(offset+attachmentBatchSize, len(uids))
		batch := uids[offset:end]
		found, err := c.fetchAttachmentFlags(ctx, batch, filenameFilter)
		if err != nil {
			return nil, err
		}
		for _, uid := range batch {
			if found[uid] {
				result = append(result, uid)
			}
		}
	}
	return result, nil
}

// filterAttachmentUIDsPaginated scans orderedCandidates in batches of
// attachmentBatchSize, stopping as soon as enough attachment matches are found
// for the requested page (cursor/offset + limit + 1) or once the soft scan
// budget elapses between batches. Never returns ErrInvalidSearchQuery on large
// mailboxes.
func (c *imapConn) filterAttachmentUIDsPaginated(
	ctx context.Context,
	folder string,
	orderedCandidates []uint32,
	filenameFilter string,
	onlyUndated bool,
	cursorUID uint32,
	offset int,
	limit int,
) (attachmentPageResult, error) {
	if limit <= 0 {
		limit = DefaultPageSize
	}
	if offset < 0 {
		offset = 0
	}

	startIdx := 0
	skip := offset
	cursorReset := false
	if cursorUID != 0 {
		skip = 0
		foundCursor := false
		for i, uid := range orderedCandidates {
			if uid == cursorUID {
				startIdx = i + 1
				foundCursor = true
				break
			}
		}
		if !foundCursor {
			startIdx = 0
			cursorReset = true
		}
	}
	if startIdx >= len(orderedCandidates) {
		return attachmentPageResult{cursorReset: cursorReset}, nil
	}

	scanUIDs := orderedCandidates[startIdx:]
	need := skip + limit + 1
	scanDeadline := resolveAttachmentScanDeadline(ctx)

	var matched []uint32
	truncated := false
	for pos := 0; pos < len(scanUIDs); pos += attachmentBatchSize {
		if pos > 0 && !time.Now().Before(scanDeadline) {
			truncated = true
			break
		}
		if err := ctx.Err(); err != nil {
			return attachmentPageResult{}, err
		}
		end := min(pos+attachmentBatchSize, len(scanUIDs))
		batch := scanUIDs[pos:end]
		found, err := c.fetchAttachmentFlags(ctx, batch, filenameFilter)
		if err != nil {
			return attachmentPageResult{}, err
		}
		var batchMatches []uint32
		for _, uid := range batch {
			if found[uid] {
				batchMatches = append(batchMatches, uid)
			}
		}
		if onlyUndated && len(batchMatches) > 0 {
			batchMatches, err = c.senderDateOrder(ctx, folder, batchMatches, false, false, true)
			if err != nil {
				return attachmentPageResult{}, err
			}
		}
		matched = append(matched, batchMatches...)
		if len(matched) >= need {
			if end < len(scanUIDs) {
				truncated = true
			}
			break
		}
	}

	if skip >= len(matched) {
		return attachmentPageResult{
			total:       len(matched),
			cursorReset: cursorReset,
			truncated:   truncated,
		}, nil
	}
	pageEnd := min(skip+limit, len(matched))
	page := matched[skip:pageEnd]
	var next uint32
	if len(matched) > pageEnd && len(page) > 0 {
		next = page[len(page)-1]
	}
	return attachmentPageResult{
		page:        page,
		nextCursor:  next,
		total:       len(matched),
		cursorReset: cursorReset,
		truncated:   truncated,
	}, nil
}

func (c *imapConn) fetchAttachmentFlags(ctx context.Context, uids []uint32, filenameFilter string) (map[uint32]bool, error) {
	finish := c.guardIO(ctx)
	defer finish()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	// Sort a copy ascending so compactUIDSet encodes contiguous ranges (e.g.
	// 37712:38211) even when the caller scans newest-first or server-sorted.
	wireUIDs := slices.Clone(uids)
	slices.Sort(wireUIDs)
	tag := c.nextTag()
	if _, err := fmt.Fprintf(c.conn, "%s UID FETCH %s (UID BODYSTRUCTURE)\r\n", tag, formatUIDSet(wireUIDs)); err != nil {
		return nil, err
	}
	needle := strings.ToLower(strings.TrimSpace(filenameFilter))
	result := map[uint32]bool{}
	for {
		line, err := c.readLogicalLine()
		if err != nil {
			return nil, err
		}
		if payload, ok := extractFetchPayload(line); ok {
			attrs := parseFetchAttrs(payload)
			uid, uidErr := parseUID(attrs["UID"])
			if uidErr == nil && attrs["BODYSTRUCTURE"] != "" {
				result[uid] = bodyStructureMatchesAttachment(attrs["BODYSTRUCTURE"], needle)
			}
		}
		if strings.HasPrefix(line, tag+" OK") {
			return result, nil
		}
		if strings.HasPrefix(line, tag+" ") {
			return nil, fmt.Errorf("attachment metadata: %w", io.ErrUnexpectedEOF)
		}
	}
}

// bodyStructureMatchesAttachment checks whether BODYSTRUCTURE contains a real
// MIME attachment and, when needleLower is non-empty, whether at least one
// decoded attachment filename (RFC 2047 / RFC 2231 `name` or `filename`
// parameter) contains needleLower.
func bodyStructureMatchesAttachment(raw, needleLower string) bool {
	if needleLower == "" {
		return bodyStructureHasAttachment(raw, 0)
	}
	var filenames []string
	has := collectAttachmentFilenames(raw, 0, &filenames)
	if !has {
		return false
	}
	for _, name := range filenames {
		if strings.Contains(strings.ToLower(name), needleLower) {
			return true
		}
	}
	return false
}

// RFC 3501 section 7.4.2: multipart extensions begin after the subtype;
// single-part extensions follow MD5 (text adds lines, message/rfc822 adds
// envelope, nested body and lines). Only actual MIME disposition/filename
// parameters count, including named inline attachments.
func bodyStructureHasAttachment(raw string, depth int) bool {
	if depth > 64 {
		return false
	}
	inner, ok := stripOuterParens(strings.TrimSpace(raw))
	if !ok {
		return false
	}
	parts := splitBodyStructure(inner)
	if len(parts) == 0 {
		return false
	}
	if strings.HasPrefix(parts[0], "(") {
		i := 0
		for i < len(parts) && strings.HasPrefix(parts[i], "(") {
			if bodyStructureHasAttachment(parts[i], depth+1) {
				return true
			}
			i++
		}
		return i+2 < len(parts) && attachmentDisposition(parts[i+2])
	}
	if len(parts) < 7 {
		return false
	}
	if mimeFilename(parts[2], "name") {
		return true
	}
	kind, sub := strings.ToUpper(nstring(parts[0])), strings.ToUpper(nstring(parts[1]))
	disposition := 8
	if kind == "TEXT" {
		disposition = 9
	}
	if kind == "MESSAGE" && sub == "RFC822" {
		if len(parts) > 8 && bodyStructureHasAttachment(parts[8], depth+1) {
			return true
		}
		disposition = 11
	}
	return len(parts) > disposition && attachmentDisposition(parts[disposition])
}

func collectAttachmentFilenames(raw string, depth int, out *[]string) bool {
	if depth > 64 {
		return false
	}
	inner, ok := stripOuterParens(strings.TrimSpace(raw))
	if !ok {
		return false
	}
	parts := splitBodyStructure(inner)
	if len(parts) == 0 {
		return false
	}
	if strings.HasPrefix(parts[0], "(") {
		has := false
		i := 0
		for i < len(parts) && strings.HasPrefix(parts[i], "(") {
			if collectAttachmentFilenames(parts[i], depth+1, out) {
				has = true
			}
			i++
		}
		if i+2 < len(parts) && collectDispositionFilenames(parts[i+2], out) {
			has = true
		}
		return has
	}
	if len(parts) < 7 {
		return false
	}
	has := false
	if names := extractParamFilenames(parts[2], "name"); len(names) > 0 {
		has = true
		*out = append(*out, names...)
	}
	kind, sub := strings.ToUpper(nstring(parts[0])), strings.ToUpper(nstring(parts[1]))
	disposition := 8
	if kind == "TEXT" {
		disposition = 9
	}
	if kind == "MESSAGE" && sub == "RFC822" {
		if len(parts) > 8 && collectAttachmentFilenames(parts[8], depth+1, out) {
			has = true
		}
		disposition = 11
	}
	if len(parts) > disposition && collectDispositionFilenames(parts[disposition], out) {
		has = true
	}
	return has
}

func collectDispositionFilenames(raw string, out *[]string) bool {
	inner, ok := stripOuterParens(raw)
	if !ok {
		return false
	}
	parts := splitTopLevel(inner)
	if len(parts) == 0 {
		return false
	}
	isAtt := strings.EqualFold(nstring(parts[0]), "attachment")
	if len(parts) > 1 {
		if names := extractParamFilenames(parts[1], "filename"); len(names) > 0 {
			*out = append(*out, names...)
			return true
		}
	}
	return isAtt
}

func attachmentDisposition(raw string) bool {
	inner, ok := stripOuterParens(raw)
	if !ok {
		return false
	}
	parts := splitTopLevel(inner)
	return len(parts) > 0 && (strings.EqualFold(nstring(parts[0]), "attachment") || len(parts) > 1 && mimeFilename(parts[1], "filename"))
}

func mimeFilename(raw, key string) bool {
	inner, ok := stripOuterParens(raw)
	if !ok {
		return false
	}
	p := splitTopLevel(inner)
	for i := 0; i+1 < len(p); i += 2 {
		name := strings.ToLower(nstring(p[i]))
		if (name == key || strings.HasPrefix(name, key+"*")) && nstring(p[i+1]) != "" {
			return true
		}
	}
	return false
}

// extractParamFilenames extracts and decodes RFC 2047 and RFC 2231 (including
// *0/*1/*0*/*1* continuations) parameter values for key ("name" or "filename")
// from an IMAP BODYSTRUCTURE parameter list.
func extractParamFilenames(raw, key string) []string {
	inner, ok := stripOuterParens(raw)
	if !ok {
		return nil
	}
	p := splitTopLevel(inner)
	var results []string
	type contPart struct {
		idx     int
		val     string
		encoded bool
	}
	var conts []contPart
	for i := 0; i+1 < len(p); i += 2 {
		name := strings.ToLower(nstring(p[i]))
		val := nstring(p[i+1])
		if val == "" {
			continue
		}
		if name == key {
			if decoded := strings.TrimSpace(decodeMIMEHeader(val)); decoded != "" {
				results = append(results, decoded)
			}
			continue
		}
		if !strings.HasPrefix(name, key+"*") {
			continue
		}
		suffix := name[len(key)+1:]
		if suffix == "" {
			if decoded := strings.TrimSpace(decodeRFC2231Value(val)); decoded != "" {
				results = append(results, decoded)
			}
			continue
		}
		encoded := strings.HasSuffix(suffix, "*")
		numStr := strings.TrimSuffix(suffix, "*")
		idx, err := strconv.Atoi(numStr)
		if err != nil || idx < 0 {
			continue
		}
		conts = append(conts, contPart{idx: idx, val: val, encoded: encoded})
	}
	if len(conts) > 0 {
		slices.SortFunc(conts, func(a, b contPart) int { return cmp.Compare(a.idx, b.idx) })
		anyEncoded := false
		for _, c := range conts {
			if c.encoded {
				anyEncoded = true
				break
			}
		}
		if anyEncoded {
			charsetLabel := ""
			var rawBytes bytes.Buffer
			for i, c := range conts {
				partVal := c.val
				if i == 0 && c.encoded {
					if cs, rest, ok := splitRFC2231Header(partVal); ok {
						charsetLabel = cs
						partVal = rest
					}
				}
				if c.encoded {
					rawBytes.Write(percentDecodeRFC2231(partVal))
				} else {
					rawBytes.WriteString(partVal)
				}
			}
			if decoded := strings.TrimSpace(decodeBytesWithCharset(rawBytes.Bytes(), charsetLabel)); decoded != "" {
				results = append(results, decoded)
			}
		} else {
			var joined strings.Builder
			for _, c := range conts {
				joined.WriteString(c.val)
			}
			if decoded := strings.TrimSpace(decodeMIMEHeader(joined.String())); decoded != "" {
				results = append(results, decoded)
			}
		}
	}
	return results
}

func splitRFC2231Header(val string) (charsetLabel, rest string, ok bool) {
	first := strings.IndexByte(val, '\'')
	if first < 0 {
		return "", "", false
	}
	second := strings.IndexByte(val[first+1:], '\'')
	if second < 0 {
		return "", "", false
	}
	return val[:first], val[first+1+second+1:], true
}

func decodeRFC2231Value(val string) string {
	cs, rest, ok := splitRFC2231Header(val)
	if !ok {
		return decodeMIMEHeader(string(percentDecodeRFC2231(val)))
	}
	return decodeBytesWithCharset(percentDecodeRFC2231(rest), cs)
}

func decodeBytesWithCharset(raw []byte, label string) string {
	label = strings.TrimSpace(label)
	if label == "" || strings.EqualFold(label, "utf-8") || strings.EqualFold(label, "utf8") || strings.EqualFold(label, "us-ascii") || strings.EqualFold(label, "ascii") {
		return string(raw)
	}
	r, err := charset.NewReaderLabel(label, bytes.NewReader(raw))
	if err != nil {
		return string(raw)
	}
	decoded, err := io.ReadAll(io.LimitReader(r, 4096))
	if err != nil {
		return string(raw)
	}
	return string(decoded)
}

func percentDecodeRFC2231(s string) []byte {
	out := make([]byte, 0, len(s))
	for i := 0; i < len(s); i++ {
		if s[i] == '%' && i+2 < len(s) {
			hi, ok1 := unhexByte(s[i+1])
			lo, ok2 := unhexByte(s[i+2])
			if ok1 && ok2 {
				out = append(out, (hi<<4)|lo)
				i += 2
				continue
			}
		}
		out = append(out, s[i])
	}
	return out
}

func unhexByte(b byte) (byte, bool) {
	switch {
	case b >= '0' && b <= '9':
		return b - '0', true
	case b >= 'a' && b <= 'f':
		return b - 'a' + 10, true
	case b >= 'A' && b <= 'F':
		return b - 'A' + 10, true
	default:
		return 0, false
	}
}

// Multipart body lists may be adjacent without whitespace on the wire.
func splitBodyStructure(raw string) []string {
	var normalized strings.Builder
	depth := 0
	quoted := false
	escaped := false
	for _, r := range raw {
		normalized.WriteRune(r)
		if quoted {
			switch {
			case escaped:
				escaped = false
			case r == '\\':
				escaped = true
			case r == '"':
				quoted = false
			}
			continue
		}
		switch r {
		case '"':
			quoted = true
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				normalized.WriteByte(' ')
			}
		}
	}
	return splitTopLevel(normalized.String())
}
