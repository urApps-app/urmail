package handlers

import (
	"context"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/linkconfirm"
)

// F-956fe89d4f: hostless http(s) URLs must not pass link confirmation.
func TestLinkConfirmRejectsHostlessURL(t *testing.T) {
	signer := linkconfirm.NewSigner([]byte("render-key"))
	token, err := signer.Sign(linkconfirm.Payload{
		MailboxID: 9, UID: 7, Expires: time.Now().Add(time.Hour).Unix(),
		URL: "https:/attacker.test/path",
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := &MailboxNativeHandler{RenderKey: []byte("render-key")}
	r := linkConfirmRouter(t, handler)
	req := httptest.NewRequestWithContext(context.Background(), http.MethodGet,
		"/api/v1/mailbox/links/confirm?t="+url.QueryEscape(token), nil)
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, req)
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("hostless url accepted: %d %s", rec.Code, rec.Body.String())
	}
	if linkconfirm.NeedsConfirm("https:/attacker.test/path") {
		t.Fatal("NeedsConfirm must refuse hostless URLs")
	}
}

// F-62db357c3d: the POST redirect must reject cross-site POSTs.
func TestLinkConfirmPOSTRejectsCrossSite(t *testing.T) {
	signer := linkconfirm.NewSigner([]byte("render-key"))
	token, err := signer.Sign(linkconfirm.Payload{
		MailboxID: 9, UID: 7, Expires: time.Now().Add(time.Hour).Unix(),
		URL: "https://example.com/path",
	})
	if err != nil {
		t.Fatal(err)
	}
	handler := &MailboxNativeHandler{RenderKey: []byte("render-key")}
	r := linkConfirmRouter(t, handler)

	post := func(origin, fetchSite string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(context.Background(), http.MethodPost,
			"/api/v1/mailbox/links/confirm", strings.NewReader("t="+url.QueryEscape(token)))
		req.Host = "mail.example.test"
		req.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		if origin != "" {
			req.Header.Set("Origin", origin)
		}
		if fetchSite != "" {
			req.Header.Set("Sec-Fetch-Site", fetchSite)
		}
		rec := httptest.NewRecorder()
		r.ServeHTTP(rec, req)
		return rec
	}

	if rec := post("https://evil.test", "cross-site"); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site origin accepted: %d", rec.Code)
	}
	if rec := post("", "cross-site"); rec.Code != http.StatusForbidden {
		t.Fatalf("cross-site fetch metadata accepted: %d", rec.Code)
	}
	if rec := post("https://mail.example.test", "same-origin"); rec.Code != http.StatusFound {
		t.Fatalf("same-origin POST rejected: %d", rec.Code)
	}
}
