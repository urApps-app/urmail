package mailbox

// Batched preview fetch (RFC 8970 PREVIEW primary path with split body-fetch
// fallback).
//
// When the IMAP server advertises the RFC 8970 PREVIEW capability, one batched
// command fetches cached server-side previews:
//
//	TAG UID FETCH 1,2,3 (UID PREVIEW (FUZZY))
//
// Returned strings pass through the Go text sanitizer so newsletter noise and
// Markdown placeholders are removed. For any UID where PREVIEW is NIL or
// sanitizes to empty — or when the server does not advertise PREVIEW or
// rejects the command — a single batched split body-fetch downloads only the
// snippet headers and the first TEXT bytes:
//
//	TAG UID FETCH 1,2,3 (BODY.PEEK[HEADER.FIELDS (CONTENT-TYPE
//	     CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT]<0.16384>)
//
// FETCH attributes are matched by section name rather than wire position so
// arbitrary RFC 3501 attribute ordering is handled safely, and BODY.PEEK keeps
// the \Seen flag untouched. A failed or truncated snippet simply stays empty;
// a listing never fails because of a snippet.

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"strconv"
	"strings"
	"time"
)

// attachPreviews fills the preview snippet of every summary, preferring RFC
// 8970 PREVIEW (FUZZY) when advertised and falling back to bounded body-head
// extraction for missing UIDs or servers without PREVIEW. A non-fatal snippet
// rejection never fails the listing.
func (c *imapConn) attachPreviews(ctx context.Context, summaries []MessageSummary) error {
	if len(summaries) == 0 {
		return nil
	}
	uids := make([]uint32, 0, len(summaries))
	for _, summary := range summaries {
		if summary.UID != 0 {
			uids = append(uids, summary.UID)
		}
	}
	if len(uids) == 0 {
		return nil
	}

	previews := make(map[uint32]string, len(uids))
	fallbackUIDs := uids

	hasPreview, capErr := c.supportsPreview(ctx)
	if capErr != nil {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		if c.closed {
			return capErr
		}
		hasPreview = false
	}

	if hasPreview {
		serverPreviews, err := c.uidFetchServerPreviews(ctx, uids)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if c.closed {
				return err
			}
			// Tagged rejection (NO/BAD) on PREVIEW (FUZZY): fall back for all UIDs.
		} else {
			missing := make([]uint32, 0, len(uids))
			for _, uid := range uids {
				if p := serverPreviews[uid]; p != "" {
					previews[uid] = p
				} else {
					missing = append(missing, uid)
				}
			}
			fallbackUIDs = missing
		}
	}

	if len(fallbackUIDs) > 0 {
		bodyPreviews, err := c.uidFetchPreviews(ctx, fallbackUIDs)
		if err != nil {
			if ctx.Err() != nil {
				return ctx.Err()
			}
			if c.closed {
				return err
			}
			// Non-fatal tagged rejection: preserve any server previews already fetched.
		} else {
			for uid, p := range bodyPreviews {
				if p != "" {
					previews[uid] = p
				}
			}
		}
	}

	for i := range summaries {
		if preview, ok := previews[summaries[i].UID]; ok {
			summaries[i].Preview = preview
		}
	}
	return nil
}

// supportsPreview queries IMAP CAPABILITY to check whether the server
// advertises RFC 8970 PREVIEW support.
func (c *imapConn) supportsPreview(ctx context.Context) (_ bool, resultErr error) {
	defer func() { c.finishIMAPError(ctx, resultErr) }()
	finish := c.guardIO(ctx)
	defer finish()
	if err := ctx.Err(); err != nil {
		return false, err
	}
	tag := c.nextTag()
	if _, err := io.WriteString(c.conn, tag+" CAPABILITY\r\n"); err != nil {
		return false, err
	}
	supported := false
	for {
		line, err := c.r.ReadString('\n')
		if err != nil {
			return false, err
		}
		line = strings.TrimRight(line, "\r\n")
		if len(line) >= len("* CAPABILITY ") && strings.EqualFold(line[:len("* CAPABILITY ")], "* CAPABILITY ") {
			if capabilityListHasPreview(line[len("* CAPABILITY "):]) {
				supported = true
			}
			continue
		}
		if strings.HasPrefix(line, tag+" OK") {
			if code := extractCapabilityCode(line); code != "" && capabilityListHasPreview(code) {
				supported = true
			}
			return supported, nil
		}
		if strings.HasPrefix(line, tag+" ") {
			return false, imapCommandRejected("capability: " + strings.TrimSpace(line))
		}
	}
}

func capabilityListHasPreview(caps string) bool {
	for _, token := range strings.Fields(caps) {
		if strings.EqualFold(token, "PREVIEW") || strings.EqualFold(token, "PREVIEW=FUZZY") {
			return true
		}
	}
	return false
}

