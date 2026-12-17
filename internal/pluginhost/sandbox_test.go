package pluginhost

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestServeSandboxFrameAllowsSignedImageProxy(t *testing.T) {
	srv := &Server{}
	match := RouteMatch{
		PluginID: "telegram-bot",
		Route: RouteSpec{
			Path:       "/app",
			Kind:       "sandbox",
			BridgePath: "/app/api",
		},
		Runtime: &PluginRuntime{
			staticFiles: map[string]StaticFile{
				"index.html": {
					ContentType: "text/html; charset=utf-8",
					Content:     []byte("<!doctype html><html><body>ok</body></html>"),
				},
			},
		},
	}

	req := httptest.NewRequestWithContext(t.Context(), http.MethodGet, "https://box.urmail.cn/_plugin/telegram-bot/app/_frame", nil)
	req.Host = "box.urmail.cn"
	req.Header.Set("X-Forwarded-Proto", "https")
	rec := httptest.NewRecorder()

	srv.serveSandbox(rec, req, match, "/app/_frame")
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	csp := rec.Header().Get("Content-Security-Policy")
	wantImgSrc := "img-src https://box.urmail.cn:443/_plugin/telegram-bot/app/ https://box.urmail.cn:443/api/v1/mailbox/images/proxy data: blob:;"
	if !strings.Contains(csp, wantImgSrc) {
		t.Fatalf("CSP = %q, want substring %q", csp, wantImgSrc)
	}
}
