package mailbox

// List preview snippets.
//
// The folder list renders up to two lines of body text under the subject. The
// snippet is derived from the server's RFC 8970 PREVIEW response when
// available, or from the plain-text / HTML body of the message:
//
//   - quoted reply lines ("> ..."), quote headers ("On ... wrote:") and the
//     signature block (everything after the RFC 3676 "-- " delimiter) are
//     removed;
//   - auto-generated newsletter noise (image placeholders, bare URLs,
//     Markdown formatting, horizontal dividers and invisible preheader
//     fillers) is stripped;
//   - clean lines are accumulated up to previewMaxChars runes, preferring a
//     word boundary when truncating.
//
// Only the head of a message is downloaded on the body-fetch fallback path:
// the list endpoint fetches one bounded snippet per message with a single
// batched IMAP command per page (see preview_fetch.go).

import (
	"bytes"
	"encoding/base64"
	"io"
	"mime"
	"mime/quotedprintable"
	"regexp"
	"strings"
	"unicode/utf8"

	"golang.org/x/net/html"
)

const (
	// previewMaxChars caps the snippet length in runes.
	previewMaxChars = 160
	// previewFetchBytes is the per-message byte budget for the batched fetch.
	previewFetchBytes = 16384
	// previewPageBytes caps the total bytes downloaded for one page of
	// snippets.
	previewPageBytes = 1 << 20
	// previewMinFetchBytes is the floor for the adaptive per-message budget.
	previewMinFetchBytes = 512
)

var (
	// quoteHeaderPattern matches the "On <date>, <who> wrote:" style header
	// that introduces a quoted reply.
	quoteHeaderPattern = regexp.MustCompile(`(?i)(wrote|schrieb|写道)\s*[:：]\s*$`)
	// originalMessagePattern matches the separator that introduces the
	// quoted original mail ("-----Original Message-----", "转发邮件", ...).
	// Everything behind it is quoted, so the snippet stops there.
	originalMessagePattern = regexp.MustCompile(`(?i)^-{2,}.*(original message|forwarded message|原始邮件|转发邮件).*-{2,}$`)
	// signaturePattern matches the RFC 3676 signature delimiter line
	// ("-- "); the signature itself is dropped.
	signaturePattern = regexp.MustCompile(`^--\s*$`)
	// dividerLinePattern matches decorative horizontal divider lines such as
	// "---", "===", "___", "***" or spaced variants ("- - -").
	dividerLinePattern = regexp.MustCompile(`^(?:[-=_*~•·]\s*){3,}$`)
	// cidReferencePattern matches inline "cid:" references, including their
	// usual bracket decoration ("[cid:...]"). They are image pointers,
	// never readable text, so they never enter a snippet.
	cidReferencePattern = regexp.MustCompile(`(?i)\[[^\]\n]*\bcid:[^\]\n]*\]|\((?i:cid)[^)\n]*\)|\bcid:[^\s"'<>\[\]()]`)
	// viewImagePattern matches newsletter plain-text image links such as
	// "View image: (https://...)" or "Follow image link: https://...".
	viewImagePattern = regexp.MustCompile(`(?i)\b(?:view\s+image|follow\s+image\s+link)\s*:\s*(?:\(\s*https?://[^)\s]+\s*\)|<\s*https?://[^>\s]+\s*>|https?://\S+)`)
	// markdownImagePattern matches Markdown image syntax ("![alt](url)" or "![](url)").
	markdownImagePattern = regexp.MustCompile(`!\[[^\]]*\]\([^)]*\)`)
	// imagePlaceholderPattern matches bracketed image placeholders ("[image: ...]").
	imagePlaceholderPattern = regexp.MustCompile(`(?i)\[\s*image\s*:[^\]]*\]`)
	// emptyMarkdownLinkPattern matches empty Markdown links ("[](https://...)").
	emptyMarkdownLinkPattern = regexp.MustCompile(`\[\s*\]\(\s*(?:https?://|mailto:)[^)]+\s*\)`)
	// markdownLinkPattern extracts the visible label from "[label](https://...)".
	markdownLinkPattern = regexp.MustCompile(`\[([^\]]+)\]\(\s*(?:https?://|mailto:)[^)]+\s*\)`)
	// wrappedURLPattern matches URLs wrapped in parentheses, angle brackets or square brackets.
	wrappedURLPattern = regexp.MustCompile(`(?i)\(\s*https?://[^)\s]+\s*\)|<\s*https?://[^>\s]+\s*>|\[\s*https?://[^\]\s]+\s*\]`)
	// bareURLPattern matches bare http(s) URLs.
	bareURLPattern = regexp.MustCompile(`(?i)https?://\S+`)
	// markdownHeadingPattern matches leading Markdown ATX heading prefixes ("# ", "## ", ...).
	markdownHeadingPattern = regexp.MustCompile(`^#{1,6}\s+`)
	// markdownUnderlinePattern matches Markdown double-underscore emphasis
	// ("__bold__") while preserving identifiers such as "foo__bar".
	markdownUnderlinePattern = regexp.MustCompile(`(^|[^\p{L}\p{N}_])__([^_\n]+?)__($|[^\p{L}\p{N}_])`)
	// invisibleFillerReplacer strips invisible preheader padding and zero-width characters.
	invisibleFillerReplacer = strings.NewReplacer(
		"\u034f", "",
		"\u200b", "",
		"\u200c", "",
		"\u200d", "",
		"\u2060", "",
		"\ufeff", "",
		"\u00ad", "",
	)
	// fetchUIDPattern extracts the UID attribute of a FETCH response.
	fetchUIDPattern = regexp.MustCompile(`(?i)\bUID\s+(\d+)`)
)

