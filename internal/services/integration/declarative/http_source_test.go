package declarative

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"net/http"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/platform/ssrf"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

type fakePluginSource map[string]plugin.PluginRecord

func (f fakePluginSource) GetPlugin(_ context.Context, id string) (plugin.PluginRecord, error) {
	if rec, ok := f[id]; ok {
		return rec, nil
	}
	return plugin.PluginRecord{}, plugin.ErrPluginNotFound
}

type fakeAccess struct{ enabled bool }

func (f fakeAccess) IsEnabled(context.Context, string, string, int64, int64) (bool, error) {
	return f.enabled, nil
}
func (f fakeAccess) HasDelegatedScopes(context.Context, int64, int64, string, []string) (bool, error) {
	return f.enabled, nil
}

type fakeHTTPPolicy func(appID, host string) error

func (f fakeHTTPPolicy) CheckDeclarativeHTTPHost(_ context.Context, appID, host string) error {
	return f(appID, host)
}

func makeHitokotoRecord(appID, publisher string, ownerMailboxID int64) plugin.PluginRecord {
	raw := []byte(`{
		"schema_version": 5, "kind": "plugin", "runtime": "declarative",
		"id": "local.hitokoto", "name": "Hitokoto", "version": "1.0.0", "publisher": "local",
		"compatibility": {"urmail_version": ">=2.7.0", "dsl": ">=1.1.0"},
		"views": [{
			"id": "widget", "title": "Hitokoto",
			"dsl": {
				"dsl": 1,
				"state": {"category": "f"},
				"data": {
					"quote": {
						"kind": "http",
						"url": "https://v1.hitokoto.cn/?c=f",
						"query": {"encode": "json", "c": {"$expr": "coalesce(state.category, 'f')"}},
						"cache_ttl": 60
					}
				},
				"root": {"type": "text", "value": {"$expr": "coalesce(data.quote.value.hitokoto, '')"}}
			}
		}]
	}`)
	m, _ := plugin.ValidateDeclarativeManifest(raw)
	m.ID = appID
	m.Publisher = publisher
	return plugin.PluginRecord{
		ID:                 appID,
		Version:            "1.0.0",
		ActiveVersion:      "1.0.0",
		Publisher:          publisher,
		OwnerMailboxID:     ownerMailboxID,
		Manifest:           m,
		Enabled:            true,
		ApprovedByOperator: true,
		Status:             plugin.StatusRunning,
		ApprovedScopes:     m.Scopes,
		ApprovedHosts:      m.AllowedHosts,
	}
}

func publicGuard() *ssrf.Guard {
	return &ssrf.Guard{
		LookupIP: func(_ context.Context, _, host string) ([]net.IP, error) {
			if host == "v1.hitokoto.cn" {
				return []net.IP{net.ParseIP("93.184.216.34")}, nil
			}
			return []net.IP{net.ParseIP("127.0.0.1")}, nil
		},
	}
}

