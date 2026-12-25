package mailbox

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"net/textproto"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/certs"
)

// ErrSubmitFailed is returned when SMTP submission is rejected or unreachable.
var ErrSubmitFailed = errors.New("webmail smtp submit failed")

// ErrSubmitUncertain means DATA may have been accepted; callers must not retry blindly.
var ErrSubmitUncertain = errors.New("webmail smtp submission outcome uncertain")

// ErrMasterSubmitDenied is returned when a master-user SMTP submission is
// rejected by address, sender, credentials, or network policy before dialing.
var ErrMasterSubmitDenied = errors.New("webmail master submit denied")

// Submission is the outcome of one SMTP attempt. Raw is the exact DATA
// payload, without a Bcc header, so a later Sent APPEND cannot leak Bcc or
// require another delivery.
type Submission struct {
	Raw []byte
}

// Submitter sends mail via local submission with AUTH.
type Submitter interface {
	Send(ctx context.Context, address, password string, msg Outgoing) (Submission, error)
}

// MasterSubmitter sends mail via local submission authenticating with Dovecot
// master-user SASL ("<fromAddress>*<masterUser>" + masterSecret) while setting
// the SMTP envelope MAIL FROM to fromAddress.
type MasterSubmitter interface {
	SendAsMaster(ctx context.Context, fromAddress, masterUser, masterSecret string, msg Outgoing) (Submission, error)
}

// NetSubmitter dials a loopback SMTP listener (typically 127.0.0.1:587).
type NetSubmitter struct {
	Addr        string
	Timeout     time.Duration
	DialContext func(ctx context.Context, network, address string) (net.Conn, error)
	// LoopbackPolicy scopes the STARTTLS certificate exemption (MAIL-006).
	// Nil keeps the deployment default: loopback Postfix accepts the local
	// certificate without public PKI, while every non-loopback submission
	// endpoint verifies the chain and name — see certs.LoopbackTLSConfig.
	LoopbackPolicy *certs.LoopbackCertificatePolicy
}

// Send authenticates as address and submits a simple MIME message.
func (s NetSubmitter) Send(ctx context.Context, address, password string, msg Outgoing) (Submission, error) {
	if address == "" || password == "" {
		return Submission{}, ErrSubmitFailed
	}
	return s.sendWithAuth(ctx, address, password, address, msg)
}

// SendAsMaster authenticates to the local submission listener using Dovecot
// master-user SASL ("<fromAddress>*<masterUser>" + masterSecret) and submits
// msg with MAIL FROM set to fromAddress. Non-loopback/non-private submission
// addresses and cross-sender From mismatches are rejected before dialing.
func (s NetSubmitter) SendAsMaster(ctx context.Context, fromAddress, masterUser, masterSecret string, msg Outgoing) (Submission, error) {
	return s.SendApprovedIdentity(ctx, fromAddress, masterUser, masterSecret, fromAddress, msg)
}

// SendApprovedIdentity authenticates the owner while retaining a separately
// authorized envelope identity. Only call after checking the live sender grant.
func (s NetSubmitter) SendApprovedIdentity(ctx context.Context, fromAddress, masterUser, masterSecret, approved string, msg Outgoing) (Submission, error) {
	addr := strings.TrimSpace(s.Addr)
	if addr == "" {
		addr = "127.0.0.1:587"
	}
	if !isAllowedMasterDialAddr(addr) {
		return Submission{}, fmt.Errorf("%w: non-loopback submission address rejected", ErrMasterSubmitDenied)
	}
	canonicalFrom, err := parseBareEnvelopeAddress(fromAddress)
	if err != nil || strings.ContainsRune(canonicalFrom, '*') {
		return Submission{}, fmt.Errorf("%w: invalid sender address", ErrMasterSubmitDenied)
	}
	mu := strings.TrimSpace(masterUser)
	if mu == "" {
		mu = defaultMasterUser
	}
	if strings.ContainsAny(mu, "*:\r\n\t ") || masterSecret == "" {
		return Submission{}, fmt.Errorf("%w: invalid master credentials configuration", ErrMasterSubmitDenied)
	}
	sender, err := parseBareEnvelopeAddress(approved)
	if err != nil || strings.ContainsRune(sender, '*') {
		return Submission{}, ErrMasterSubmitDenied
	}
	if strings.TrimSpace(msg.From) == "" {
		msg.From = sender
	} else {
		parsed, parseErr := mail.ParseAddress(msg.From)
		if parseErr != nil || !strings.EqualFold(strings.TrimSpace(parsed.Address), sender) {
			return Submission{}, fmt.Errorf("%w: message From does not match authenticated mailbox", ErrMasterSubmitDenied)
		}
	}
	authUser := canonicalFrom + "*" + mu
	return s.sendWithAuth(ctx, authUser, masterSecret, canonicalFrom, msg)
}