// previewSource is the raw snippet candidate of one MIME part: the part
// content plus the transfer encoding and charset needed to decode it.
type previewSource struct {
	content string
	cte     string
	charset string
	isHTML  bool
}

// previewFromRaw builds the snippet of a (possibly truncated) raw message.
// The message only has to contain its headers and the beginning of its body;
// a truncated multipart message simply yields a shorter snippet.
// Plain-text parts are tried first; if every plain-text candidate is empty or
// strips to empty after sanitization, HTML parts are used as a fallback.
func previewFromRaw(raw []byte) string {
	header, body, ok := splitMessageHead(raw)
	if !ok {
		return ""
	}
	fields := parseHeaderFields(header)
	mediaType, params := parseContentType(fields["content-type"])
	cte := strings.ToLower(strings.TrimSpace(fields["content-transfer-encoding"]))

	var plainSources, htmlSources []previewSource
	collectPreviewSources(body, mediaType, params, cte, 0, &plainSources, &htmlSources)

	for _, source := range plainSources {
		if snippet := extractPreviewFromSource(source); snippet != "" {
			return snippet
		}
	}
	for _, source := range htmlSources {
		if snippet := extractPreviewFromSource(source); snippet != "" {
			return snippet
		}
	}
	return ""
}

// extractPreviewFromSource decodes a single MIME part candidate and applies
// HTML stripping (when applicable) and plain-text sanitization.
func extractPreviewFromSource(source previewSource) string {
	content := decodeTransferEncoding([]byte(source.content), source.cte)
	text, err := decodeMIMEText(content, source.charset, source.isHTML)
	if err != nil {
		return ""
	}
	if source.isHTML {
		text = htmlToPlainText(text)
	}
	return snippetFromPlainText(text)
}

