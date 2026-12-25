package mailbox

import (
	"bytes"
	"cmp"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/multipart"
	"mime/quotedprintable"
	"net/mail"
	"net/textproto"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
	"golang.org/x/net/html/charset"
)

const (
	// MaxAttachmentBytes bounds decoded downloads without silently truncating them.
	MaxAttachmentBytes  = 16 << 20
	maxDecodedMIMEBytes = 64 << 20
	maxMIMEParts        = 256
	maxMIMEDepth        = 16
)

var (
	// ErrAttachmentTooLarge reports an explicit decoded download size limit.
	ErrAttachmentTooLarge = errors.New("attachment exceeds download limit")
	// ErrInvalidMIME reports malformed or unsupported MIME content.
	ErrInvalidMIME = errors.New("invalid MIME message")
)

type mimeLeaf struct {
	id, filename, contentType string
	contentID, charset        string
	inline                    bool
	attachmentContentType     string
	attachment                bool
	body                      []byte
}

// mimeBase64WhitespaceStripReader strips ASCII whitespace (SP, HTAB, CR, LF)
// from Content-Transfer-Encoding: base64 streams before handing bytes to
// encoding/base64, which only ignores CR and LF. Non-whitespace invalid bytes
// still fail with ErrInvalidMIME.
type mimeBase64WhitespaceStripReader struct {
	r io.Reader
}

func (s *mimeBase64WhitespaceStripReader) Read(p []byte) (int, error) {
	if len(p) == 0 {
		return 0, nil
	}
	for {
		n, err := s.r.Read(p)
		w := 0
		for i := 0; i < n; i++ {
			switch p[i] {
			case ' ', '\t', '\r', '\n':
				continue
			default:
				p[w] = p[i]
				w++
			}
		}
		if w > 0 || err != nil {
			return w, err
		}
	}
}

// visitMIME walks nested multipart structures using the same part identifiers
// for the message view, attachment download, and scheduled-draft reconstruction.
func visitMIME(raw []byte, visit func(mimeLeaf) error) error {
	return visitMIMELimited(raw, 0, visit)
}

// visitMIMELimited walks MIME with a per-leaf decoded-byte cap; 0 means the
// metadata-walk default (maxDecodedMIMEBytes).
func visitMIMELimited(raw []byte, leafLimit int64, visit func(mimeLeaf) error) error {
	msg, err := mail.ReadMessage(bytes.NewReader(raw))
	if err != nil {
		return fmt.Errorf("%w: headers", ErrInvalidMIME)
	}
	count := 0
	return walkMIME(textproto.MIMEHeader(msg.Header), msg.Body, "", 0, &count, leafLimit, visit)
}

func walkMIME(header textproto.MIMEHeader, body io.Reader, id string, depth int, count *int, leafLimit int64, visit func(mimeLeaf) error) error {
	*count++
	if depth > maxMIMEDepth || *count > maxMIMEParts {
		return fmt.Errorf("%w: structure limit", ErrInvalidMIME)
	}
	ct := header.Get("Content-Type")
	if ct == "" {
		ct = "text/plain"
	}
	media, params := parseMIMEContentTypeLenient(ct)
	decoded := body
	switch normalizeTransferEncoding(header.Get("Content-Transfer-Encoding")) {
	case "base64":
		decoded = base64.NewDecoder(base64.StdEncoding, &mimeBase64WhitespaceStripReader{r: body})
	case "quoted-printable", "quoted_printable":
		decoded = quotedprintable.NewReader(body)
	default:
		// 7bit, 8bit, binary, and legacy/unknown tokens (e.g. 8-bit, 7-bit)
		// degrade to identity pass-through instead of failing the whole message.
	}
	if strings.HasPrefix(media, "multipart/") {
		if params["boundary"] == "" {
			return fmt.Errorf("%w: boundary", ErrInvalidMIME)
		}
		reader := multipart.NewReader(decoded, params["boundary"])
		for n := 1; ; n++ {
			part, nextErr := reader.NextRawPart()
			if nextErr == io.EOF {
				return nil
			}
			if nextErr != nil {
				return fmt.Errorf("%w: multipart", ErrInvalidMIME)
			}
			partID := strconv.Itoa(n)
			if id != "" {
				partID = id + "." + partID
			}
			if err := walkMIME(part.Header, part, partID, depth+1, count, leafLimit, visit); err != nil {
				return err
			}
		}
	}
	if id == "" {
		id = "1"
	}
	rawDisp := header.Get("Content-Disposition")
	disp, dispParams := parseMIMEDispositionLenient(rawDisp)
	filename := extractMIMEHeaderParam(rawDisp, "filename")
	if filename == "" {
		filename = dispParams["filename"]
	}
	if filename == "" {
		filename = extractMIMEHeaderParam(ct, "name")
	}
	if filename == "" {
		filename = params["name"]
	}
	filename = decodeMIMEHeader(filename)
	contentID := strings.Trim(header.Get("Content-ID"), "<> \t\r\n")
	// Leaf reads are bounded: metadata walks allow the full decoded bound,
	// attachment downloads pass a tighter per-part cap so an oversized part
	// fails with ErrAttachmentTooLarge without buffering past the limit.
	leafCap := int64(maxDecodedMIMEBytes)
	if leafLimit > 0 {
		leafCap = leafLimit
	}
	data, err := io.ReadAll(io.LimitReader(decoded, leafCap+1))
	if err != nil {
		return fmt.Errorf("%w: transfer data", ErrInvalidMIME)
	}
	if len(data) > int(leafCap) {
		return ErrAttachmentTooLarge
	}
	cleanParams := make(map[string]string, len(params))
	for k, v := range params {
		if k == "name" || strings.HasPrefix(k, "name*") {
			continue
		}
		cleanParams[k] = v
	}
	attCT := mime.FormatMediaType(media, cleanParams)
	if attCT == "" {
		attCT = media
	}
	attachment := disp == "attachment" || filename != "" || (media != "text/plain" && media != "text/html")
	return visit(mimeLeaf{id: id, filename: filename, contentType: media, charset: params["charset"], contentID: contentID, inline: disp == "inline", attachmentContentType: attCT, attachment: attachment, body: data})
}

