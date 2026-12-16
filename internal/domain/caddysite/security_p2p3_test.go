package caddysite

import (
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestValidateFQDNRejectsWhitespaceAndUnsafeRawValues(t *testing.T) {
	for _, in := range []string{
		"\nexample.com\n",
		" example.com",
		"example.com ",
		"a b.example.com",
		"example.com\t",
		"example.com{}",
	} {
		if err := ValidateFQDN(in); err == nil {
			t.Errorf("ValidateFQDN(%q) accepted", in)
		}
	}
	// Case and one trailing dot stay acceptable.
	for _, in := range []string{"Example.com", "example.com", "EXAMPLE.COM.", "buecher.example"} {
		if err := ValidateFQDN(in); err != nil {
			t.Errorf("ValidateFQDN(%q) rejected: %v", in, err)
		}
	}
}

func TestValidateUpstreamURLNormalizesLoopbackHosts(t *testing.T) {
	for _, in := range []string{
		"http://localhost.:9090",
		"http://localhost..:9090",
		"http://LOCALHOST:5432",
		"http://0.0.0.0.:9100",
		"http://sub.localhost:8080",
		"http://[::1]:25",
	} {
		if err := ValidateUpstreamURL(in); err == nil {
			t.Errorf("ValidateUpstreamURL(%q) accepted loopback bypass", in)
		}
	}
	// Non-loopback hosts on internal ports keep working (public upstreams).
	if err := ValidateUpstreamURL("https://upstream.example.com:9090"); err != nil {
		t.Fatalf("public upstream rejected: %v", err)
	}
}

func TestValidateCustomDirectivesCoversForwardAuthTLSAndBackticks(t *testing.T) {
	tick := "`"
	for _, line := range []string{
		"reverse_proxy " + tick + "unix//run/urmail-caddy/admin.sock" + tick,
		"reverse_proxy " + tick + "127.0.0.1:9090" + tick,
		"forward_auth 127.0.0.1:9090 {\n\turi /auth\n}",
		"forward_auth 127.0.0.1:5432",
		"tls /etc/ssl/private/stolen.key",
		"reverse_proxy 127.0.0.1:9090",
	} {
		if err := ValidateCustomDirectives(line, "site"); err == nil {
			t.Errorf("directive line accepted: %q", line)
		}
	}
	// Legit lines keep working.
	for _, line := range []string{
		"reverse_proxy https://upstream.example.com",
		"reverse_proxy " + tick + "https://upstream.example.com" + tick,
		"file_server",
		"header X-Foo bar",
	} {
		if err := ValidateCustomDirectives(line, "site"); err != nil {
			t.Errorf("legit directive %q rejected: %v", line, err)
		}
	}
}

func TestValidateBasicAuthCapsUserCount(t *testing.T) {
	users := make([]BasicAuthUser, maxBasicAuthUsers+1)
	for i := range users {
		users[i] = BasicAuthUser{Username: itoa(i), Password: "pw"}
	}
	ba := &BasicAuthConfig{Enabled: true, Realm: "r", Users: users}
	if err := validateBasicAuth(ba); err == nil {
		t.Fatal("oversized basic-auth user list accepted")
	}
}

func itoa(i int) string {
	if i == 0 {
		return "0"
	}
	digits := ""
	for i > 0 {
		digits = string(rune('0'+i%10)) + digits
		i /= 10
	}
	return digits
}
