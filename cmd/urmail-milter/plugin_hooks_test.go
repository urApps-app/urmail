package main

import (
	"bytes"
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/emersion/go-msgauth/dkim"
	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"

	"github.com/bushixiucai/urmail/internal/dkimsign"
	"github.com/bushixiucai/urmail/internal/mailspam"
)

type mockHookInvoker struct {
	calls []struct {
		stage string
		req   plugingo.HookRequest
	}
	fn func(ctx context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error)
}

func (m *mockHookInvoker) InvokeHook(ctx context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
	m.calls = append(m.calls, struct {
		stage string
		req   plugingo.HookRequest
	}{stage: stage, req: req})
	return m.fn(ctx, stage, req)
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(req *http.Request) (*http.Response, error) {
	return f(req)
}

func TestPluginHookClientEnvAndRequest(t *testing.T) {
	t.Setenv("URMAIL_PLUGIN_HOST_URL", "")
	t.Setenv("URMAIL_PLUGIN_INTERNAL_SECRET", "")
	t.Setenv("URMAIL_PLUGIN_HOOK_SECRET", "")
	if got := newPluginHookClientFromEnv(); got != nil {
		t.Fatalf("expected nil invoker when URL is empty, got %T", got)
	}

	client := NewPluginHookClient("http://plugin-host.internal:8090/", "top-secret")
	if client.httpClient.Timeout != hookClientTimeout {
		t.Fatalf("timeout = %v, want %v", client.httpClient.Timeout, hookClientTimeout)
	}
	var gotMethod, gotPath, gotSecret string
	var gotReq plugingo.HookRequest
	client.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
		gotMethod = r.Method
		gotPath = r.URL.Path
		gotSecret = r.Header.Get("X-Urmail-Internal-Secret")
		if err := json.NewDecoder(r.Body).Decode(&gotReq); err != nil {
			t.Fatalf("decode request: %v", err)
		}
		respBytes, _ := json.Marshal(plugingo.HookPipelineResponse{
			Action:     "add_header",
			AddHeaders: [][2]string{{"X-Plugin-Tag", "ok"}},
		})
		return &http.Response{
			StatusCode: http.StatusOK,
			Body:       io.NopCloser(bytes.NewReader(respBytes)),
			Header:     make(http.Header),
		}, nil
	})

	resp, err := client.InvokeHook(context.Background(), "smtp.submission@1", plugingo.HookRequest{
		Domain: "example.test",
	})
	if err != nil {
		t.Fatalf("InvokeHook: %v", err)
	}
	if gotMethod != http.MethodPost || gotPath != "/_internal/hooks/smtp.submission@1" {
		t.Fatalf("unexpected request %s %s", gotMethod, gotPath)
	}
	if gotSecret != "top-secret" {
		t.Fatalf("secret header = %q, want top-secret", gotSecret)
	}
	if gotReq.Stage != "smtp.submission@1" || gotReq.Domain != "example.test" {
		t.Fatalf("unexpected hook request: %+v", gotReq)
	}
	if resp.Action != "add_header" || len(resp.AddHeaders) != 1 {
		t.Fatalf("unexpected hook response: %+v", resp)
	}
}