func normalizeTransferEncoding(raw string) string {
	s := strings.TrimSpace(raw)
	if idx := strings.IndexAny(s, ";("); idx >= 0 {
		s = strings.TrimSpace(s[:idx])
	}
	return strings.ToLower(s)
}

func parseMIMEContentTypeLenient(raw string) (string, map[string]string) {
	if media, params, err := mime.ParseMediaType(raw); err == nil {
		if params == nil {
			params = map[string]string{}
		}
		return media, params
	}
	base, rest := splitMIMEHeaderHead(raw)
	base = strings.ToLower(strings.TrimSpace(base))
	if !isValidMIMEMediaType(base) {
		base = "application/octet-stream"
	}
	params := parseMIMEHeaderParamsLenient(rest)
	return base, params
}

func parseMIMEDispositionLenient(raw string) (string, map[string]string) {
	if strings.TrimSpace(raw) == "" {
		return "", map[string]string{}
	}
	if disp, params, err := mime.ParseMediaType(raw); err == nil {
		if params == nil {
			params = map[string]string{}
		}
		return disp, params
	}
	base, rest := splitMIMEHeaderHead(raw)
	return strings.ToLower(strings.TrimSpace(base)), parseMIMEHeaderParamsLenient(rest)
}

func isValidMIMEMediaType(s string) bool {
	major, minor, ok := strings.Cut(s, "/")
	if !ok || major == "" || minor == "" || strings.Contains(minor, "/") {
		return false
	}
	for _, part := range []string{major, minor} {
		for i := 0; i < len(part); i++ {
			ch := part[i]
			if ch <= 0x20 || ch >= 0x7f || strings.ContainsRune(`()<>@,;:\"/[]?=`, rune(ch)) {
				return false
			}
		}
	}
	return true
}

func splitMIMEHeaderHead(raw string) (head, rest string) {
	inQuote := false
	escaped := false
	for i := 0; i < len(raw); i++ {
		ch := raw[i]
		if inQuote {
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inQuote = false
			}
			continue
		}
		if ch == '"' {
			inQuote = true
			continue
		}
		if ch == ';' {
			return raw[:i], raw[i+1:]
		}
	}
	return raw, ""
}

func splitMIMEParamSegments(rest string) []string {
	var segs []string
	var cur strings.Builder
	inQuote := false
	escaped := false
	for i := 0; i < len(rest); i++ {
		ch := rest[i]
		if inQuote {
			cur.WriteByte(ch)
			if escaped {
				escaped = false
				continue
			}
			if ch == '\\' {
				escaped = true
				continue
			}
			if ch == '"' {
				inQuote = false
			}
			continue
		}
		if ch == '"' {
			inQuote = true
			cur.WriteByte(ch)
			continue
		}
		if ch == ';' {
			if s := strings.TrimSpace(cur.String()); s != "" {
				segs = append(segs, s)
			}
			cur.Reset()
			continue
		}
		cur.WriteByte(ch)
	}
	if s := strings.TrimSpace(cur.String()); s != "" {
		segs = append(segs, s)
	}
	return segs
}