func (s NetSubmitter) sendWithAuth(ctx context.Context, authUser, authSecret, defaultFrom string, msg Outgoing) (Submission, error) {
	addr := s.Addr
	if addr == "" {
		addr = "127.0.0.1:587"
	}
	timeout := s.Timeout
	if timeout <= 0 {
		timeout = 15 * time.Second
	}
	dial := s.DialContext
	if dial == nil {
		dial = (&net.Dialer{Timeout: timeout}).DialContext
	}
	conn, err := dial(ctx, "tcp", addr)
	if err != nil {
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
	}
	defer func() { _ = conn.Close() }()
	deadline := time.Now().Add(timeout)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	_ = conn.SetDeadline(deadline)
	stopCancel := context.AfterFunc(ctx, func() { _ = conn.Close() })
	defer stopCancel()

	host, _, _ := net.SplitHostPort(addr)
	if host == "" {
		host = "127.0.0.1"
	}
	// NewClient name must stay localhost/127.0.0.1 so PlainAuth allows AUTH
	// after STARTTLS (or on test doubles without TLS). The SNI/verification
	// identity for STARTTLS is decided by certs.LoopbackTLSConfig below.
	client, err := smtp.NewClient(conn, host)
	if err != nil {
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
	}
	defer func() { _ = client.Close() }()

	if ok, _ := client.Extension("STARTTLS"); ok {
		policy := s.LoopbackPolicy
		if policy == nil {
			// Deployment default: loopback submission accepts the local
			// Postfix certificate without public PKI; the exemption is scoped
			// by certs.LoopbackTLSConfig and never applies off-loopback.
			policy = &certs.LoopbackCertificatePolicy{ServerName: "localhost", SkipVerification: true}
		}
		tlsCfg, tlsErr := certs.LoopbackTLSConfig(addr, *policy)
		if tlsErr != nil {
			return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, tlsErr)
		}
		if err = client.StartTLS(tlsCfg); err != nil {
			return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
		}
	}
	if ok, _ := client.Extension("AUTH"); !ok {
		return Submission{}, fmt.Errorf("%w: AUTH not advertised", ErrSubmitFailed)
	}
	if err = client.Auth(smtp.PlainAuth("", authUser, authSecret, host)); err != nil {
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
	}
	from := msg.From
	if from == "" {
		from = defaultFrom
	}
	envelope, parseErr := mail.ParseAddress(from)
	if parseErr != nil || strings.ContainsAny(envelope.Address, "\r\n") {
		return Submission{}, fmt.Errorf("%w: invalid sender", ErrSubmitFailed)
	}
	if err = client.Mail(envelope.Address); err != nil {
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
	}
	rcpts := uniqueAddrs(append(append(append([]string{}, msg.To...), msg.Cc...), msg.Bcc...))
	if len(rcpts) == 0 {
		return Submission{}, fmt.Errorf("%w: no recipients", ErrSubmitFailed)
	}
	for _, rcpt := range rcpts {
		parsed, rcptErr := parseBareEnvelopeAddress(rcpt)
		if rcptErr != nil {
			return Submission{}, fmt.Errorf("%w: invalid recipient", ErrSubmitFailed)
		}
		if err = client.Rcpt(parsed); err != nil {
			return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
		}
	}
	w, err := client.Data()
	if err != nil {
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
	}
	payload := BuildMIME(from, msg) // SMTP: never emit Bcc headers
	if _, err = io.WriteString(w, payload); err != nil {
		// Do not Close the DATA writer on a partial write: that could submit a
		// truncated message. The connection is closed by the outer defer.
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitUncertain, err)
	}
	if err = w.Close(); err != nil {
		var reply *textproto.Error
		if errors.As(err, &reply) && reply.Code >= 400 && reply.Code <= 599 {
			return Submission{}, fmt.Errorf("%w: %w", ErrSubmitFailed, err)
		}
		return Submission{}, fmt.Errorf("%w: %w", ErrSubmitUncertain, err)
	}
	// A successful final DATA reply is the submission commit point. QUIT only
	// tears down the session; its failure must never cause another delivery.
	_ = client.Quit()
	return Submission{Raw: []byte(payload)}, nil
}