// collectPreviewSources walks the MIME tree and gathers readable text/plain
// and text/html candidates while skipping attachments and non-text parts.
func collectPreviewSources(body []byte, mediaType string, params map[string]string, cte string, depth int, plainOut, htmlOut *[]previewSource) {
	if depth > 3 {
		return
	}
	switch mediaType {
	case "text/plain", "":
		// A message without Content-Type is plain text per RFC 2045.
		*plainOut = append(*plainOut, previewSource{content: string(body), cte: cte, charset: params["charset"]})
		return
	case "text/html":
		*htmlOut = append(*htmlOut, previewSource{content: string(body), cte: cte, charset: params["charset"], isHTML: true})
		return
	}
	if !strings.HasPrefix(mediaType, "multipart/") {
		return
	}
	boundary := params["boundary"]
	if boundary == "" {
		return
	}
	for _, part := range splitMultipartParts(body, boundary) {
		partFields := parseHeaderFields(part.header)
		if isAttachmentDisposition(partFields["content-disposition"]) {
			continue
		}
		partType, partParams := parseContentType(partFields["content-type"])
		partCTE := strings.ToLower(strings.TrimSpace(partFields["content-transfer-encoding"]))
		if strings.HasPrefix(partType, "multipart/") {
			collectPreviewSources(part.body, partType, partParams, partCTE, depth+1, plainOut, htmlOut)
			continue
		}
		switch partType {
		case "text/plain":
			*plainOut = append(*plainOut, previewSource{content: string(part.body), cte: partCTE, charset: partParams["charset"]})
		case "text/html":
			*htmlOut = append(*htmlOut, previewSource{content: string(part.body), cte: partCTE, charset: partParams["charset"], isHTML: true})
		}
	}
}

// isAttachmentDisposition reports whether a Content-Disposition header marks
// the part as an attachment rather than inline message body content.
func isAttachmentDisposition(value string) bool {
	value = strings.TrimSpace(value)
	if value == "" {
		return false
	}
	disp, _, err := mime.ParseMediaType(value)
	if err != nil {
		disp = strings.TrimSpace(strings.Split(value, ";")[0])
	}
	return strings.EqualFold(disp, "attachment")
}

// snippetFromPlainText applies the snippet rules to a plain-text body:
// invisible preheader fillers, quoted lines, quote headers, horizontal
// dividers, newsletter URL/image placeholders, Markdown syntax and the
// signature block are removed; clean lines are accumulated up to
// previewMaxChars runes, whitespace is collapsed and the result is truncated.
func snippetFromPlainText(text string) string {
	text = invisibleFillerReplacer.Replace(text)
	lines := strings.Split(strings.ReplaceAll(strings.ReplaceAll(text, "\r\n", "\n"), "\r", "\n"), "\n")
	kept := make([]string, 0, 4)
	accumRunes := 0
	for _, line := range lines {
		trimmed := strings.TrimSpace(line)
		if trimmed == "" {
			continue
		}
		if strings.HasPrefix(trimmed, ">") {
			continue // quoted reply line
		}
		if originalMessagePattern.MatchString(trimmed) {
			break // the quoted original mail starts here
		}
		if quoteHeaderPattern.MatchString(trimmed) {
			continue // quote header, the quoted body follows
		}
		if signaturePattern.MatchString(trimmed) {
			break // signature block starts here
		}
		if dividerLinePattern.MatchString(trimmed) {
			continue // horizontal divider line
		}
		cleaned := cleanSnippetLine(trimmed)
		if cleaned == "" {
			continue
		}
		if len(kept) > 0 {
			accumRunes++
		}
		kept = append(kept, cleaned)
		accumRunes += utf8.RuneCountInString(cleaned)
		if accumRunes > previewMaxChars {
			break
		}
	}
	return truncateSnippet(collapseSpaces(strings.Join(kept, " ")))
}

// cleanSnippetLine strips newsletter auto-generated placeholders, URLs and
// Markdown decoration from a single line while preserving readable text.
func cleanSnippetLine(line string) string {
	s := cidReferencePattern.ReplaceAllString(line, "")
	s = viewImagePattern.ReplaceAllString(s, "")
	s = markdownImagePattern.ReplaceAllString(s, "")
	s = imagePlaceholderPattern.ReplaceAllString(s, "")
	s = emptyMarkdownLinkPattern.ReplaceAllString(s, "")
	s = markdownLinkPattern.ReplaceAllString(s, "$1")
	s = wrappedURLPattern.ReplaceAllString(s, "")
	s = bareURLPattern.ReplaceAllString(s, "")
	s = strings.TrimSpace(s)
	s = markdownHeadingPattern.ReplaceAllString(s, "")
	s = strings.ReplaceAll(s, "**", "")
	for range 2 {
		next := markdownUnderlinePattern.ReplaceAllString(s, "${1}${2}${3}")
		if next == s {
			break
		}
		s = next
	}
	return collapseSpaces(s)
}

