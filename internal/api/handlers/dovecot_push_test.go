package handlers

import (
	"context"
	"encoding/base64"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

type fakeDovecotPushStore struct {
	lastUser   string
	lastFolder string
	lastEvent  string
	calls      int
	found      bool
	target     DovecotPushTarget
}

func (f *fakeDovecotPushStore) ResolveAndNotifyMailChanged(_ context.Context, userEmail, folder, event string) (DovecotPushTarget, bool, error) {
	f.calls++
	f.lastUser = userEmail
	f.lastFolder = folder
	f.lastEvent = event
	return f.target, f.found, nil
}

func TestDovecotPushHandlerAuthAndNotify(t *testing.T) {
	gin.SetMode(gin.TestMode)

	store := &fakeDovecotPushStore{
		found:  true,
		target: DovecotPushTarget{TenantID: 1, MailboxID: 42, AccountProfileID: 123},
	}
	var callbackCalled bool
	h := &DovecotPushHandler{
		Secret: "super-secret-dovecot-push",
		Store:  store,
		OnMailChanged: func(target DovecotPushTarget, folder, event string) {
			callbackCalled = target.MailboxID == 42 && folder == "INBOX" && event == "MessageNew"
		},
	}

	r := gin.New()
	r.POST("/api/v1/internal/dovecot/push", h.Handle)

	// 1. Missing secret -> 401.
	reqNoAuth := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/internal/dovecot/push",
		strings.NewReader(`{"user":"alice@example.com","mailbox":"INBOX","event":"MessageNew"}`))
	reqNoAuth.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, reqNoAuth)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("missing secret status = %d, want 401", rec.Code)
	}

	// 2. Wrong secret -> 401.
	reqBadAuth := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/internal/dovecot/push",
		strings.NewReader(`{"user":"alice@example.com","mailbox":"INBOX","event":"MessageNew"}`))
	reqBadAuth.Header.Set("Content-Type", "application/json")
	reqBadAuth.Header.Set(HeaderDovecotPushSecret, "wrong-secret")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, reqBadAuth)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("wrong secret status = %d, want 401", rec.Code)
	}

	// 3. Valid X-Urmail-Dovecot-Push-Secret -> 202 Accepted.
	reqHdr := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/internal/dovecot/push",
		strings.NewReader(`{"user":"alice@example.com","mailbox":"INBOX","event":"MessageNew"}`))
	reqHdr.Header.Set("Content-Type", "application/json")
	reqHdr.Header.Set(HeaderDovecotPushSecret, "super-secret-dovecot-push")
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, reqHdr)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("valid header status = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !callbackCalled || store.calls != 1 {
		t.Fatalf("expected callback & store invocation, calls=%d callback=%v", store.calls, callbackCalled)
	}

	// 4. Valid HTTP Basic Auth (native Dovecot ox driver format) -> 202 Accepted.
	reqBasic := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/internal/dovecot/push",
		strings.NewReader(`{"user":"alice@example.com","mailbox":"Sent","event":"FlagsSet"}`))
	reqBasic.Header.Set("Content-Type", "application/json")
	reqBasic.Header.Set("Authorization", "Basic "+base64.StdEncoding.EncodeToString([]byte("urmail-push:super-secret-dovecot-push")))
	rec = httptest.NewRecorder()
	r.ServeHTTP(rec, reqBasic)
	if rec.Code != http.StatusAccepted || store.lastFolder != "Sent" || store.lastEvent != "FlagsSet" {
		t.Fatalf("basic auth status = %d folder=%q event=%q", rec.Code, store.lastFolder, store.lastEvent)
	}
}