func parseBareEnvelopeAddress(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > 320 || strings.ContainsAny(trimmed, "<> \t\r\n\x00") {
		return "", errors.New("invalid envelope address")
	}
	parsed, err := mail.ParseAddress(trimmed)
	if err != nil || parsed.Address == "" || strings.ContainsAny(parsed.Address, "<> \t\r\n\x00") {
		return "", errors.New("invalid envelope address")
	}
	return strings.ToLower(parsed.Address), nil
}

func uniqueAddrs(in []string) []string {
	seen := make(map[string]struct{}, len(in))
	var out []string
	for _, a := range in {
		a = strings.TrimSpace(strings.ToLower(a))
		if a == "" {
			continue
		}
		if _, ok := seen[a]; ok {
			continue
		}
		seen[a] = struct{}{}
		out = append(out, a)
	}
	return out
}

// BuildMIME renders an RFC822 message for SMTP DATA (no Bcc header).
func BuildMIME(from string, msg Outgoing) string {
	if len(msg.Raw) > 0 {
		return string(msg.Raw)
	}
	if strings.TrimSpace(msg.From) == "" && strings.TrimSpace(from) != "" {
		msg.From = from
	}
	return canonicalSMTPPayload(buildMIME(from, FreezeOutgoing(msg), false))
}

// FreezeOutgoing assigns immutable message identity before persistence or SMTP.
func FreezeOutgoing(msg Outgoing) Outgoing {
	if msg.Date.IsZero() {
		msg.Date = time.Now().UTC()
	}
	if msg.MessageID == "" {
		var identity [16]byte
		if _, err := rand.Read(identity[:]); err != nil {
			panic("message identity entropy unavailable")
		}
		msg.MessageID = "<urmail-" + hex.EncodeToString(identity[:]) + "@" + messageIDDomain(msg.From) + ">"
	}
	return msg
}

func messageIDDomain(from string) string {
	from = strings.TrimSpace(from)
	if from == "" {
		return "localhost"
	}
	addr := from
	if parsed, err := mail.ParseAddress(from); err == nil && parsed.Address != "" {
		addr = parsed.Address
	}
	if at := strings.LastIndexByte(addr, '@'); at >= 0 && at+1 < len(addr) {
		dom := strings.TrimSpace(strings.ToLower(addr[at+1:]))
		if dom != "" && !strings.ContainsAny(dom, " \t\r\n<>@") && !strings.HasPrefix(dom, ".") && !strings.HasSuffix(dom, ".") && !strings.Contains(dom, "..") {
			return dom
		}
	}
	return "localhost"
}

// BuildDraftMIME is BuildMIME plus a Bcc header so drafts can resume recipients.
func BuildDraftMIME(from string, msg Outgoing) string {
	if msg.From != "" {
		from = msg.From
	} else if strings.TrimSpace(from) != "" {
		msg.From = from
	}
	return canonicalSMTPPayload(buildMIME(from, FreezeOutgoing(msg), true))
}

// canonicalSMTPPayload normalizes all line endings (CRLF, bare CR, bare LF)
// to CRLF before hashing, SMTP DATA submission, or IMAP APPEND.
func canonicalSMTPPayload(raw string) string {
	var b strings.Builder
	b.Grow(len(raw) + 16)
	for i := 0; i < len(raw); i++ {
		switch raw[i] {
		case '\r':
			b.WriteString("\r\n")
			if i+1 < len(raw) && raw[i+1] == '\n' {
				i++
			}
		case '\n':
			b.WriteString("\r\n")
		default:
			b.WriteByte(raw[i])
		}
	}
	result := b.String()
	if !strings.HasSuffix(result, "\r\n") {
		result += "\r\n"
	}
	return result
}