// collapseSpaces folds every run of whitespace into a single space.
func collapseSpaces(s string) string {
	return strings.Join(strings.Fields(s), " ")
}

// truncateSnippet shortens a snippet to previewMaxChars runes, cutting at a
// word boundary when one is close enough to the limit.
func truncateSnippet(s string) string {
	runes := []rune(s)
	if len(runes) <= previewMaxChars {
		return s
	}
	cut := previewMaxChars - 1 // room for the ellipsis
	prefix := string(runes[:cut])
	if idx := strings.LastIndex(prefix, " "); idx > 0 && utf8.RuneCountInString(prefix[:idx]) >= cut/2 {
		prefix = prefix[:idx]
	}
	return strings.TrimRight(prefix, " ") + "…"
}

// htmlToPlainText renders an HTML body as plain text. Attributes (including
// "cid:" image references) never become text, HTML entities are unescaped,
// and head/script/style content is dropped.
func htmlToPlainText(src string) string {
	tokenizer := html.NewTokenizer(strings.NewReader(src))
	var out strings.Builder
	skipDepth := 0
	for {
		switch tokenizer.Next() {
		case html.ErrorToken:
			return out.String()
		case html.StartTagToken:
			name, _ := tokenizer.TagName()
			switch string(name) {
			case "body":
				// HTML5 implicitly closes <head> when <body> starts.
				skipDepth = 0
				out.WriteByte('\n')
			case "script", "style", "head", "title", "noscript", "template", "svg":
				skipDepth++
			case "br", "hr", "p", "div", "li", "tr", "blockquote", "table", "section", "article",
				"header", "footer", "main", "h1", "h2", "h3", "h4", "h5", "h6":
				out.WriteByte('\n')
			case "td", "th":
				out.WriteByte(' ')
			}
		case html.SelfClosingTagToken:
			name, _ := tokenizer.TagName()
			switch string(name) {
			case "br", "hr":
				out.WriteByte('\n')
			}
		case html.EndTagToken:
			name, _ := tokenizer.TagName()
			switch string(name) {
			case "script", "style", "head", "title", "noscript", "template", "svg":
				if skipDepth > 0 {
					skipDepth--
				}
			case "p", "div", "li", "tr", "blockquote", "table", "section", "article",
				"header", "footer", "main", "h1", "h2", "h3", "h4", "h5", "h6":
				out.WriteByte('\n')
			case "td", "th":
				out.WriteByte(' ')
			}
		case html.TextToken:
			if skipDepth == 0 {
				out.WriteString(html.UnescapeString(string(tokenizer.Text())))
			}
		}
	}
}

// decodeTransferEncoding undoes the Content-Transfer-Encoding of a part. The
// input may be truncated, so decoding stops at the first damaged byte
// instead of failing.
func decodeTransferEncoding(body []byte, cte string) []byte {
	switch cte {
	case "base64":
		cleaned := stripWhitespace(body)
		end := len(cleaned) - len(cleaned)%4
		decoded, err := base64.StdEncoding.DecodeString(string(cleaned[:end]))
		if err != nil {
			return decoded
		}
		return decoded
	case "quoted-printable":
		decoded, _ := io.ReadAll(quotedprintable.NewReader(bytes.NewReader(body)))
		return decoded
	default:
		return body
	}
}

// stripWhitespace removes the whitespace characters that MIME encoders add.
func stripWhitespace(body []byte) []byte {
	out := make([]byte, 0, len(body))
	for _, b := range body {
		switch b {
		case ' ', '\t', '\r', '\n':
		default:
			out = append(out, b)
		}
	}
	return out
}

// splitMessageHead splits a raw message into its header block and its body.
func splitMessageHead(raw []byte) (header, body []byte, ok bool) {
	if idx := bytes.Index(raw, []byte("\r\n\r\n")); idx >= 0 {
		return raw[:idx], raw[idx+4:], true
	}
	if idx := bytes.Index(raw, []byte("\n\n")); idx >= 0 {
		return raw[:idx], raw[idx+2:], true
	}
	return nil, nil, false
}