func TestSignHandlerSubmissionHookBeforeDKIM(t *testing.T) {
	keyDir := t.TempDir()
	domainDir := filepath.Join(keyDir, "example.test")
	if err := os.MkdirAll(domainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	privPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "RSA PRIVATE KEY",
		Bytes: x509.MarshalPKCS1PrivateKey(priv),
	})
	if err := os.WriteFile(filepath.Join(domainDir, "mail.private"), privPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	txtRecord := "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(pubDER)

	baseReq := mailspam.VerdictRequest{
		SASLUser:     "alice@example.test",
		EnvelopeFrom: "alice@example.test",
		Recipients:   []string{"bob@remote.test"},
		PeerAddr:     "127.0.0.1:41234",
		Headers: []mailspam.Header{
			{Name: "From", Value: "Alice <alice@example.test>"},
			{Name: "To", Value: "Bob <bob@remote.test>"},
			{Name: "Subject", Value: "hello"},
		},
		FullBody: append(bytes.Repeat([]byte("a"), 70000), []byte("\r\n")...),
	}

	t.Run("adds_header_and_dkim_verifies", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(_ context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				if stage != "smtp.submission@1" {
					t.Fatalf("unexpected stage %q", stage)
				}
				if req.Domain != "example.test" {
					t.Fatalf("domain = %q", req.Domain)
				}
				if len(req.BodySample) != maxHookBodySampleBytes {
					t.Fatalf("body sample length = %d, want %d", len(req.BodySample), maxHookBodySampleBytes)
				}
				return plugingo.HookPipelineResponse{
					Action:     "add_header",
					AddHeaders: [][2]string{{"X-Company-Disclaimer", "Confidential"}},
				}, nil
			},
		}
		h := &signHandler{
			store: dkimsign.NewStore(keyDir, "mail"),
			hooks: hooks,
		}
		resp := h.Decide(context.Background(), baseReq)
		if len(resp.InsertHeaders) != 2 {
			t.Fatalf("expected DKIM-Signature + X-Company-Disclaimer, got %+v", resp.InsertHeaders)
		}
		if resp.InsertHeaders[0][0] != "DKIM-Signature" {
			t.Fatalf("first inserted header = %q, want DKIM-Signature", resp.InsertHeaders[0][0])
		}
		if resp.InsertHeaders[1][0] != "X-Company-Disclaimer" || resp.InsertHeaders[1][1] != "Confidential" {
			t.Fatalf("second inserted header = %+v", resp.InsertHeaders[1])
		}

		// Reconstruct the wire message as real Postfix does after SMFIR_INSHEADER:
		// values carry LF continuations with no CR, and Postfix emits CRLF.
		var msg bytes.Buffer
		for _, hdr := range resp.InsertHeaders {
			if strings.Contains(hdr[1], "\r") {
				t.Fatalf("inserted header %s contains CR byte: %q", hdr[0], hdr[1])
			}
			msg.WriteString(hdr[0])
			msg.WriteString(": ")
			msg.WriteString(strings.ReplaceAll(hdr[1], "\n", "\r\n"))
			msg.WriteString("\r\n")
		}
		msg.Write(headersBytes(baseReq.Headers))
		msg.Write(baseReq.FullBody)

		verifications, verifyErr := dkim.VerifyWithOptions(bytes.NewReader(msg.Bytes()), &dkim.VerifyOptions{
			LookupTXT: func(domain string) ([]string, error) {
				if strings.HasPrefix(domain, "mail._domainkey.example.test") {
					return []string{txtRecord}, nil
				}
				return nil, os.ErrNotExist
			},
		})
		if verifyErr != nil {
			t.Fatalf("dkim verify failed: %v", verifyErr)
		}
		if len(verifications) != 1 || verifications[0].Err != nil {
			t.Fatalf("dkim verification result invalid: %+v", verifications)
		}
	})

	t.Run("defer_returns_tempfail", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				return plugingo.HookPipelineResponse{Action: "defer", Reason: "rate limited"}, nil
			},
		}
		h := &signHandler{store: dkimsign.NewStore(keyDir, "mail"), hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if !resp.TempFail || resp.TempFailReason != "rate limited" {
			t.Fatalf("expected TempFail, got %+v", resp)
		}
	})

	t.Run("reject_returns_reject", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				return plugingo.HookPipelineResponse{Action: "reject", Reason: "dlp blocked"}, nil
			},
		}
		h := &signHandler{store: dkimsign.NewStore(keyDir, "mail"), hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if !resp.Reject || resp.RejectReason != "dlp blocked" {
			t.Fatalf("expected Reject, got %+v", resp)
		}
	})

	t.Run("hook_error_fails_open", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				return plugingo.HookPipelineResponse{}, errors.New("host down")
			},
		}
		h := &signHandler{store: dkimsign.NewStore(keyDir, "mail"), hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if len(resp.InsertHeaders) != 1 || resp.InsertHeaders[0][0] != "DKIM-Signature" {
			t.Fatalf("expected DKIM-Signature on fail-open, got %+v", resp)
		}
	})
}

