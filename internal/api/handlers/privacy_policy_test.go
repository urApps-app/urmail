package handlers

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/store"
)

type fakePrivacyPolicyStore struct {
	values map[string]store.PlatformGetSettingRow
}

func (f *fakePrivacyPolicyStore) PlatformGetSetting(_ context.Context, key string) (store.PlatformGetSettingRow, error) {
	if f.values == nil {
		return store.PlatformGetSettingRow{}, pgx.ErrNoRows
	}
	row, ok := f.values[key]
	if !ok {
		return store.PlatformGetSettingRow{}, pgx.ErrNoRows
	}
	return row, nil
}

func (f *fakePrivacyPolicyStore) PlatformUpsertSetting(_ context.Context, arg store.PlatformUpsertSettingParams) error {
	if f.values == nil {
		f.values = make(map[string]store.PlatformGetSettingRow)
	}
	f.values[arg.Key] = store.PlatformGetSettingRow{
		Value:     append([]byte(nil), arg.Value...),
		UpdatedAt: time.Now().UTC().Unix(),
	}
	return nil
}

func TestPrivacyPolicyPublicPageDefaultZHAndEN(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := &PrivacyPolicyHandler{
		Store:         &fakePrivacyPolicyStore{},
		AppName:       "urMail",
		PrimaryDomain: "urmail.cn",
		MyHostname:    "box.urmail.cn",
	}
	r := gin.New()
	r.GET("/privacy", h.PublicPage)

	t.Run("default Chinese via Accept-Language", func(t *testing.T) {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "https://box.urmail.cn/privacy", nil)
		req.Header.Set("Accept-Language", "zh-CN,zh;q=0.9")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", w.Code)
		}
		if ct := w.Header().Get("Content-Type"); !strings.Contains(ct, "text/html") {
			t.Fatalf("expected text/html content type, got %q", ct)
		}
		if csp := w.Header().Get("Content-Security-Policy"); !strings.Contains(csp, "default-src 'none'") {
			t.Fatalf("missing strict CSP header: %q", csp)
		}
		body := w.Body.String()
		for _, want := range []string{
			"隐私政策",
			"Google API Services User Data Policy",
			"Limited Use",
			"postmaster@urmail.cn",
			"box.urmail.cn",
		} {
			if !strings.Contains(body, want) {
				t.Fatalf("expected body to contain %q", want)
			}
		}
	})

	t.Run("English via lang query override", func(t *testing.T) {
		req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "https://box.urmail.cn/privacy?lang=en", nil)
		req.Header.Set("Accept-Language", "zh-CN")
		w := httptest.NewRecorder()
		r.ServeHTTP(w, req)

		if w.Code != http.StatusOK {
			t.Fatalf("expected 200, got %d", w.Code)
		}
		body := w.Body.String()
		for _, want := range []string{
			"Privacy Policy",
			"Self-Hosted Architecture",
			"Google API Services User Data Policy",
			"postmaster@urmail.cn",
		} {
			if !strings.Contains(body, want) {
				t.Fatalf("expected English body to contain %q", want)
			}
		}
	})
}

func TestPrivacyPolicyConsoleGetPutAndSanitization(t *testing.T) {
	gin.SetMode(gin.TestMode)
	st := &fakePrivacyPolicyStore{}
	h := &PrivacyPolicyHandler{
		Store:         st,
		AppName:       "urMail",
		PrimaryDomain: "urmail.cn",
		MyHostname:    "box.urmail.cn",
	}
	r := gin.New()
	r.GET("/privacy", h.PublicPage)
	r.GET("/api/v1/system/privacy-policy", h.Get)
	r.PUT("/api/v1/system/privacy-policy", h.Put)

	// Invalid email rejected.
	badReq := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/api/v1/system/privacy-policy", strings.NewReader(`{"contact_email":"not-an-email"}`))
	badW := httptest.NewRecorder()
	r.ServeHTTP(badW, badReq)
	if badW.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid email, got %d: %s", badW.Code, badW.Body.String())
	}

	// Valid custom markdown with attempted XSS & javascript: link.
	payload := map[string]string{
		"contact_email":   "privacy@urmail.cn",
		"custom_markdown": "## Custom Policy\n\n<script>alert(1)</script>\n\n- **Encrypted** `tokens`\n- [Safe](https://urmail.cn) and [Evil](javascript:alert(1))\n",
	}
	raw, _ := json.Marshal(payload)
	putReq := httptest.NewRequestWithContext(t.Context(), http.MethodPut, "/api/v1/system/privacy-policy", bytes.NewReader(raw))
	putW := httptest.NewRecorder()
	r.ServeHTTP(putW, putReq)
	if putW.Code != http.StatusOK {
		t.Fatalf("expected 200 on PUT, got %d: %s", putW.Code, putW.Body.String())
	}

	// Verify GET returns stored fields.
	getReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "/api/v1/system/privacy-policy", nil)
	getW := httptest.NewRecorder()
	r.ServeHTTP(getW, getReq)
	if getW.Code != http.StatusOK {
		t.Fatalf("expected 200 on GET, got %d", getW.Code)
	}
	var got map[string]any
	if err := json.Unmarshal(getW.Body.Bytes(), &got); err != nil {
		t.Fatalf("unmarshal GET response: %v", err)
	}
	if got["effective_contact_email"] != "privacy@urmail.cn" {
		t.Fatalf("expected effective_contact_email=privacy@urmail.cn, got %v", got["effective_contact_email"])
	}

	// Verify public page renders sanitized Markdown without XSS or javascript: URLs.
	pubReq := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "https://box.urmail.cn/privacy?lang=en", nil)
	pubW := httptest.NewRecorder()
	r.ServeHTTP(pubW, pubReq)
	if pubW.Code != http.StatusOK {
		t.Fatalf("expected 200 on /privacy, got %d", pubW.Code)
	}
	body := pubW.Body.String()
	if strings.Contains(body, "<script>") || strings.Contains(body, "javascript:") {
		t.Fatalf("XSS payload was not sanitized in rendered HTML: %s", body)
	}
	for _, want := range []string{
		"<h2>Custom Policy</h2>",
		"<strong>Encrypted</strong>",
		"<code>tokens</code>",
		`<a href="https://urmail.cn" rel="noopener noreferrer">Safe</a>`,
		"privacy@urmail.cn",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("expected rendered custom privacy page to contain %q", want)
		}
	}
}
