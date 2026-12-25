package forwardrelay

import (
	"bufio"
	"context"
	"net"
	"net/mail"
	"slices"
	"strings"
	"testing"
	"time"
)

type stubDMARCLookup struct {
	policies map[string]DMARCPolicy
}

func (s stubDMARCLookup) LookupPolicy(_ context.Context, domain string) DMARCPolicy {
	return s.policies[strings.ToLower(domain)]
}

func TestRewriteForDMARCStrictPolicy(t *testing.T) {
	raw := "From: Chase Bank <alerts@chase.com>\r\n" +
		"To: alice@example.com\r\n" +
		"Subject: Statement Ready\r\n" +
		"DKIM-Signature: v=1; a=rsa-sha256; d=chase.com; s=s1; b=stale\r\n" +
		"\r\n" +
		"Hello body.\r\n"

	lookup := stubDMARCLookup{policies: map[string]DMARCPolicy{
		"chase.com": PolicyReject,
	}}
	out := string(RewriteForDMARC(context.Background(), []byte(raw), "alice@example.com", lookup))

	if strings.Contains(out, "DKIM-Signature:") {
		t.Fatalf("stale DKIM-Signature was not stripped: %s", out)
	}
	if !strings.Contains(out, "From: ") || !strings.Contains(out, "<alice@example.com>") {
		t.Fatalf("From was not encapsulated to envelope sender: %s", out)
	}
	if !strings.Contains(out, "Reply-To: Chase Bank <alerts@chase.com>\r\n") {
		t.Fatalf("Reply-To was not preserved: %s", out)
	}
	if !strings.Contains(out, "X-Original-From: Chase Bank <alerts@chase.com>\r\n") {
		t.Fatalf("X-Original-From missing: %s", out)
	}
}

func TestRewriteForDMARCNoneOrSameDomainUntouched(t *testing.T) {
	raw := "From: Alice <alice@example.org>\r\nTo: alice@example.com\r\nDKIM-Signature: v=1; d=example.org\r\n\r\nHi\r\n"
	lookup := stubDMARCLookup{policies: map[string]DMARCPolicy{
		"example.org": PolicyNone,
	}}
	out := string(RewriteForDMARC(context.Background(), []byte(raw), "alice@example.com", lookup))
	if out != raw {
		t.Fatalf("expected p=none message to stay untouched, got:\n%s", out)
	}
}

func TestServerRelaysToUpstream(t *testing.T) {
	received := make(chan string, 1)

	srv := New(Config{
		ListenAddr:   "127.0.0.1:0",
		UpstreamAddr: "127.0.0.1:10029",
		Hostname:     "box.example.test",
		DMARCLookup:  stubDMARCLookup{policies: map[string]DMARCPolicy{"bank.test": PolicyQuarantine}},
		Dial: func(_ context.Context, _, _ string) (net.Conn, error) {
			upClient, upServer := net.Pipe()
			go func() {
				defer func() { _ = upServer.Close() }()
				r := bufio.NewReader(upServer)
				_, _ = upServer.Write([]byte("220 upstream ESMTP\r\n"))
				var sb strings.Builder
				inData := false
				for {
					line, readErr := r.ReadString('\n')
					if readErr != nil {
						break
					}
					if inData {
						if line == ".\r\n" {
							inData = false
							_, _ = upServer.Write([]byte("250 2.0.0 Ok\r\n"))
							continue
						}
						sb.WriteString(line)
						continue
					}
					upper := strings.ToUpper(line)
					switch {
					case strings.HasPrefix(upper, "EHLO"):
						_, _ = upServer.Write([]byte("250-upstream\r\n250 8BITMIME\r\n"))
					case strings.HasPrefix(upper, "MAIL FROM:"), strings.HasPrefix(upper, "RCPT TO:"):
						_, _ = upServer.Write([]byte("250 Ok\r\n"))
					case strings.HasPrefix(upper, "DATA"):
						inData = true
						_, _ = upServer.Write([]byte("354 End data\r\n"))
					case strings.HasPrefix(upper, "QUIT"):
						_, _ = upServer.Write([]byte("221 Bye\r\n"))
						received <- sb.String()
						return
					}
				}
			}()
			return upClient, nil
		},
	})
	clientConn, serverConn := net.Pipe()
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	go srv.handleConn(ctx, serverConn)
	defer func() { _ = clientConn.Close() }()
	r := bufio.NewReader(clientConn)
	_, _ = r.ReadString('\n') // 220

	cmds := []string{
		"EHLO dovecot.local\r\n",
		"MAIL FROM:<alice@example.com>\r\n",
		"RCPT TO:<user@gmail.com>\r\n",
		"DATA\r\n",
		"Message-ID: <dovecot-sieve-1@box.example.test>\r\nMessage-Id: 2662725243705188865#2026121702268531\r\nFrom: Bank <no-reply@bank.test>\r\nTo: alice@example.com\r\nSubject: Alert\r\n\r\nTest\r\n.\r\n",
		"QUIT\r\n",
	}
	for _, cmd := range cmds {
		if _, err := clientConn.Write([]byte(cmd)); err != nil {
			t.Fatal(err)
		}
		switch {
		case strings.HasPrefix(cmd, "EHLO"):
			for {
				line, _ := r.ReadString('\n')
				if strings.HasPrefix(line, "250 ") {
					break
				}
			}
		case !strings.HasSuffix(cmd, "\r\n.\r\n"):
			line, _ := r.ReadString('\n')
			if strings.HasPrefix(line, "4") || strings.HasPrefix(line, "5") {
				t.Fatalf("unexpected SMTP error for %q: %s", cmd, line)
			}
		default:
			line, _ := r.ReadString('\n')
			if !strings.HasPrefix(line, "250 ") {
				t.Fatalf("expected 250 after DATA, got: %s", line)
			}
		}
	}

	got := <-received
	if !strings.Contains(got, "<alice@example.com>") || !strings.Contains(got, "Reply-To: Bank <no-reply@bank.test>") {
		t.Fatalf("relayed message missing DMARC encapsulation: %s", got)
	}
	if count := countHeader(got, "message-id"); count != 1 {
		t.Fatalf("expected 1 Message-ID header after relay, got %d:\n%s", count, got)
	}
	if !strings.Contains(got, "Message-ID: <dovecot-sieve-1@box.example.test>\r\n") {
		t.Fatalf("expected valid Dovecot Message-ID to be kept:\n%s", got)
	}
	if !strings.Contains(got, "X-Original-Message-ID: 2662725243705188865#2026121702268531\r\n") {
		t.Fatalf("expected malformed Message-Id preserved as X-Original-Message-ID:\n%s", got)
	}
}

