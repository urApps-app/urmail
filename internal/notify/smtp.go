package notify

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"errors"
	"fmt"
	"io"
	"mime"
	"mime/quotedprintable"
	"net"
	"net/mail"
	"net/smtp"
	"strconv"
	"strings"
	"time"
)

// ErrSubmissionUnknown prevents replay after ambiguous SMTP submission.
var ErrSubmissionUnknown = errors.New("notification SMTP submission requires reconciliation")

// SMTPConfig is encrypted as one platform-owned setting, never a public DTO.
type SMTPConfig struct {
	Enabled     bool   `json:"enabled"`
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Username    string `json:"username"`
	Password    string `json:"password"`
	From        string `json:"from"`
	ImplicitTLS bool   `json:"implicit_tls"`
}

// Validate checks relay configuration without contacting the remote server.
func (c SMTPConfig) Validate() error {
	if c.Host == "" || c.Port < 1 || c.Port > 65535 || strings.ContainsAny(c.Host, "\r\n /\\@") || (c.Username == "") != (c.Password == "") {
		return errors.New("invalid notification channel")
	}
	addr, err := mail.ParseAddress(c.From)
	if err != nil || addr.Address != c.From || strings.ContainsAny(c.From, "\r\n") {
		return errors.New("invalid notification sender")
	}
	return nil
}

// Message contains the durable notification content submitted to a relay.
type Message struct {
	ID                int64
	To, Subject, Body string
}

// Sender submits one message through an explicitly configured relay.
type Sender func(context.Context, SMTPConfig, Message) error

// SendSMTP uses the managed transactional relay and verified TLS. Once DATA
// begins, transport failures retain an uncertain delivery instead of replaying.
func SendSMTP(ctx context.Context, cfg SMTPConfig, m Message) error {
	return sendSMTP(ctx, cfg, m, nil)
}

func sendSMTP(ctx context.Context, cfg SMTPConfig, m Message, roots *x509.CertPool) error {
	if err := cfg.Validate(); err != nil {
		return err
	}
	addr, err := mail.ParseAddress(m.To)
	if err != nil || addr.Address != m.To || strings.ContainsAny(m.To+m.Subject, "\r\n") {
		return errors.New("invalid notification recipient")
	}
	conn, err := (&net.Dialer{Timeout: 10 * time.Second}).DialContext(ctx, "tcp", net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port)))
	if err != nil {
		return errors.New("notification relay unavailable")
	}
	defer func() { _ = conn.Close() }()
	deadline := time.Now().Add(30 * time.Second)
	if d, ok := ctx.Deadline(); ok && d.Before(deadline) {
		deadline = d
	}
	if err = conn.SetDeadline(deadline); err != nil {
		return errors.New("notification deadline unavailable")
	}
	tlsConfig := &tls.Config{ServerName: cfg.Host, MinVersion: tls.VersionTLS12, RootCAs: roots}
	if cfg.ImplicitTLS {
		secured := tls.Client(conn, tlsConfig)
		if err = secured.HandshakeContext(ctx); err != nil {
			return errors.New("notification TLS unavailable")
		}
		conn = secured
	}
	client, err := smtp.NewClient(conn, cfg.Host)
	if err != nil {
		return errors.New("notification SMTP unavailable")
	}
	defer func() { _ = client.Close() }()
	if !cfg.ImplicitTLS {
		if ok, _ := client.Extension("STARTTLS"); !ok {
			return errors.New("notification TLS required")
		}
		if err = client.StartTLS(tlsConfig); err != nil {
			return errors.New("notification TLS unavailable")
		}
	}
	if cfg.Username != "" {
		if err = client.Auth(smtp.PlainAuth("", cfg.Username, cfg.Password, cfg.Host)); err != nil {
			return errors.New("notification relay authentication failed")
		}
	}
	if err = client.Mail(cfg.From); err != nil {
		return errors.New("notification envelope refused")
	}
	if err = client.Rcpt(m.To); err != nil {
		return errors.New("notification recipient refused")
	}
	data, err := client.Data()
	if err != nil {
		return ErrSubmissionUnknown
	}
	raw := buildNotificationMIME(cfg, m, time.Now().UTC())
	if _, err = data.Write([]byte(raw)); err != nil {
		return ErrSubmissionUnknown
	}
	if err = data.Close(); err != nil {
		return ErrSubmissionUnknown
	}
	// A failed QUIT cannot undo a confirmed DATA acceptance.
	_ = client.Quit()
	return nil
}

func buildNotificationMIME(cfg SMTPConfig, m Message, now time.Time) string {
	domain := "localhost"
	if parsed, err := mail.ParseAddress(cfg.From); err == nil && parsed != nil {
		if at := strings.LastIndexByte(parsed.Address, '@'); at >= 0 && at+1 < len(parsed.Address) {
			if d := strings.TrimSpace(strings.ToLower(parsed.Address[at+1:])); d != "" {
				domain = d
			}
		}
	}
	normalizedBody := strings.ReplaceAll(strings.ReplaceAll(m.Body, "\r\n", "\n"), "\r", "\n")
	var qp bytes.Buffer
	qpw := quotedprintable.NewWriter(&qp)
	_, _ = io.WriteString(qpw, normalizedBody)
	_ = qpw.Close()
	subject := foldNotificationSubject("Subject", m.Subject)
	return fmt.Sprintf(
		"Date: %s\r\nFrom: %s\r\nTo: %s\r\nSubject: %s\r\nMessage-ID: <notification-%d@%s>\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=UTF-8\r\nContent-Transfer-Encoding: quoted-printable\r\nAuto-Submitted: auto-generated\r\n\r\n%s\r\n",
		now.UTC().Format(time.RFC1123Z),
		cfg.From,
		m.To,
		subject,
		m.ID,
		domain,
		qp.String(),
	)
}

func foldNotificationSubject(name, subject string) string {
	const maxLine = 78
	cleaned := strings.ReplaceAll(strings.ReplaceAll(subject, "\r", ""), "\n", "")
	encoded := mime.QEncoding.Encode("utf-8", cleaned)
	if hasNotificationOverlongToken(encoded, 900) {
		encoded = encodeNotificationForcedQWords(cleaned)
	}
	if len(name)+2+len(encoded) <= maxLine {
		return encoded
	}
	var b strings.Builder
	col := len(name) + 2
	rest := encoded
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

func hasNotificationOverlongToken(s string, limit int) bool {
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

func encodeNotificationForcedQWords(s string) string {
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