func unquoteMIMEParamValue(v string) string {
	v = strings.TrimSpace(v)
	if len(v) >= 2 && v[0] == '"' && v[len(v)-1] == '"' {
		var b strings.Builder
		escaped := false
		for i := 1; i < len(v)-1; i++ {
			if escaped {
				b.WriteByte(v[i])
				escaped = false
				continue
			}
			if v[i] == '\\' {
				escaped = true
				continue
			}
			b.WriteByte(v[i])
		}
		return b.String()
	}
	return v
}

func parseMIMEHeaderParamsLenient(rest string) map[string]string {
	params := map[string]string{}
	for _, seg := range splitMIMEParamSegments(rest) {
		k, v, ok := strings.Cut(seg, "=")
		if !ok {
			continue
		}
		k = strings.ToLower(strings.TrimSpace(k))
		if k == "" {
			continue
		}
		params[k] = unquoteMIMEParamValue(v)
	}
	return params
}

// extractMIMEHeaderParam extracts key ("filename" or "name") from a raw
// Content-Disposition or Content-Type header with full RFC 2231 charset and
// continuation support (including GBK/GB2312/GB18030/Shift_JIS/Big5, which
// Go's mime.ParseMediaType drops). Extended parameters take precedence over
// plain parameters per RFC 2231 §4.
func extractMIMEHeaderParam(rawHeader, key string) string {
	if strings.TrimSpace(rawHeader) == "" {
		return ""
	}
	_, rest := splitMIMEHeaderHead(rawHeader)
	if strings.TrimSpace(rest) == "" {
		return ""
	}
	type contPart struct {
		idx     int
		val     string
		encoded bool
	}
	var plainVal, extVal string
	var conts []contPart
	for _, seg := range splitMIMEParamSegments(rest) {
		k, v, ok := strings.Cut(seg, "=")
		if !ok {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(k))
		val := unquoteMIMEParamValue(v)
		if val == "" {
			continue
		}
		if name == key {
			if plainVal == "" {
				plainVal = val
			}
			continue
		}
		if !strings.HasPrefix(name, key+"*") {
			continue
		}
		suffix := name[len(key)+1:]
		if suffix == "" {
			if extVal == "" {
				extVal = val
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
	if extVal != "" {
		if decoded := strings.TrimSpace(decodeRFC2231Value(extVal)); decoded != "" {
			return decoded
		}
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
					if cs, partRest, ok := splitRFC2231Header(partVal); ok {
						charsetLabel = cs
						partVal = partRest
					}
				}
				if c.encoded {
					rawBytes.Write(percentDecodeRFC2231(partVal))
				} else {
					rawBytes.WriteString(partVal)
				}
			}
			if decoded := strings.TrimSpace(decodeBytesWithCharset(rawBytes.Bytes(), charsetLabel)); decoded != "" {
				return decoded
			}
		} else {
			var joined strings.Builder
			for _, c := range conts {
				joined.WriteString(c.val)
			}
			if decoded := strings.TrimSpace(decodeMIMEHeader(joined.String())); decoded != "" {
				return decoded
			}
		}
	}
	if plainVal != "" {
		return strings.TrimSpace(decodeMIMEHeader(plainVal))
	}
	return ""
}

// decodeMIMEText receives transfer-decoded bytes from one displayable leaf.
// A BOM takes precedence over MIME, followed by an HTML charset declaration.
// Plain text is never inspected for markup. Undeclared plain text uses UTF-8.
func decodeMIMEText(body []byte, label string, isHTML bool) (string, error) {
	probe := body
	if !isHTML && len(probe) > 3 {
		probe = probe[:3] // Enough for the UTF-8 and UTF-16 BOMs.
	}
	contentType := mime.FormatMediaType("text/plain", map[string]string{"charset": label})
	enc, name, certain := charset.DetermineEncoding(probe, contentType)
	// ASCII declarations are common on otherwise valid UTF-8 mail. HTML's
	// Windows-1252 fallback can also miss UTF-8 beyond its 1024-byte prescan.
	if !certain && !isHTML {
		enc, name = charset.Lookup("utf-8")
	}
	asciiLabel := strings.EqualFold(label, "us-ascii") || strings.EqualFold(label, "ascii")
	ambiguousLatin := name == "windows-1252" && (asciiLabel || (!certain && !htmlDeclaresCharset(probe)))
	if (name == "utf-8" || ambiguousLatin) && utf8.Valid(body) {
		return string(bytes.TrimPrefix(body, []byte("\xef\xbb\xbf"))), nil
	}
	r := enc.NewDecoder().Reader(bytes.NewReader(body))
	decoded, err := io.ReadAll(io.LimitReader(r, maxDecodedMIMEBytes+1))
	if err != nil {
		return "", fmt.Errorf("%w: text charset", ErrInvalidMIME)
	}
	if len(decoded) > maxDecodedMIMEBytes {
		return "", fmt.Errorf("%w: decoded text limit", ErrInvalidMIME)
	}
	return string(bytes.TrimPrefix(decoded, []byte("\xef\xbb\xbf"))), nil
}