func TestInboundHandlerDecide(t *testing.T) {
	baseReq := mailspam.VerdictRequest{
		EnvelopeFrom: "sender@external.example",
		Recipients:   []string{"alice@example.test"},
		PeerAddr:     "127.0.0.1:41234",
		Headers: []mailspam.Header{
			{Name: "From", Value: "sender@external.example"},
			{Name: "X-Urmail-Folder", Value: "ForgedFolder"},
			{Name: "X-Urmail-Tags", Value: "forged"},
		},
		BodySample: []byte("hello"),
	}

	t.Run("strips_forged_headers_and_injects_trusted_headers", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(_ context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				switch stage {
				case "smtp.inbound@1":
					return plugingo.HookPipelineResponse{
						Action:     "add_header",
						AddHeaders: [][2]string{{"X-Inbound-Checked", "true"}},
					}, nil
				case "message.before_store@1":
					found := false
					for _, h := range req.Headers {
						if h[0] == "X-Inbound-Checked" && h[1] == "true" {
							found = true
						}
					}
					if !found {
						t.Fatalf("expected X-Inbound-Checked from smtp.inbound@1 in %+v", req.Headers)
					}
					return plugingo.HookPipelineResponse{
						Action: "quarantine",
						Folder: "Receipts",
						Tags:   []string{"finance", "auto"},
					}, nil
				default:
					t.Fatalf("unexpected stage %q", stage)
					return plugingo.HookPipelineResponse{}, nil
				}
			},
		}
		h := &inboundHandler{hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if len(hooks.calls) != 2 {
			t.Fatalf("expected 2 hook calls, got %d", len(hooks.calls))
		}
		if len(resp.DeleteHeaders) != 2 || resp.DeleteHeaders[0] != "X-Urmail-Folder" || resp.DeleteHeaders[1] != "X-Urmail-Tags" {
			t.Fatalf("unexpected DeleteHeaders: %v", resp.DeleteHeaders)
		}
		wantHeaders := map[string]string{
			"X-Inbound-Checked": "true",
			"X-UrMail-Spam":     "yes",
			"X-Urmail-Folder":   "Receipts",
			"X-Urmail-Tags":     "finance,auto",
		}
		gotHeaders := make(map[string]string)
		for _, kv := range resp.InsertHeaders {
			gotHeaders[kv[0]] = kv[1]
		}
		for k, v := range wantHeaders {
			if gotHeaders[k] != v {
				t.Fatalf("header %s = %q, want %q (all=%+v)", k, gotHeaders[k], v, resp.InsertHeaders)
			}
		}
	})

	t.Run("defer_short_circuits_and_returns_tempfail", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				return plugingo.HookPipelineResponse{Action: "defer", Reason: "greylist"}, nil
			},
		}
		h := &inboundHandler{hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if len(hooks.calls) != 1 {
			t.Fatalf("expected short-circuit after 1 call, got %d", len(hooks.calls))
		}
		if !resp.TempFail || resp.TempFailReason != "greylist" {
			t.Fatalf("expected TempFail, got %+v", resp)
		}
		if len(resp.DeleteHeaders) != 2 {
			t.Fatalf("expected forged headers stripped even on defer, got %v", resp.DeleteHeaders)
		}
	})

	t.Run("reject_short_circuits_and_returns_reject", func(t *testing.T) {
		hooks := &mockHookInvoker{
			fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
				return plugingo.HookPipelineResponse{Action: "reject", Reason: "malware"}, nil
			},
		}
		h := &inboundHandler{hooks: hooks}
		resp := h.Decide(context.Background(), baseReq)
		if len(hooks.calls) != 1 {
			t.Fatalf("expected short-circuit after 1 call, got %d", len(hooks.calls))
		}
		if !resp.Reject || resp.RejectReason != "malware" {
			t.Fatalf("expected Reject, got %+v", resp)
		}
		if len(resp.DeleteHeaders) != 2 {
			t.Fatalf("expected forged headers stripped even on reject, got %v", resp.DeleteHeaders)
		}
	})
}