func buildMIME(from string, msg Outgoing, includeBcc bool) string {
	var b strings.Builder
	writeHeader := func(k, v string) {
		v = strings.ReplaceAll(v, "\r", "")
		v = strings.ReplaceAll(v, "\n", "")
		b.WriteString(k)
		b.WriteString(": ")
		b.WriteString(v)
		b.WriteString("\r\n")
	}
	writeFoldedHeader := func(k, v string) {
		b.WriteString(k)
		b.WriteString(": ")
		b.WriteString(v)
		b.WriteString("\r\n")
	}
	writeHeader("Date", msg.Date.Format(time.RFC1123Z))
	writeHeader("From", formatHeaderAddress(from))
	if rt := strings.TrimSpace(msg.ReplyTo); rt != "" {
		writeHeader("Reply-To", formatHeaderAddress(rt))
	}
	if len(msg.To) > 0 {
		writeFoldedHeader("To", foldAddressHeader("To", msg.To))
	}
	if len(msg.Cc) > 0 {
		writeFoldedHeader("Cc", foldAddressHeader("Cc", msg.Cc))
	}
	if includeBcc && len(msg.Bcc) > 0 {
		writeFoldedHeader("Bcc", foldAddressHeader("Bcc", msg.Bcc))
	}
	writeFoldedHeader("Subject", foldSubjectHeader("Subject", msg.Subject))
	id := strings.TrimSpace(msg.MessageID)
	if strings.HasPrefix(id, "<") && strings.HasSuffix(id, ">") && strings.Contains(id, "@") && !strings.ContainsAny(id, "\r\n\t ") {
		writeHeader("Message-ID", id)
	}
	if msg.InReplyTo != "" {
		writeHeader("In-Reply-To", msg.InReplyTo)
	}
	if msg.References != "" {
		writeFoldedHeader("References", foldSpaceHeader("References", msg.References))
	}
	for _, hdr := range msg.ExtraHeaders {
		k := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(hdr[0], "\r", ""), "\n", ""))
		if k == "" || strings.ContainsAny(k, ":\x00") || isProtectedMIMEHeader(k) {
			continue
		}
		writeHeader(k, hdr[1])
	}
	writeHeader("MIME-Version", "1.0")

	hasHTML := strings.TrimSpace(msg.HTML) != ""
	hasText := strings.TrimSpace(msg.Text) != ""
	if !hasText && !hasHTML {
		hasText = true
		msg.Text = ""
	}

	var inlineAtts, regularAtts []OutgoingAttachment
	for _, att := range msg.Attachments {
		if hasHTML && att.Inline && strings.TrimSpace(att.ContentID) != "" {
			inlineAtts = append(inlineAtts, att)
		} else {
			regularAtts = append(regularAtts, att)
		}
	}

	switch {
	case len(regularAtts) > 0:
		boundary := newMIMEBoundary("urmail-mix")
		writeHeader("Content-Type", "multipart/mixed; boundary="+boundary)
		b.WriteString("\r\n")
		b.WriteString("--" + boundary + "\r\n")
		writeBodyPart(&b, hasText, hasHTML, msg, inlineAtts)
		for _, att := range regularAtts {
			b.WriteString("--" + boundary + "\r\n")
			writeAttachmentPart(&b, att)
		}
		b.WriteString("--" + boundary + "--\r\n")
	case hasHTML && hasText:
		writeAlternativeBody(&b, msg, inlineAtts)
	case hasHTML && len(inlineAtts) > 0:
		writeRelatedHTML(&b, msg.HTML, inlineAtts)
	case hasHTML:
		writeHTMLPart(&b, msg.HTML)
	default:
		writePlainPart(&b, msg.Text)
	}
	return b.String()
}

func writeBodyPart(b *strings.Builder, hasText, hasHTML bool, msg Outgoing, inlineAtts []OutgoingAttachment) {
	if hasHTML && hasText {
		writeAlternativeBody(b, msg, inlineAtts)
		return
	}
	if hasHTML {
		if len(inlineAtts) > 0 {
			writeRelatedHTML(b, msg.HTML, inlineAtts)
			return
		}
		writeHTMLPart(b, msg.HTML)
		b.WriteString("\r\n")
		return
	}
	writePlainPart(b, msg.Text)
	b.WriteString("\r\n")
}

func writeAlternativeBody(b *strings.Builder, msg Outgoing, inlineAtts []OutgoingAttachment) {
	boundary := newMIMEBoundary("urmail-alt")
	b.WriteString("Content-Type: multipart/alternative; boundary=" + boundary + "\r\n\r\n")
	b.WriteString("--" + boundary + "\r\n")
	writePlainPart(b, msg.Text)
	b.WriteString("\r\n--" + boundary + "\r\n")
	if len(inlineAtts) > 0 {
		writeRelatedHTML(b, msg.HTML, inlineAtts)
	} else {
		writeHTMLPart(b, msg.HTML)
		b.WriteString("\r\n")
	}
	b.WriteString("--" + boundary + "--\r\n")
}