// DetermineEncoding reports both an HTML meta declaration and its unlabelled
// Windows-1252 fallback as uncertain. Only the latter may yield to valid UTF-8.
func htmlDeclaresCharset(data []byte) bool {
	z := html.NewTokenizer(bytes.NewReader(data[:min(1024, len(data))]))
	for {
		switch z.Next() {
		case html.ErrorToken:
			return false
		case html.StartTagToken, html.SelfClosingTagToken:
			tag, _ := z.TagName()
			if !bytes.Equal(tag, []byte("meta")) {
				continue
			}
			var pragma, hasContentCharset bool
			for {
				key, value, more := z.TagAttr()
				switch string(key) {
				case "charset":
					if e, _ := charset.Lookup(string(value)); e != nil {
						return true
					}
				case "http-equiv":
					pragma = strings.EqualFold(string(value), "content-type")
				case "content":
					_, params, _ := mime.ParseMediaType(string(value))
					e, _ := charset.Lookup(params["charset"])
					hasContentCharset = e != nil
				}
				if !more {
					break
				}
			}
			if pragma && hasContentCharset {
				return true
			}
		}
	}
}

func parseMIMEBodyStrict(raw []byte) (text, html string, atts []AttachmentMeta, err error) {
	return parseMIMEBodyWithParts(raw, nil)
}

// Scheduled sends need the bytes as well as metadata. Capture them during the
// same bounded traversal instead of fetching BODY.PEEK[] for every attachment.
func parseMIMEBodyWithParts(raw []byte, parts *[]OutgoingAttachment) (text, html string, atts []AttachmentMeta, err error) {
	atts = []AttachmentMeta{}
	err = visitMIME(raw, func(part mimeLeaf) error {
		var decodeErr error
		switch {
		case part.attachment:
			// Surfaced attachment list is capped (WEBMAIL-007); downloads of
			// later parts still work via their part IDs.
			if parts != nil {
				if len(part.body) > MaxAttachmentBytes || len(*parts) >= MaxAttachmentsPerMessage {
					return ErrAttachmentTooLarge
				}
				filename := part.filename
				if filename == "" {
					filename = "attachment-" + part.id
				}
				*parts = append(*parts, OutgoingAttachment{Filename: filename, ContentType: part.attachmentContentType, Content: part.body, ContentID: part.contentID, Inline: part.inline})
			}
			if len(atts) < MaxAttachmentsPerMessage {
				atts = append(atts, AttachmentMeta{PartID: part.id, Filename: part.filename, ContentType: part.attachmentContentType, Inline: part.inline, Size: int64(len(part.body)), ContentID: part.contentID})
			}
		case part.contentType == "text/plain" && text == "":
			text, decodeErr = decodeMIMEText(part.body, part.charset, false)
		case part.contentType == "text/html" && html == "":
			html, decodeErr = decodeMIMEText(part.body, part.charset, true)
		}
		return decodeErr
	})
	return
}

func parseMIMEBody(raw []byte) (text, html string, atts []AttachmentMeta) {
	text, html, atts, _ = parseMIMEBodyStrict(raw)
	return
}

func extractMIMEPart(raw []byte, partID string) (filename, contentType string, data []byte, err error) {
	found := false
	err = visitMIMELimited(raw, MaxAttachmentBytes, func(part mimeLeaf) error {
		if part.id != partID {
			return nil
		}
		if len(part.body) > MaxAttachmentBytes {
			return ErrAttachmentTooLarge
		}
		found = true
		filename, contentType, data = part.filename, part.attachmentContentType, part.body
		if filename == "" {
			filename = "attachment-" + partID
		}
		return nil
	})
	if err != nil {
		return "", "", nil, err
	}
	if !found {
		return "", "", nil, fmt.Errorf("attachment not found")
	}
	return
}