func TestQueryHTTP_CacheBypassAndQueryMerge(t *testing.T) {
	calls := 0
	var lastURL string
	rt := &Runtime{
		Plugins: fakePluginSource{
			"user.7.hitokoto": makeHitokotoRecord("user.7.hitokoto", plugin.PersonalPublisher, 7),
		},
		Access:    fakeAccess{enabled: true},
		SSRFGuard: publicGuard(),
		HTTPClient: &http.Client{
			Transport: roundTripFunc(func(r *http.Request) (*http.Response, error) {
				calls++
				lastURL = r.URL.String()
				body := `{"hitokoto":"quote-` + string(rune('0'+calls)) + `","from":"book"}`
				return &http.Response{
					StatusCode: http.StatusOK,
					Header:     http.Header{"Content-Type": []string{"application/json"}},
					Body:       io.NopCloser(strings.NewReader(body)),
				}, nil
			}),
		},
	}

	ctx := context.Background()
	res1, err := rt.Query(ctx, 1, 7, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote"})
	if err != nil {
		t.Fatalf("first query failed: %v", err)
	}
	if calls != 1 || !strings.Contains(lastURL, "c=f") || !strings.Contains(lastURL, "encode=json") {
		t.Fatalf("unexpected call count=%d url=%q", calls, lastURL)
	}
	if m, _ := res1.Value.(map[string]any); m["hitokoto"] != "quote-1" {
		t.Fatalf("unexpected value: %#v", res1.Value)
	}

	// Second query hits cache.
	if _, err := rt.Query(ctx, 1, 7, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote"}); err != nil {
		t.Fatalf("cached query failed: %v", err)
	}
	if calls != 1 {
		t.Fatalf("expected cache hit (calls=1), got %d", calls)
	}

	// Manual refresh bypasses cache.
	res3, err := rt.Query(ctx, 1, 7, "user.7.hitokoto", QueryRequest{
		View:        "widget",
		Source:      "quote",
		BypassCache: true,
		State:       map[string]any{"category": "i"},
	})
	if err != nil {
		t.Fatalf("bypass query failed: %v", err)
	}
	if calls != 2 || !strings.Contains(lastURL, "c=i") {
		t.Fatalf("expected bypass with c=i, calls=%d url=%q", calls, lastURL)
	}
	if m, _ := res3.Value.(map[string]any); m["hitokoto"] != "quote-2" {
		t.Fatalf("unexpected refreshed value: %#v", res3.Value)
	}
}

func TestQueryHTTP_PersonalIsolationAndPolicy(t *testing.T) {
	rec := makeHitokotoRecord("user.7.hitokoto", plugin.PersonalPublisher, 7)
	rt := &Runtime{
		Plugins:   fakePluginSource{"user.7.hitokoto": rec},
		Access:    fakeAccess{enabled: true},
		SSRFGuard: publicGuard(),
		HTTPPolicy: fakeHTTPPolicy(func(_, _ string) error {
			return errors.New("blocked")
		}),
	}

	// Another mailbox cannot access mailbox 7's personal app.
	_, err := rt.Query(context.Background(), 1, 8, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote"})
	if e := AsError(err); e.Code != CodeAppDisabled || e.Status != http.StatusForbidden {
		t.Fatalf("expected cross-mailbox APP_DISABLED, got %+v", e)
	}

	// Owner is blocked when personal HTTP policy denies host.
	_, err = rt.Query(context.Background(), 1, 7, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote"})
	if e := AsError(err); e.Code != CodeHTTPHostNotAllowed || e.Status != http.StatusForbidden {
		t.Fatalf("expected HTTP_HOST_NOT_ALLOWED, got %+v", e)
	}
}

func TestQueryHTTP_ResponseTooLargeAndCircuitBreaker(t *testing.T) {
	rec := makeHitokotoRecord("user.7.hitokoto", plugin.PersonalPublisher, 7)
	now := time.Date(2026, 12, 15, 12, 0, 0, 0, time.UTC)
	rt := &Runtime{
		Plugins:   fakePluginSource{"user.7.hitokoto": rec},
		Access:    fakeAccess{enabled: true},
		SSRFGuard: publicGuard(),
		Now:       func() time.Time { return now },
		HTTPClient: &http.Client{
			Transport: roundTripFunc(func(*http.Request) (*http.Response, error) {
				return &http.Response{
					StatusCode: http.StatusOK,
					Body:       io.NopCloser(bytes.NewReader(bytes.Repeat([]byte("a"), httpSourceMaxBodyBytes+10))),
				}, nil
			}),
		},
	}

	for i := 0; i < httpBreakerThreshold; i++ {
		_, err := rt.Query(context.Background(), 1, 7, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote", BypassCache: true})
		if e := AsError(err); e.Code != CodeHTTPResponseTooLarge {
			t.Fatalf("iter %d: want HTTP_RESPONSE_TOO_LARGE, got %+v", i, e)
		}
	}

	// Next call trips the circuit breaker.
	_, err := rt.Query(context.Background(), 1, 7, "user.7.hitokoto", QueryRequest{View: "widget", Source: "quote", BypassCache: true})
	if e := AsError(err); e.Code != CodeHTTPCircuitOpen {
		t.Fatalf("want HTTP_CIRCUIT_OPEN, got %+v", e)
	}
}