func extractCapabilityCode(line string) string {
	upper := strings.ToUpper(line)
	const prefix = "[CAPABILITY "
	start := strings.Index(upper, prefix)
	if start < 0 {
		return ""
	}
	rest := line[start+len(prefix):]
	end := strings.IndexByte(rest, ']')
	if end < 0 {
		return ""
	}
	return rest[:end]
}

// uidFetchServerPreviews fetches RFC 8970 PREVIEW (FUZZY) strings in one
// batched IMAP command and runs each non-NIL value through snippetFromPlainText.
func (c *imapConn) uidFetchServerPreviews(ctx context.Context, uids []uint32) (_ map[uint32]string, resultErr error) {
	defer func() { c.finishIMAPError(ctx, resultErr) }()
	if len(uids) == 0 {
		return map[uint32]string{}, nil
	}
	finish := c.guardIO(ctx)
	defer finish()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	tag := c.nextTag()
	command := fmt.Sprintf("%s UID FETCH %s (UID PREVIEW (FUZZY))\r\n", tag, formatUIDSet(uids))
	if _, err := io.WriteString(c.conn, command); err != nil {
		return nil, err
	}
	previews := make(map[uint32]string, len(uids))
	for {
		line, err := c.readBoundedLogicalLine(previewFetchBytes)
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(line, tag+" OK") {
			return previews, nil
		}
		if strings.HasPrefix(line, tag+" ") {
			return nil, imapCommandRejected("server preview fetch: " + strings.TrimSpace(line))
		}
		payload, ok := extractFetchPayload(line)
		if !ok {
			continue
		}
		attrs := parseFetchAttrs(payload)
		uid, uidErr := parseUID(attrs["UID"])
		if uidErr != nil {
			continue
		}
		previewBytes, ok := parsePreviewAttr(attrs["PREVIEW"])
		if !ok {
			continue
		}
		if cleaned := snippetFromPlainText(string(previewBytes)); cleaned != "" {
			previews[uid] = cleaned
		}
	}
}

// uidFetchPreviews runs the single batched snippet command for the given
// UIDs and maps every UID to its extracted preview text. FETCH attributes
// are matched by their section name (BODY[HEADER...] vs BODY[TEXT]...) so
// arbitrary RFC 3501 response ordering is handled cleanly.
func (c *imapConn) uidFetchPreviews(ctx context.Context, uids []uint32) (_ map[uint32]string, resultErr error) {
	defer func() { c.finishIMAPError(ctx, resultErr) }()
	if len(uids) == 0 {
		return map[uint32]string{}, nil
	}
	finish := c.guardIO(ctx)
	defer finish()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	perMessage := previewFetchBytes
	if budget := previewPageBytes / len(uids); budget < perMessage {
		perMessage = max(budget, previewMinFetchBytes)
	}
	tag := c.nextTag()
	command := fmt.Sprintf("%s UID FETCH %s (BODY.PEEK[HEADER.FIELDS (CONTENT-TYPE CONTENT-TRANSFER-ENCODING)] BODY.PEEK[TEXT]<0.%d>)\r\n",
		tag, formatUIDSet(uids), perMessage)
	if _, err := io.WriteString(c.conn, command); err != nil {
		return nil, err
	}
	previews := make(map[uint32]string, len(uids))
	for {
		line, err := c.readBoundedLogicalLine(perMessage)
		if err != nil {
			return nil, err
		}
		if strings.HasPrefix(line, tag+" OK") {
			return previews, nil
		}
		if strings.HasPrefix(line, tag+" ") {
			return nil, imapCommandRejected("preview fetch: " + strings.TrimSpace(line))
		}
		payload, ok := extractFetchPayload(line)
		if !ok {
			continue
		}
		attrs := parseFetchAttrs(payload)
		uid, uidErr := parseUID(attrs["UID"])
		if uidErr != nil {
			continue
		}
		var header, text []byte
		for key, val := range attrs {
			switch {
			case strings.HasPrefix(key, "BODY[HEADER"):
				header = fetchAttrBytes(val)
			case strings.HasPrefix(key, "BODY[TEXT]"):
				text = fetchAttrBytes(val)
			}
		}
		if len(text) == 0 {
			continue
		}
		previews[uid] = previewFromRaw(previewHead(header, text))
	}
}

