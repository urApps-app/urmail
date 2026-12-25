package mailbox

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"mime"
	"net"
	"net/mail"
	"strings"
	"testing"
	"time"
)

func TestNetSubmitterSend(t *testing.T) {
	ln, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	got := make(chan string, 1)
	go func() {
		conn, _ := ln.Accept()
		defer conn.Close()
		r := bufio.NewReader(conn)
		w := bufio.NewWriter(conn)
		write := func(s string) {
			_, _ = io.WriteString(w, s+"\r\n")
			_ = w.Flush()
		}
		write("220 localhost ESMTP")
		line, _ := r.ReadString('\n') // EHLO
		_ = line
		write("250-localhost")
		write("250 AUTH PLAIN LOGIN")
		line, _ = r.ReadString('\n') // AUTH
		if !strings.HasPrefix(strings.ToUpper(line), "AUTH") {
			got <- "missing auth: " + line
			return
		}
		write("235 OK")
		line, _ = r.ReadString('\n') // MAIL
		if !strings.Contains(line, "MAIL FROM:<team@example.test>") {
			write("550 invalid envelope sender")
			got <- "wrong envelope"
			return
		}
		write("250 OK")
		_, _ = r.ReadString('\n') // RCPT
		write("250 OK")
		_, _ = r.ReadString('\n') // DATA
		write("354 Go")
		var payload strings.Builder
		for {
			line, err := r.ReadString('\n')
			if err != nil {
				break
			}
			if line == ".\r\n" {
				break
			}
			payload.WriteString(line)
		}
		write("250 Queued")
		_, _ = r.ReadString('\n') // QUIT
		write("221 Bye")
		got <- payload.String()
	}()

	sub := NetSubmitter{Addr: ln.Addr().String(), Timeout: 2 * time.Second}
	_, err = sub.Send(context.Background(), "alice@example.test", "secret", Outgoing{
		From:    `"Team Desk" <team@example.test>`,
		To:      []string{"bob@example.test"},
		Subject: "Hi",
		Text:    "Hello bob",
	})
	if err != nil {
		t.Fatalf("send: %v", err)
	}
	select {
	case payload := <-got:
		if !strings.Contains(payload, `From: "Team Desk" <team@example.test>`) || !strings.Contains(payload, "Subject: Hi") || !strings.Contains(payload, "Hello bob") {
			t.Fatalf("payload=%q", payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout")
	}
}

func TestNetSubmitterSendAsMaster(t *testing.T) {
	ln, err := (&net.ListenConfig{}).Listen(context.Background(), "tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatalf("listen: %v", err)
	}
	defer ln.Close()

	type capture struct {
		authLine string
		mailFrom string
		rcptTo   []string
		payload  string
		errMsg   string
	}
	gotCh := make(chan capture, 1)
	go func() {
		conn, acceptErr := ln.Accept()
		if acceptErr != nil {
			gotCh <- capture{errMsg: acceptErr.Error()}
			return
		}
		defer conn.Close()
		r := bufio.NewReader(conn)
		w := bufio.NewWriter(conn)
		write := func(s string) {
			_, _ = io.WriteString(w, s+"\r\n")
			_ = w.Flush()
		}
		var capRes capture
		write("220 localhost ESMTP")
		_, _ = r.ReadString('\n') // EHLO
		write("250-localhost")
		write("250 AUTH PLAIN")
		line, _ := r.ReadString('\n') // AUTH PLAIN <b64>
		capRes.authLine = strings.TrimSpace(line)
		write("235 OK")
		line, _ = r.ReadString('\n') // MAIL FROM
		capRes.mailFrom = strings.TrimSpace(line)
		write("250 OK")
		for {
			line, _ = r.ReadString('\n')
			trimmed := strings.TrimSpace(line)
			if strings.HasPrefix(strings.ToUpper(trimmed), "RCPT TO:") {
				capRes.rcptTo = append(capRes.rcptTo, trimmed)
				write("250 OK")
				continue
			}
			if strings.EqualFold(trimmed, "DATA") {
				write("354 Go")
				break
			}
			capRes.errMsg = "unexpected command: " + trimmed
			gotCh <- capRes
			return
		}
		var payload strings.Builder
		for {
			line, rErr := r.ReadString('\n')
			if rErr != nil || line == ".\r\n" {
				break
			}
			payload.WriteString(line)
		}
		capRes.payload = payload.String()
		write("250 Queued")
		_, _ = r.ReadString('\n') // QUIT
		write("221 Bye")
		gotCh <- capRes
	}()

	sub := NetSubmitter{Addr: ln.Addr().String(), Timeout: 2 * time.Second}
	res, err := sub.SendAsMaster(context.Background(), "Alice@Example.Test", "", "master-secret", Outgoing{
		From:    `"Alice" <alice@example.test>`,
		To:      []string{"bob@example.test"},
		Bcc:     []string{"hidden@example.test"},
		Subject: "Master Auth Test",
		Text:    "Body text",
	})
	if err != nil {
		t.Fatalf("SendAsMaster: %v", err)
	}
	if len(res.Raw) == 0 || strings.Contains(string(res.Raw), "hidden@example.test") {
		t.Fatalf("unexpected raw payload (empty or leaked Bcc): %q", string(res.Raw))
	}

	select {
	case c := <-gotCh:
		if c.errMsg != "" {
			t.Fatalf("smtp server error: %s", c.errMsg)
		}
		parts := strings.SplitN(c.authLine, " ", 3)
		if len(parts) != 3 || !strings.EqualFold(parts[0], "AUTH") || !strings.EqualFold(parts[1], "PLAIN") {
			t.Fatalf("unexpected AUTH line: %q", c.authLine)
		}
		decoded, decErr := base64.StdEncoding.DecodeString(parts[2])
		if decErr != nil {
			t.Fatalf("decode AUTH PLAIN: %v", decErr)
		}
		wantAuth := "\x00alice@example.test*urmail-master\x00master-secret"
		if string(decoded) != wantAuth {
			t.Fatalf("AUTH PLAIN = %q, want %q", string(decoded), wantAuth)
		}
		if c.mailFrom != "MAIL FROM:<alice@example.test>" {
			t.Fatalf("MAIL FROM = %q, want MAIL FROM:<alice@example.test>", c.mailFrom)
		}
		if len(c.rcptTo) != 2 {
			t.Fatalf("RCPT TO count = %d (%v), want 2", len(c.rcptTo), c.rcptTo)
		}
		if !strings.Contains(c.payload, `From: "Alice" <alice@example.test>`) || strings.Contains(c.payload, "Bcc:") {
			t.Fatalf("unexpected MIME payload: %q", c.payload)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timeout waiting for SMTP capture")
	}
}

func TestNetSubmitterSendAsMasterRejectsInvalid(t *testing.T) {
	dialCalled := false
	sub := NetSubmitter{
		Addr: "127.0.0.1:587",
		DialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
			dialCalled = true
			return nil, errors.New("should not dial")
		},
	}

	cases := []struct {
		name         string
		addr         string
		fromAddress  string
		masterUser   string
		masterSecret string
		msg          Outgoing
	}{
		{
			name:         "non-loopback public host",
			addr:         "smtp.example.com:587",
			fromAddress:  "alice@example.test",
			masterUser:   "urmail-master",
			masterSecret: "secret",
			msg:          Outgoing{To: []string{"bob@example.test"}, Text: "hi"},
		},
		{
			name:         "empty master secret",
			addr:         "127.0.0.1:587",
			fromAddress:  "alice@example.test",
			masterUser:   "urmail-master",
			masterSecret: "",
			msg:          Outgoing{To: []string{"bob@example.test"}, Text: "hi"},
		},
		{
			name:         "invalid master user with separator",
			addr:         "127.0.0.1:587",
			fromAddress:  "alice@example.test",
			masterUser:   "bad*user",
			masterSecret: "secret",
			msg:          Outgoing{To: []string{"bob@example.test"}, Text: "hi"},
		},
		{
			name:         "invalid sender address with asterisk",
			addr:         "127.0.0.1:587",
			fromAddress:  "alice*evil@example.test",
			masterUser:   "urmail-master",
			masterSecret: "secret",
			msg:          Outgoing{To: []string{"bob@example.test"}, Text: "hi"},
		},
		{
			name:         "spoofed msg.From mismatch",
			addr:         "127.0.0.1:587",
			fromAddress:  "alice@example.test",
			masterUser:   "urmail-master",
			masterSecret: "secret",
			msg:          Outgoing{From: "boss@example.test", To: []string{"bob@example.test"}, Text: "hi"},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			dialCalled = false
			s := sub
			s.Addr = tc.addr
			_, err := s.SendAsMaster(context.Background(), tc.fromAddress, tc.masterUser, tc.masterSecret, tc.msg)
			if !errors.Is(err, ErrMasterSubmitDenied) {
				t.Fatalf("err = %v, want ErrMasterSubmitDenied", err)
			}
			if dialCalled {
				t.Fatal("DialContext should not have been called for rejected master submission")
			}
		})
	}
}

func TestBuildMIMEWireCompliance(t *testing.T) {
	recipients := make([]string, 0, 25)
	for i := 0; i < 25; i++ {
		recipients = append(recipients, fmt.Sprintf("recipient-%02d@example.test", i))
	}
	longSubject := "超长中文邮件标题测试 " + strings.Repeat("合同审批进度同步通知", 12)
	longPlain := "first\rsecond\nthird " + strings.Repeat("word", 600)
	longHTML := `<p>Hello ` + strings.Repeat("<span>content</span>", 150) + `<img src="cid:logo@example.test"></p>`

	msg := Outgoing{
		From:    `"Alice" <alice@corp.example>`,
		To:      recipients,
		Subject: longSubject,
		Text:    longPlain,
		HTML:    longHTML,
		Attachments: []OutgoingAttachment{
			{
				Filename:    "logo.png",
				ContentType: "image/png",
				ContentID:   "logo@example.test",
				Inline:      true,
				Content:     []byte("png-bytes"),
			},
			{
				Filename:    "合同_2026.pdf",
				ContentType: "application/pdf",
				Content:     []byte("%PDF-1.7"),
			},
		},
	}

	raw1 := BuildMIME("alice@corp.example", msg)
	raw2 := BuildMIME("alice@corp.example", msg)

	// Zero bare CR or bare LF anywhere on the wire (RFC 5321 §2.3.8).
	for i := 0; i < len(raw1); i++ {
		if raw1[i] == '\r' && (i+1 >= len(raw1) || raw1[i+1] != '\n') {
			t.Fatalf("bare CR found at offset %d", i)
		}
		if raw1[i] == '\n' && (i == 0 || raw1[i-1] != '\r') {
			t.Fatalf("bare LF found at offset %d", i)
		}
	}

	// Every physical SMTP line must stay within RFC 5321's 998-octet limit.
	for i, line := range strings.Split(raw1, "\r\n") {
		if len(line) > 998 {
			t.Fatalf("line %d exceeds 998 octets (%d bytes)", i+1, len(line))
		}
	}

	// Boundaries must be randomized and never use the old hardcoded inner boundary.
	if strings.Contains(raw1, "urmail-alt-inner") {
		t.Fatal("hardcoded urmail-alt-inner boundary must not be used")
	}
	if raw1 == raw2 {
		t.Fatal("expected distinct randomized boundaries/message-ids across builds")
	}

	// Inline CID attachment must be wrapped in multipart/related with type="text/html" (RFC 2387 §3.1).
	if !strings.Contains(raw1, "multipart/mixed") || !strings.Contains(raw1, "multipart/alternative") || !strings.Contains(raw1, `multipart/related; type="text/html"; boundary=`) {
		t.Fatalf("expected mixed + alternative + related (type=\"text/html\") MIME structure, got:\n%s", raw1)
	}
	// Non-ASCII filename must use RFC 2231 extended encoding.
	if !strings.Contains(raw1, "filename*=utf-8''") || !strings.Contains(raw1, "name*=utf-8''") {
		t.Fatalf("expected RFC 2231 filename*/name* encoding, got:\n%s", raw1)
	}

	parsed, err := mail.ReadMessage(strings.NewReader(raw1))
	if err != nil {
		t.Fatalf("mail.ReadMessage failed: %v", err)
	}
	msgID := parsed.Header.Get("Message-ID")
	if !strings.HasSuffix(msgID, "@corp.example>") {
		t.Fatalf("Message-ID = %q, want sender domain @corp.example>", msgID)
	}
	dec := &mime.WordDecoder{}
	gotSubject, err := dec.DecodeHeader(parsed.Header.Get("Subject"))
	if err != nil || gotSubject != longSubject {
		t.Fatalf("decoded Subject = %q (err=%v), want %q", gotSubject, err, longSubject)
	}
	gotTo, err := mail.ParseAddressList(parsed.Header.Get("To"))
	if err != nil || len(gotTo) != len(recipients) {
		t.Fatalf("parsed To len=%d err=%v, want %d", len(gotTo), err, len(recipients))
	}

	// Round-trip through our own MIME parser to confirm body and attachments survive intact.
	text, htmlBody, atts, err := parseMIMEBodyStrict([]byte(raw1))
	if err != nil {
		t.Fatalf("parseMIMEBodyStrict failed: %v", err)
	}
	if !strings.Contains(text, "first\r\nsecond\r\nthird") {
		t.Fatalf("plain body did not round-trip: %q", text[:min(80, len(text))])
	}
	if !strings.Contains(htmlBody, `<img src="cid:logo@example.test">`) {
		t.Fatalf("html body did not round-trip: %q", htmlBody[:min(120, len(htmlBody))])
	}
	if len(atts) != 2 || atts[0].Filename != "logo.png" || !atts[0].Inline || atts[1].Filename != "合同_2026.pdf" {
		t.Fatalf("attachments did not round-trip: %+v", atts)
	}
}