func writeRelatedHTML(b *strings.Builder, htmlBody string, inlineAtts []OutgoingAttachment) {
	boundary := newMIMEBoundary("urmail-rel")
	b.WriteString("Content-Type: multipart/related; type=\"text/html\"; boundary=" + boundary + "\r\n\r\n")
	b.WriteString("--" + boundary + "\r\n")
	writeHTMLPart(b, htmlBody)
	b.WriteString("\r\n")
	for _, att := range inlineAtts {
		b.WriteString("--" + boundary + "\r\n")
		writeAttachmentPart(b, att)
	}
	b.WriteString("--" + boundary + "--\r\n")
}

func writePlainPart(b *strings.Builder, text string) {
	b.WriteString("Content-Type: text/plain; charset=UTF-8\r\n")
	b.WriteString("Content-Transfer-Encoding: quoted-printable\r\n\r\n")
	b.WriteString(encodeQuotedPrintable(text))
}

func writeHTMLPart(b *strings.Builder, htmlBody string) {
	b.WriteString("Content-Type: text/html; charset=UTF-8\r\n")
	b.WriteString("Content-Transfer-Encoding: quoted-printable\r\n\r\n")
	b.WriteString(encodeQuotedPrintable(htmlBody))
}

func writeAttachmentPart(b *strings.Builder, att OutgoingAttachment) {
	ctHeader, dispHeader, isEML := formatAttachmentMIMEHeaders(att.ContentType, att.Filename, att.Inline)
	b.WriteString("Content-Type: " + ctHeader + "\r\n")
	// RFC 2046 section 5.2.1 forbids base64 for message/rfc822.
	if isEML {
		b.WriteString("Content-Transfer-Encoding: 8bit\r\n")
	} else {
		b.WriteString("Content-Transfer-Encoding: base64\r\n")
	}
	b.WriteString("Content-Disposition: " + dispHeader + "\r\n")
	if att.ContentID != "" {
		cid := strings.ReplaceAll(strings.ReplaceAll(strings.Trim(att.ContentID, "<>"), "\r", ""), "\n", "")
		b.WriteString("Content-ID: <" + cid + ">\r\n")
	}
	b.WriteString("\r\n")
	if isEML {
		b.Write(att.Content)
	} else {
		b.WriteString(wrapBase64(base64.StdEncoding.EncodeToString(att.Content)))
	}
	b.WriteString("\r\n")
}

func formatAttachmentMIMEHeaders(rawCT, rawName string, inline bool) (ctHeader, dispHeader string, isEML bool) {
	media, params, ctErr := mime.ParseMediaType(rawCT)
	if ctErr != nil || strings.ContainsAny(media, "\r\n") {
		media = "application/octet-stream"
		params = map[string]string{}
	} else {
		delete(params, "name")
	}
	isEML = strings.EqualFold(media, "message/rfc822")
	disposition := "attachment"
	if inline {
		disposition = "inline"
	}
	name := sanitizeFilename(rawName)
	if name == "" {
		name = "attachment"
	}
	if isPrintableASCII(name) {
		baseCT := mime.FormatMediaType(media, params)
		if baseCT == "" {
			baseCT = media
		}
		return baseCT + `; name="` + name + `"`, disposition + `; filename="` + name + `"`, isEML
	}
	params["name"] = name
	ctHeader = mime.FormatMediaType(media, params)
	if ctHeader == "" {
		ctHeader = media
	}
	dispHeader = mime.FormatMediaType(disposition, map[string]string{"filename": name})
	if dispHeader == "" {
		dispHeader = disposition
	}
	return ctHeader, dispHeader, isEML
}

func newMIMEBoundary(prefix string) string {
	var buf [12]byte
	if _, err := rand.Read(buf[:]); err != nil {
		panic("mime boundary entropy unavailable")
	}
	return prefix + "-" + hex.EncodeToString(buf[:])
}

func encodeQuotedPrintable(s string) string {
	// Normalize CRLF and bare CR to LF before feeding quotedprintable.Writer,
	// which emits canonical CRLF line breaks and soft-wraps lines at <= 76 octets.
	normalized := strings.ReplaceAll(strings.ReplaceAll(s, "\r\n", "\n"), "\r", "\n")
	var buf bytes.Buffer
	w := quotedprintable.NewWriter(&buf)
	_, _ = io.WriteString(w, normalized)
	_ = w.Close()
	return buf.String()
}

func formatHeaderAddress(raw string) string {
	cleaned := strings.TrimSpace(strings.ReplaceAll(strings.ReplaceAll(raw, "\r", ""), "\n", ""))
	if cleaned == "" {
		return ""
	}
	if parsed, err := mail.ParseAddress(cleaned); err == nil && parsed != nil && parsed.Address != "" {
		if parsed.Name != "" {
			return parsed.String()
		}
		return parsed.Address
	}
	return cleaned
}