// The milter parses untrusted internet mail, so it must only ever be handed the
// scoped hook secret, never the broader internal/control secrets.
func TestPluginHookClientFromEnvUsesScopedHookSecret(t *testing.T) {
	capture := func(t *testing.T) string {
		t.Helper()
		inv := newPluginHookClientFromEnv()
		client, ok := inv.(*PluginHookClient)
		if !ok {
			t.Fatalf("expected *PluginHookClient, got %T", inv)
		}
		var got string
		client.httpClient.Transport = roundTripFunc(func(r *http.Request) (*http.Response, error) {
			got = r.Header.Get("X-Urmail-Internal-Secret")
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{}`)), Header: make(http.Header)}, nil
		})
		if _, err := client.InvokeHook(context.Background(), "smtp.inbound@1", plugingo.HookRequest{}); err != nil {
			t.Fatalf("InvokeHook: %v", err)
		}
		return got
	}

	t.Setenv("URMAIL_PLUGIN_HOST_URL", "http://plugin-host.internal:8090")
	t.Setenv("URMAIL_PLUGIN_INTERNAL_SECRET", "internal-secret")
	t.Setenv("URMAIL_PLUGIN_HOST_CONTROL_SECRET", "control-secret")
	t.Setenv("URMAIL_PLUGIN_HOOK_SECRET", "hook-secret")
	if got := capture(t); got != "hook-secret" {
		t.Fatalf("milter must present the hook secret, got %q", got)
	}

	// Pre-split deployments (INTERNAL only) keep working.
	t.Setenv("URMAIL_PLUGIN_HOOK_SECRET", "")
	if got := capture(t); got != "internal-secret" {
		t.Fatalf("INTERNAL-only fallback must apply, got %q", got)
	}
}

func TestApplyHeaderMutationsIndexZeroOrderAndDedupe(t *testing.T) {
	orig := []mailspam.Header{
		{Name: "From", Value: "Alice <alice@example.test>"},
		{Name: "Subject", Value: "Original Subject"},
		{Name: "X-Tag", Value: "old"},
	}
	updated, ins, dels := applyHeaderMutations(
		orig,
		[][2]string{{"Subject", "Added Subject"}, {"X-Tag", "from-add"}, {"X-Only-Add", "a"}},
		[][2]string{{"X-Tag", "from-set-1"}, {"X-Tag", "from-set-2"}, {"X-New-Set", "v"}},
	)
	// X-Tag existed in orig so must be deleted; X-New-Set did not exist in orig.
	if len(dels) != 1 || dels[0] != "X-Tag" {
		t.Fatalf("dels = %v, want [X-Tag]", dels)
	}
	// insertHeaders must have deduped X-Tag to only its final SetHeaders value.
	wantIns := [][2]string{
		{"Subject", "Added Subject"},
		{"X-Only-Add", "a"},
		{"X-Tag", "from-set-2"},
		{"X-New-Set", "v"},
	}
	if len(ins) != len(wantIns) {
		t.Fatalf("ins = %+v, want %+v", ins, wantIns)
	}
	for i := range wantIns {
		if ins[i] != wantIns[i] {
			t.Fatalf("ins[%d] = %+v, want %+v", i, ins[i], wantIns[i])
		}
	}
	// Updated must match Postfix index-0 top-down order: inserted headers first,
	// then remaining original headers (Original Subject is bottom-most so RFC 6376
	// picks the exact same Subject that Postfix puts at the bottom on the wire).
	if updated[0].Name != "Subject" || updated[0].Value != "Added Subject" {
		t.Fatalf("expected added Subject at top (index 0), got %+v", updated)
	}
	if last := updated[len(updated)-1]; last.Name != "Subject" || last.Value != "Original Subject" {
		t.Fatalf("expected original Subject at bottom, got %+v", updated)
	}
}

func TestSignHandlerAddSubjectHeaderStillVerifiesDKIM(t *testing.T) {
	keyDir := t.TempDir()
	domainDir := filepath.Join(keyDir, "example.test")
	if err := os.MkdirAll(domainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	priv, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	privPEM := pem.EncodeToMemory(&pem.Block{
		Type:  "RSA PRIVATE KEY",
		Bytes: x509.MarshalPKCS1PrivateKey(priv),
	})
	if err := os.WriteFile(filepath.Join(domainDir, "mail.private"), privPEM, 0o600); err != nil {
		t.Fatal(err)
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&priv.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	txtRecord := "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(pubDER)

	baseReq := mailspam.VerdictRequest{
		SASLUser:     "alice@example.test",
		EnvelopeFrom: "alice@example.test",
		Recipients:   []string{"bob@remote.test"},
		PeerAddr:     "127.0.0.1:41234",
		Headers: []mailspam.Header{
			{Name: "From", Value: "Alice <alice@example.test>"},
			{Name: "To", Value: "Bob <bob@remote.test>"},
			{Name: "Subject", Value: "Original Subject"},
		},
		FullBody: []byte("body\r\n"),
	}
	hooks := &mockHookInvoker{
		fn: func(context.Context, string, plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
			return plugingo.HookPipelineResponse{
				Action:     "add_header",
				AddHeaders: [][2]string{{"Subject", "Extra Subject"}},
			}, nil
		},
	}
	h := &signHandler{store: dkimsign.NewStore(keyDir, "mail"), hooks: hooks}
	resp := h.Decide(context.Background(), baseReq)

	// Reconstruct the exact wire message Postfix sends after index-0 inserts.
	var msg bytes.Buffer
	for _, hdr := range resp.InsertHeaders {
		msg.WriteString(hdr[0] + ": " + strings.ReplaceAll(hdr[1], "\n", "\r\n") + "\r\n")
	}
	msg.Write(headersBytes(baseReq.Headers))
	msg.Write(baseReq.FullBody)

	verifications, verifyErr := dkim.VerifyWithOptions(bytes.NewReader(msg.Bytes()), &dkim.VerifyOptions{
		LookupTXT: func(domain string) ([]string, error) {
			if strings.HasPrefix(domain, "mail._domainkey.example.test") {
				return []string{txtRecord}, nil
			}
			return nil, os.ErrNotExist
		},
	})
	if verifyErr != nil || len(verifications) != 1 || verifications[0].Err != nil {
		t.Fatalf("DKIM verification failed after AddHeaders Subject: err=%v verifs=%+v", verifyErr, verifications)
	}
}

func TestInboundServerWireExtractsAttachmentsForAttachmentScan(t *testing.T) {
	var scanned []plugingo.HookAttachment
	hooks := &mockHookInvoker{
		fn: func(_ context.Context, stage string, req plugingo.HookRequest) (plugingo.HookPipelineResponse, error) {
			if stage == attachmentScanStage {
				scanned = append(scanned, req.Attachments...)
			}
			return plugingo.HookPipelineResponse{Action: "allow"}, nil
		},
	}
	srv := newInboundServer("127.0.0.1:0", hooks)
	if !srv.Config.KeepFullBody {
		t.Fatal("newInboundServer must enable KeepFullBody for attachment.scan@1")
	}
	ctx, cancel := context.WithCancel(context.Background())
	t.Cleanup(cancel)
	if err := srv.Listen(ctx); err != nil {
		t.Fatalf("Listen: %v", err)
	}
	bound, ok := srv.BoundAddr()
	if !ok {
		t.Fatal("BoundAddr unavailable")
	}
	go func() { _ = srv.Serve(ctx) }()

	// Drive real milter TCP wire against newInboundServer.
	client := startWireClientAt(t, bound)
	client.handshake()
	client.sendConnect("sender.remote", "4", []byte{198, 51, 100, 10})
	client.expectContinue()
	client.helo("sender.remote")
	client.mail("sender@remote.test")
	client.rcpt("alice@example.test")
	client.data()
	client.header("From", "sender@remote.test")
	client.header("To", "alice@example.test")
	client.header("Content-Type", `multipart/mixed; boundary="BOUND"`)
	payload := "secret-attachment-bytes"
	body := "--BOUND\r\nContent-Type: text/plain\r\n\r\nhello\r\n" +
		"--BOUND\r\nContent-Type: application/octet-stream\r\nContent-Disposition: attachment; filename=\"probe.bin\"\r\nContent-Transfer-Encoding: base64\r\n\r\n" +
		base64.StdEncoding.EncodeToString([]byte(payload)) + "\r\n--BOUND--\r\n"
	client.bodyChunk(body)
	cmd, _ := client.eom()
	if cmd != 'c' {
		t.Fatalf("EOM reply = %q, want 'c'", cmd)
	}
	client.quit()

	if len(scanned) != 1 || scanned[0].Filename != "probe.bin" || scanned[0].SHA256 == "" {
		t.Fatalf("attachment.scan@1 did not receive attachment via newInboundServer wire: %+v", scanned)
	}
	decoded, err := base64.StdEncoding.DecodeString(scanned[0].ContentBase64)
	if err != nil || string(decoded) != payload {
		t.Fatalf("attachment payload mismatch: %q err=%v", decoded, err)
	}
}