// readBoundedLogicalLine reads one IMAP logical response line, replacing each
// {n} literal with a byte-exact quoted string capped at maxKeep bytes while
// discarding excess octets on the wire.
func (c *imapConn) readBoundedLogicalLine(maxKeep int) (string, error) {
	var b strings.Builder
	sawLiteral := false
	emptyAfterLiteral := 0
	for {
		line, err := c.r.ReadString('\n')
		if err != nil {
			return "", err
		}
		line = strings.TrimRight(line, "\r\n")
		rawSize, hasLit := parseTrailingLiteralLine(line, !sawLiteral)
		if !hasLit {
			if sawLiteral && strings.TrimSpace(line) == "" && emptyAfterLiteral < 4 {
				emptyAfterLiteral++
				continue
			}
			b.WriteString(line)
			return b.String(), nil
		}
		if rawSize > maxIMAPLiteral {
			return "", fmt.Errorf("imap literal exceeds %d bytes", maxIMAPLiteral)
		}
		litSize := int(rawSize)
		sawLiteral = true
		emptyAfterLiteral = 0
		cut := strings.LastIndex(line, "{")
		b.WriteString(line[:cut])
		buf, err := c.readBoundedLiteral(litSize, maxKeep)
		if err != nil {
			return "", err
		}
		b.WriteString(quoteIMAPBytes(buf))
	}
}

// quoteIMAPBytes encodes arbitrary raw octets as an IMAP quoted string without
// UTF-8 rune decoding so legacy 8-bit charsets (e.g. GBK, ISO-8859-1) survive
// round-tripping through splitTopLevel and readIMAPString byte-for-byte.
func quoteIMAPBytes(buf []byte) string {
	var b strings.Builder
	b.Grow(len(buf) + 2)
	b.WriteByte('"')
	for _, ch := range buf {
		if ch == '\\' || ch == '"' {
			b.WriteByte('\\')
		}
		b.WriteByte(ch)
	}
	b.WriteByte('"')
	return b.String()
}

// parsePreviewAttr unwraps both flat RFC 8970 PREVIEW values (`"..."`, `NIL`)
// and parenthesized algorithm-tagged values (`(FUZZY "...")`, `(FUZZY NIL)`,
// `(LAZY "...")`) emitted by Dovecot 2.3+. Missing, NIL, or empty values return
// (nil, false) so the caller falls back to body-head extraction.
func parsePreviewAttr(raw string) ([]byte, bool) {
	val := strings.TrimSpace(raw)
	if val == "" || strings.EqualFold(val, "NIL") {
		return nil, false
	}
	if inner, ok := stripOuterParens(val); ok {
		parts := splitTopLevel(inner)
		val = ""
		for i := 1; i < len(parts); i += 2 {
			cand := strings.TrimSpace(parts[i])
			if cand != "" && !strings.EqualFold(cand, "NIL") {
				val = cand
				break
			}
		}
		if val == "" {
			return nil, false
		}
	}
	data := fetchAttrBytes(val)
	if len(data) == 0 {
		return nil, false
	}
	return data, true
}

// fetchAttrBytes decodes one FETCH attribute value (NIL, quoted string or atom)
// back into raw bytes.
func fetchAttrBytes(val string) []byte {
	trimmed := strings.TrimSpace(val)
	if trimmed == "" || strings.EqualFold(trimmed, "NIL") {
		return nil
	}
	if strings.HasPrefix(trimmed, "\"") {
		if decoded, _, ok := readIMAPString(trimmed); ok {
			return []byte(decoded)
		}
	}
	return []byte(trimmed)
}

// previewHead joins the fetched header-fields literal and the text literal
// into the head-of-message shape previewFromRaw expects.
func previewHead(headerFields, text []byte) []byte {
	raw := make([]byte, 0, len(headerFields)+4+len(text))
	raw = append(raw, headerFields...)
	raw = append(raw, '\r', '\n', '\r', '\n')
	raw = append(raw, text...)
	return raw
}

// readBoundedLiteral reads one literal of the declared size while keeping at
// most keep bytes; the remainder is discarded so a server that ignores the
// partial fetch cannot inflate memory.
func (c *imapConn) readBoundedLiteral(size, keep int) ([]byte, error) {
	if size <= 0 {
		return nil, nil
	}
	if keep > size {
		keep = size
	}
	buf := make([]byte, keep)
	if _, err := io.ReadFull(c.r, buf); err != nil {
		return nil, err
	}
	if rest := int64(size - keep); rest > 0 {
		if _, err := io.CopyN(io.Discard, c.r, rest); err != nil {
			return nil, err
		}
	}
	return buf, nil
}

// isPreviewTimeout reports whether an optional preview fetch error was caused
// by the preview budget or socket I/O timeout rather than a disconnect.
func isPreviewTimeout(err error, deadline time.Time) bool {
	if errors.Is(err, context.DeadlineExceeded) || !time.Now().Before(deadline) {
		return true
	}
	var netErr net.Error
	return errors.As(err, &netErr) && netErr.Timeout()
}

// parseFetchUID extracts the UID attribute of a FETCH response line.
func parseFetchUID(line string) (uint32, bool) {
	match := fetchUIDPattern.FindStringSubmatch(line)
	if match == nil {
		return 0, false
	}
	uid, err := strconv.ParseUint(match[1], 10, 32)
	if err != nil {
		return 0, false
	}
	return uint32(uid), true
}
