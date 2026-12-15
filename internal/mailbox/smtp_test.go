package mailbox

import (
	"bufio"
	"context"
	"encoding/base64"
	"errors"
	"io"
	"net"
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