func foldAddressHeader(name string, addrs []string) string {
	const maxLine = 78
	var b strings.Builder
	col := len(name) + 2
	first := true
	for _, raw := range addrs {
		item := formatHeaderAddress(raw)
		if item == "" {
			continue
		}
		if first {
			b.WriteString(item)
			col += len(item)
			first = false
			continue
		}
		if col+2+len(item) > maxLine {
			b.WriteString(",\r\n ")
			b.WriteString(item)
			col = 1 + len(item)
		} else {
			b.WriteString(", ")
			b.WriteString(item)
			col += 2 + len(item)
		}
	}
	return b.String()
}

func foldSubjectHeader(name, subject string) string {
	cleaned := strings.ReplaceAll(strings.ReplaceAll(subject, "\r", ""), "\n", "")
	encoded := mime.QEncoding.Encode("utf-8", cleaned)
	if hasOverlongToken(encoded, 900) {
		encoded = encodeForcedQWords(cleaned)
	}
	return foldSpaceHeader(name, encoded)
}

func foldSpaceHeader(name, value string) string {
	const maxLine = 78
	cleaned := strings.ReplaceAll(strings.ReplaceAll(value, "\r", ""), "\n", "")
	if len(name)+2+len(cleaned) <= maxLine {
		return cleaned
	}
	var b strings.Builder
	col := len(name) + 2
	rest := cleaned
	for len(rest) > 0 {
		sp := strings.IndexByte(rest, ' ')
		var token string
		hasSpace := sp >= 0
		if hasSpace {
			token = rest[:sp]
			rest = rest[sp+1:]
		} else {
			token = rest
			rest = ""
		}
		switch {
		case b.Len() == 0:
			b.WriteString(token)
			col += len(token)
		case col+1+len(token) > maxLine:
			b.WriteString("\r\n ")
			b.WriteString(token)
			col = 1 + len(token)
		default:
			b.WriteByte(' ')
			b.WriteString(token)
			col += 1 + len(token)
		}
		if !hasSpace {
			break
		}
	}
	return b.String()
}

func hasOverlongToken(s string, limit int) bool {
	run := 0
	for i := 0; i < len(s); i++ {
		if s[i] == ' ' {
			run = 0
			continue
		}
		run++
		if run > limit {
			return true
		}
	}
	return false
}

func encodeForcedQWords(s string) string {
	const maxPayload = 54
	var parts []string
	var cur strings.Builder
	for _, r := range s {
		var enc string
		switch {
		case r == ' ':
			enc = "_"
		case r >= 'A' && r <= 'Z' || r >= 'a' && r <= 'z' || r >= '0' && r <= '9':
			enc = string(r)
		default:
			raw := string(r)
			var eb strings.Builder
			for i := 0; i < len(raw); i++ {
				fmt.Fprintf(&eb, "=%02X", raw[i])
			}
			enc = eb.String()
		}
		if cur.Len()+len(enc) > maxPayload && cur.Len() > 0 {
			parts = append(parts, "=?utf-8?q?"+cur.String()+"?=")
			cur.Reset()
		}
		cur.WriteString(enc)
	}
	if cur.Len() > 0 {
		parts = append(parts, "=?utf-8?q?"+cur.String()+"?=")
	}
	return strings.Join(parts, " ")
}

func isPrintableASCII(s string) bool {
	for i := 0; i < len(s); i++ {
		if s[i] < 0x20 || s[i] > 0x7e {
			return false
		}
	}
	return true
}

func sanitizeFilename(name string) string {
	name = strings.ReplaceAll(name, `\`, "_")
	name = strings.ReplaceAll(name, `"`, "_")
	name = strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, name)
	return name
}

func wrapBase64(s string) string {
	var b strings.Builder
	for len(s) > 76 {
		b.WriteString(s[:76])
		b.WriteString("\r\n")
		s = s[76:]
	}
	b.WriteString(s)
	return b.String()
}

func isProtectedMIMEHeader(name string) bool {
	switch strings.ToLower(strings.TrimSpace(name)) {
	case "date", "from", "to", "cc", "bcc", "subject", "message-id",
		"in-reply-to", "references", "mime-version", "content-type",
		"content-transfer-encoding", "reply-to":
		return true
	default:
		return false
	}
}