func TestNullReversePathCanReceiveRecipients(t *testing.T) {
	client, server := net.Pipe()
	defer client.Close()
	if err := client.SetDeadline(time.Now().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	go New(Config{}).handleConn(t.Context(), server)
	in := bufio.NewReader(client)
	if _, err := in.ReadString('\n'); err != nil {
		t.Fatal(err)
	}
	for _, step := range []struct{ command, reply string }{
		{"RCPT TO:<recipient@example.test>", "503 "},
		{"MAIL FROM:<>", "250 "},
		{"RCPT TO:<recipient@example.test>", "250 "},
		{"RSET", "250 "},
		{"RCPT TO:<recipient@example.test>", "503 "},
		{"QUIT", "221 "},
	} {
		if _, err := client.Write([]byte(step.command + "\r\n")); err != nil {
			t.Fatal(err)
		}
		line, err := in.ReadString('\n')
		if err != nil || !strings.HasPrefix(line, step.reply) {
			t.Fatalf("%s: %q, %v", step.command, line, err)
		}
	}
}

func TestNormalizeMessageIDCollapsesDovecotAndMalformedID(t *testing.T) {
	raw := "X-Sieve: Pigeonhole Sieve 0.5.19\r\n" +
		"Message-ID: <dovecot-sieve-1797596785-803862-0@box.urmail.cn>\r\n" +
		"Date: Fri, 18 Dec 2026 20:26:20 +0800\r\n" +
		"Message-Id: 2662725243705188865#2026121702268531\r\n" +
		"From: ZA Bank <notice@mail.bank.za.group>\r\n" +
		"To: tiger@urmail.cn\r\n" +
		"\r\n" +
		"Body content\r\n"

	out := string(NormalizeMessageID([]byte(raw), "box.urmail.cn"))

	if count := countHeader(out, "message-id"); count != 1 {
		t.Fatalf("expected exactly 1 Message-ID header, got %d:\n%s", count, out)
	}
	if !strings.Contains(out, "Message-ID: <dovecot-sieve-1797596785-803862-0@box.urmail.cn>\r\n") {
		t.Fatalf("expected valid Dovecot Message-ID to be kept:\n%s", out)
	}
	if !strings.Contains(out, "X-Original-Message-ID: 2662725243705188865#2026121702268531\r\n") {
		t.Fatalf("expected malformed Message-Id to be recorded in X-Original-Message-ID:\n%s", out)
	}
	if !strings.HasSuffix(out, "\r\n\r\nBody content\r\n") {
		t.Fatalf("message body altered:\n%s", out)
	}
}

func TestNormalizeMessageIDReplacesSoleMalformedID(t *testing.T) {
	raw := "From: ZA Bank <notice@mail.bank.za.group>\r\n" +
		"Message-Id: 2662725243705188865#2026121702268531\r\n" +
		"DKIM-Signature: v=1; a=rsa-sha256; d=mail.bank.za.group; h=from:message-id:subject; b=abc\r\n" +
		"DKIM-Signature: v=1; a=rsa-sha256; d=mail.bank.za.group; h=from:to:subject; b=keep\r\n" +
		"Subject: Notice\r\n" +
		"\r\n" +
		"Hello\r\n"

	out := string(NormalizeMessageID([]byte(raw), "box.urmail.cn"))

	if count := countHeader(out, "message-id"); count != 1 {
		t.Fatalf("expected exactly 1 Message-ID header, got %d:\n%s", count, out)
	}
	if !strings.Contains(out, "Message-ID: <forward-relay-") || !strings.Contains(out, "@box.urmail.cn>\r\n") {
		t.Fatalf("expected generated RFC 5322 Message-ID:\n%s", out)
	}
	if strings.Contains(out, "b=abc") {
		t.Fatalf("expected DKIM-Signature signing message-id to be stripped:\n%s", out)
	}
	if !strings.Contains(out, "b=keep") {
		t.Fatalf("expected DKIM-Signature not signing message-id to be preserved:\n%s", out)
	}
	if !strings.Contains(out, "X-Original-Message-ID: 2662725243705188865#2026121702268531\r\n") {
		t.Fatalf("expected X-Original-Message-ID:\n%s", out)
	}
}

func TestNormalizeMessageIDSingleValidOrAbsentUntouched(t *testing.T) {
	for _, raw := range []string{
		"From: Alice <alice@example.org>\r\nMessage-ID: <ok-123@example.org>\r\n\r\nHi\r\n",
		"From: Alice <alice@example.org>\r\nSubject: No ID\r\n\r\nHi\r\n",
	} {
		if got := string(NormalizeMessageID([]byte(raw), "box.urmail.cn")); got != raw {
			t.Fatalf("expected message to stay untouched.\nwant:\n%s\ngot:\n%s", raw, got)
		}
	}
}

func TestNormalizeMessageIDDuplicateValidKeepsFirst(t *testing.T) {
	raw := "Message-ID: <first@example.org>\r\n" +
		"Message-ID: <second@example.org>\r\n" +
		"Subject: Dup\r\n" +
		"\r\n" +
		"Body\r\n"

	out := string(NormalizeMessageID([]byte(raw), "box.urmail.cn"))
	if count := countHeader(out, "message-id"); count != 1 {
		t.Fatalf("expected 1 Message-ID header, got %d:\n%s", count, out)
	}
	if !strings.Contains(out, "Message-ID: <first@example.org>\r\n") {
		t.Fatalf("expected first valid Message-ID to be kept:\n%s", out)
	}
	if !strings.Contains(out, "X-Original-Message-ID: <second@example.org>\r\n") {
		t.Fatalf("expected duplicate Message-ID recorded in X-Original-Message-ID:\n%s", out)
	}
}

func countHeader(raw, name string) int {
	sepIdx, _ := findHeaderBodySeparator([]byte(raw))
	if sepIdx < 0 {
		return 0
	}
	count := 0
	for _, h := range splitHeaderLines(raw[:sepIdx]) {
		k, _, ok := strings.Cut(h, ":")
		if ok && strings.EqualFold(strings.TrimSpace(k), name) {
			count++
		}
	}
	return count
}

func TestRewriteForDMARCValidRFC5322FromWithASCIIAddressAndSpecials(t *testing.T) {
	lookup := stubDMARCLookup{policies: map[string]DMARCPolicy{
		"gmail.com": PolicyReject,
		"acme.com":  PolicyQuarantine,
	}}
	for _, tc := range []struct {
		name     string
		fromHdr  string
		wantName string
	}{
		{
			name:     "bare ascii address without display name",
			fromHdr:  "alice@gmail.com",
			wantName: "alice@gmail.com (via bob@urmail.cn)",
		},
		{
			name:     "display name with comma and period",
			fromHdr:  `"Acme, Inc." <info@acme.com>`,
			wantName: "Acme, Inc. (via bob@urmail.cn)",
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			raw := "From: " + tc.fromHdr + "\r\nTo: bob@urmail.cn\r\nSubject: Hi\r\n\r\nBody\r\n"
			out := RewriteForDMARC(context.Background(), []byte(raw), "bob@urmail.cn", lookup)
			msg, err := mail.ReadMessage(strings.NewReader(string(out)))
			if err != nil {
				t.Fatalf("mail.ReadMessage failed: %v", err)
			}
			parsed, err := mail.ParseAddress(msg.Header.Get("From"))
			if err != nil {
				t.Fatalf("rewritten From %q is not valid RFC 5322: %v", msg.Header.Get("From"), err)
			}
			if parsed.Address != "bob@urmail.cn" || parsed.Name != tc.wantName {
				t.Fatalf("parsed From = %+v, want Name=%q Address=bob@urmail.cn", parsed, tc.wantName)
			}
		})
	}
}