// parseHeaderFields parses a MIME header block into lowercase field names.
// Malformed lines are skipped; folded continuation lines are joined.
func parseHeaderFields(header []byte) map[string]string {
	fields := map[string]string{}
	var lastKey string
	for _, line := range strings.Split(string(header), "\n") {
		line = strings.TrimRight(line, "\r")
		if line == "" {
			continue
		}
		if line[0] == ' ' || line[0] == '\t' {
			if lastKey != "" {
				fields[lastKey] += " " + strings.TrimSpace(line)
			}
			continue
		}
		idx := strings.IndexByte(line, ':')
		if idx <= 0 {
			continue
		}
		key := strings.ToLower(strings.TrimSpace(line[:idx]))
		fields[key] = strings.TrimSpace(line[idx+1:])
		lastKey = key
	}
	return fields
}

// parseContentType splits a Content-Type header into its media type and
// parameters. An unparsable header is treated as plain text.
func parseContentType(value string) (string, map[string]string) {
	params := map[string]string{}
	value = strings.TrimSpace(value)
	if value == "" {
		return "text/plain", params
	}
	mediaType, parsed, err := mime.ParseMediaType(value)
	if err != nil {
		parts := strings.Split(value, ";")
		mediaType = strings.ToLower(strings.TrimSpace(parts[0]))
		for _, part := range parts[1:] {
			key, val, ok := strings.Cut(part, "=")
			if !ok {
				continue
			}
			params[strings.ToLower(strings.TrimSpace(key))] = strings.Trim(strings.TrimSpace(val), "\"")
		}
		return mediaType, params
	}
	for key, val := range parsed {
		params[strings.ToLower(key)] = val
	}
	return strings.ToLower(mediaType), params
}

// mimePart is one part of a multipart body.
type mimePart struct {
	header []byte
	body   []byte
}

// splitMultipartParts splits a multipart body into its parts. The body may be
// truncated: the last part is then simply incomplete.
func splitMultipartParts(body []byte, boundary string) []mimePart {
	delimiter := "--" + boundary
	lines := splitRawLines(body)
	var parts []mimePart
	index := 0
	for index < len(lines) {
		trimmed := strings.TrimSpace(string(body[lines[index].start:lines[index].end]))
		if !strings.HasPrefix(trimmed, delimiter) {
			index++
			continue
		}
		if strings.TrimSpace(strings.TrimPrefix(trimmed, delimiter)) == "--" {
			break // closing delimiter
		}
		headerStart := index + 1
		headerEnd := headerStart
		for headerEnd < len(lines) && strings.TrimSpace(string(body[lines[headerEnd].start:lines[headerEnd].end])) != "" {
			headerEnd++
		}
		if headerEnd >= len(lines) {
			break // truncated before the part body
		}
		contentStart := lines[headerEnd].end
		for contentStart < len(body) && (body[contentStart] == '\r' || body[contentStart] == '\n') {
			contentStart++
		}
		contentEnd := len(body)
		for next := headerEnd + 1; next < len(lines); next++ {
			candidate := strings.TrimSpace(string(body[lines[next].start:lines[next].end]))
			if strings.HasPrefix(candidate, delimiter) {
				contentEnd = lines[next].start
				index = next
				break
			}
		}
		parts = append(parts, mimePart{
			header: body[lines[headerStart].start:lines[headerEnd].start],
			body:   body[contentStart:contentEnd],
		})
		if index <= headerEnd {
			index = headerEnd + 1
		}
	}
	return parts
}

// rawLine is one line of a byte slice, without its line terminator.
type rawLine struct {
	start int
	end   int
}

// splitRawLines splits a byte slice into its lines.
func splitRawLines(body []byte) []rawLine {
	var lines []rawLine
	start := 0
	for i := 0; i < len(body); i++ {
		if body[i] != '\n' {
			continue
		}
		end := i
		if end > start && body[end-1] == '\r' {
			end--
		}
		lines = append(lines, rawLine{start: start, end: end})
		start = i + 1
	}
	if start < len(body) {
		lines = append(lines, rawLine{start: start, end: len(body)})
	}
	return lines
}
