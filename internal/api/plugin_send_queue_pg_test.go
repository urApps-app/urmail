package api

import (
	"bytes"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bushixiucai/urmail/internal/secrets"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestDelegatedQueueRequiresActiveSchedulerPG(t *testing.T) {
	p, app := testdb.OpenMigrated(t)
	box, err := secrets.New(bytes.Repeat([]byte{7}, 32))
	if err != nil {
		t.Fatal(err)
	}
	for _, tc := range []struct {
		name string
		opts Options
		want int
	}{
		{"native disabled", Options{}, 503},
		{"development", Options{WebmailNative: true, DevMode: true}, 503},
		{"workers held", Options{WebmailNative: true, WorkersHeld: true}, 503},
		// A healthy replica continues to the normal mailbox permission check.
		{"enabled without a grant", Options{WebmailNative: true}, 403},
	} {
		t.Run(tc.name, func(t *testing.T) {
			opts := tc.opts
			opts.PlatformPool, opts.AppPool, opts.Secrets = p, app, box
			opts.PluginInternalSecret = "fixture-only-internal-secret"
			router := New(opts)
			req := httptest.NewRequestWithContext(t.Context(), http.MethodPost, "/api/v1/internal/plugin-mail/mailboxes/1/send-queue", strings.NewReader(`{"action":"submit","link_id":1,"key":"fixture-delegated-0001","to":["alice@example.test"]}`))
			req.Header.Set("X-Plugin-ID", "telegram")
			req.Header.Set("X-Internal-Secret", opts.PluginInternalSecret)
			req.Header.Set("Content-Type", "application/json")
			result := httptest.NewRecorder()
			router.ServeHTTP(result, req)
			if result.Code != tc.want {
				t.Fatalf("status=%d want=%d response=%s", result.Code, tc.want, result.Body.String())
			}
		})
	}
}