func TestDMARCLookupCandidatesUsesPublicSuffixList(t *testing.T) {
	cases := []struct {
		domain string
		want   []string
	}{
		{"mail.bank.co.uk", []string{"_dmarc.mail.bank.co.uk", "_dmarc.bank.co.uk"}},
		{"bank.co.uk", []string{"_dmarc.bank.co.uk"}},
		{"sub.example.com", []string{"_dmarc.sub.example.com", "_dmarc.example.com"}},
		{"example.com", []string{"_dmarc.example.com"}},
	}
	for _, tc := range cases {
		got := dmarcLookupCandidates(tc.domain)
		if !slices.Equal(got, tc.want) {
			t.Fatalf("dmarcLookupCandidates(%q) = %v, want %v", tc.domain, got, tc.want)
		}
	}
}

func TestParseDMARCRecordRequiresInitialVersionTag(t *testing.T) {
	for _, invalid := range []string{
		"p=reject; v=DMARC1",
		"note=contains v=DMARC1; p=reject",
		"v=dmarc1; p=reject",
		"v=SPF1; p=reject",
	} {
		if p, ok := parseDMARCRecord(invalid, false); ok {
			t.Fatalf("invalid DMARC record %q accepted as %q", invalid, p)
		}
	}
	if p, ok := parseDMARCRecord("v=DMARC1; p=reject; sp=quarantine", false); !ok || p != PolicyReject {
		t.Fatalf("root policy = (%q, %v), want (reject, true)", p, ok)
	}
	if p, ok := parseDMARCRecord("v=DMARC1; p=reject; sp=quarantine", true); !ok || p != PolicyQuarantine {
		t.Fatalf("subdomain policy = (%q, %v), want (quarantine, true)", p, ok)
	}
}

