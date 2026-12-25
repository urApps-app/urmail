package dkimsign_test

import (
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/base64"
	"encoding/pem"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/emersion/go-msgauth/dkim"

	"github.com/bushixiucai/urmail/internal/dkimsign"
)

const testSelector = "mail"

const crlfMessage = "From: Alice <alice@example.test>\r\nTo: Bob <bob@remote.test>\r\nSubject: s3 probe\r\nDate: Thu, 27 Nov 2026 00:00:00 +0000\r\nMessage-ID: <m1@example.test>\r\nMIME-Version: 1.0\r\n\r\nbody line\r\n"

func provisionKey(t *testing.T, dir, domain string) *rsa.PrivateKey {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	domainDir := filepath.Join(dir, domain)
	if err = os.MkdirAll(domainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	der := x509.MarshalPKCS1PrivateKey(key)
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: der})
	if err = os.WriteFile(filepath.Join(domainDir, testSelector+".private"), pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}
	return key
}

// txtFor builds the mail._domainkey TXT record the verifier needs, the same
// record the live DNS already publishes for the mail selector.
func txtFor(pub *rsa.PublicKey) string {
	der, err := x509.MarshalPKIXPublicKey(pub)
	if err != nil {
		panic(err)
	}
	return "v=DKIM1; k=rsa; p=" + base64.StdEncoding.EncodeToString(der)
}

// TestSignAndVerifyRoundTrip is the QA acceptance basis for the signing
// path: the produced DKIM-Signature verifies under the standards verifier
// (go-msgauth dkim — RFC 6376 semantics, the same contract Perl Mail::DKIM
// enforces) against the published public key.
func TestSignAndVerifyRoundTrip(t *testing.T) {
	dir := t.TempDir()
	key := provisionKey(t, dir, "example.test")
	store := dkimsign.NewStore(dir, testSelector)

	signer, ok, err := store.KeyFor("example.test")
	if err != nil || !ok {
		t.Fatalf("KeyFor(example.test) ok=%v err=%v", ok, err)
	}
	value, err := dkimsign.SignHeader([]byte(crlfMessage), signer, "example.test", testSelector)
	if err != nil {
		t.Fatal(err)
	}
	if value == "" {
		t.Fatal("empty signature header value")
	}
	// The value is a folded header using LF (\n) continuation separators per
	// the Postfix/libmilter SMFIR_INSHEADER contract. It must contain no CR
	// bytes and no trailing newline.
	if !strings.Contains(value, "\n") {
		t.Fatalf("expected folded signature header with LF continuations: %q", value)
	}
	if strings.Contains(value, "\r") {
		t.Fatalf("signature header contains CR byte (causes bare CR on wire): %q", value)
	}
	if strings.HasSuffix(value, "\n") {
		t.Fatalf("signature header contains trailing LF: %q", value)
	}

	// Reconstruct the wire message as real Postfix cleanup + smtp does:
	// SMFIR_INSHEADER splits on LF and emits CRLF for each line.
	signed := "DKIM-Signature: " + strings.ReplaceAll(value, "\n", "\r\n") + "\r\n" + crlfMessage
	if strings.Contains(signed, "\r\r") || strings.Count(signed, "\r") != strings.Count(signed, "\r\n") {
		t.Fatalf("reconstructed message contains malformed CR sequence: %q", signed)
	}
	txt := txtFor(&key.PublicKey)
	verifications, err := dkim.VerifyWithOptions(strings.NewReader(signed), &dkim.VerifyOptions{
		LookupTXT: func(domain string) ([]string, error) {
			if strings.HasPrefix(domain, testSelector+"._domainkey.") {
				return []string{txt}, nil
			}
			return nil, os.ErrNotExist
		},
	})
	if err != nil {
		t.Fatalf("verify failed hard: %v", err)
	}
	if len(verifications) != 1 {
		t.Fatalf("verifications=%d, want 1", len(verifications))
	}
	if err := verifications[0].Err; err != nil {
		t.Fatalf("signature did not verify: %v (sig=%q)", err, value)
	}
	// Verify RFC 6376 §5.4.1 MIME/routing headers are covered by h=.
	signedHeaders := make(map[string]bool)
	for _, k := range verifications[0].HeaderKeys {
		signedHeaders[strings.ToLower(k)] = true
	}
	for _, want := range []string{"from", "to", "cc", "subject", "date", "message-id", "mime-version", "content-type", "content-transfer-encoding"} {
		if !signedHeaders[want] {
			t.Fatalf("DKIM h= missing required header %q (got %v)", want, verifications[0].HeaderKeys)
		}
	}
}

// TestUnknownDomainSkipsSigning pins the degrade posture: a From-domain
// without a provisioned key yields an empty signature (no header inserted,
// mail flows unsigned under the chain's accept default).
func TestUnknownDomainSkipsSigning(t *testing.T) {
	dir := t.TempDir()
	provisionKey(t, dir, "example.test")
	store := dkimsign.NewStore(dir, testSelector)
	_, ok, err := store.KeyFor("foreign.test")
	if err != nil || ok {
		t.Fatalf("unknown domain must return ok=false, got ok=%v err=%v", ok, err)
	}
	domains, err := store.SignDomains()
	if err != nil || len(domains) != 1 || domains[0] != "example.test" {
		t.Fatalf("SignDomains=%v err=%v", domains, err)
	}
}

func provisionKeyWithSelector(t *testing.T, dir, domain, selector string) {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 1024)
	if err != nil {
		t.Fatal(err)
	}
	domainDir := filepath.Join(dir, domain)
	if err = os.MkdirAll(domainDir, 0o755); err != nil {
		t.Fatal(err)
	}
	der := x509.MarshalPKCS1PrivateKey(key)
	pemBytes := pem.EncodeToMemory(&pem.Block{Type: "RSA PRIVATE KEY", Bytes: der})
	if err = os.WriteFile(filepath.Join(domainDir, selector+".private"), pemBytes, 0o600); err != nil {
		t.Fatal(err)
	}
}

func TestKeyAndSelectorForDynamicSelectors(t *testing.T) {
	dir := t.TempDir()
	provisionKeyWithSelector(t, dir, "custom.test", "s2026")
	provisionKeyWithSelector(t, dir, "fallback.test", testSelector)
	provisionKeyWithSelector(t, dir, "unsafe.test", testSelector)

	selectorsJSON := `{"custom.test":"s2026","unsafe.test":"../evil"}`
	if err := os.WriteFile(filepath.Join(dir, "selectors.json"), []byte(selectorsJSON), 0o600); err != nil {
		t.Fatal(err)
	}

	store := dkimsign.NewStore(dir, testSelector)

	if _, sel, ok, err := store.KeyAndSelectorFor("custom.test"); err != nil || !ok || sel != "s2026" {
		t.Fatalf("custom.test = (sel=%q, ok=%v, err=%v), want (s2026, true, nil)", sel, ok, err)
	}
	if _, sel, ok, err := store.KeyAndSelectorFor("fallback.test"); err != nil || !ok || sel != testSelector {
		t.Fatalf("fallback.test = (sel=%q, ok=%v, err=%v), want (%q, true, nil)", sel, ok, err, testSelector)
	}
	if _, sel, ok, err := store.KeyAndSelectorFor("unsafe.test"); err != nil || !ok || sel != testSelector {
		t.Fatalf("unsafe.test = (sel=%q, ok=%v, err=%v), want (%q, true, nil)", sel, ok, err, testSelector)
	}

	domains, err := store.SignDomains()
	if err != nil || len(domains) != 3 {
		t.Fatalf("SignDomains=%v err=%v, want 3 domains", domains, err)
	}
}