func TestRelayMessagePartialWriteDoesNotSendDataTerminator(t *testing.T) {
	sawDotTerminator := make(chan bool, 1)
	srv := New(Config{
		Hostname:    "box.example.test",
		DMARCLookup: stubDMARCLookup{},
		Dial: func(_ context.Context, _, _ string) (net.Conn, error) {
			upClient, upServer := net.Pipe()
			go func() {
				defer func() { _ = upServer.Close() }()
				r := bufio.NewReader(upServer)
				_, _ = upServer.Write([]byte("220 upstream ESMTP\r\n"))
				for {
					line, err := r.ReadString('\n')
					if err != nil {
						sawDotTerminator <- false
						return
					}
					upper := strings.ToUpper(line)
					switch {
					case strings.HasPrefix(upper, "EHLO"):
						_, _ = upServer.Write([]byte("250 upstream\r\n"))
					case strings.HasPrefix(upper, "MAIL FROM:"), strings.HasPrefix(upper, "RCPT TO:"):
						_, _ = upServer.Write([]byte("250 Ok\r\n"))
					case strings.HasPrefix(upper, "DATA"):
						_, _ = upServer.Write([]byte("354 Go\r\n"))
						// Read only the first chunk then drop the connection so wc.Write fails mid-stream.
						buf := make([]byte, 16)
						_, _ = r.Read(buf)
						sawDotTerminator <- false
						return
					}
				}
			}()
			return upClient, nil
		},
	})
	large := "From: alice@example.org\r\nTo: bob@example.org\r\nSubject: Big\r\n\r\n" + strings.Repeat("x", 128*1024) + "\r\n"
	if err := srv.relayMessage(context.Background(), "alice@example.org", []string{"bob@example.org"}, []byte(large)); err == nil {
		t.Fatal("expected error when upstream closes mid-DATA write")
	}
	if <-sawDotTerminator {
		t.Fatal("partial DATA write must not send dot terminator")
	}
}
