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
		"http://:3000",
		"https://:443",
		"unix+h2c//run/urmail-caddy/admin.sock",
		"unixgram//run/urmail-caddy/admin.sock",
		"unixpacket//run/urmail-caddy/admin.sock",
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
		"reverse_proxy 127.0.0.1:9093",
		"reverse_proxy 127.0.0.1:12301",
		"reverse_proxy 127.0.0.1:12303",
		"reverse_proxy 127.0.0.1:11339",
		"reverse_proxy 127.0.0.1:9091",
		"reverse_proxy {\n\tto unix//run/urmail-caddy/admin.sock\n}",
		"reverse_proxy {\n\tto 127.0.0.1:3000\n\theader_up X-WEBAUTH-USER admin\n}",
		"reverse_proxy {\n\tto 127.0.0.1:9093\n}",
		"reverse_proxy {\n\tdynamic a 127.0.0.1 3000\n}",
		"handle /x {\n\treverse_proxy {\n\t\tto 127.0.0.1:8080\n\t}\n}",
		"php_fastcgi {\n\tto unix//run/urmail-caddy/admin.sock\n}",
		"php_fastcgi 127.0.0.1:9093",
		"reverse_proxy { to 127.0.0.1:8080 }",
		"reverse_proxy \\\n\t127.0.0.1:8080",
		"header X-Foo " + tick + "line1\nreverse_proxy 127.0.0.1:8080" + tick,
		// Mid-token `#` must not truncate tokens as comments.
		"reverse_proxy a# unix//run/urmail-caddy/admin.sock",
		"reverse_proxy /# 127.0.0.1:3000",
		"reverse_proxy \"\"# 127.0.0.1:8080",
		"root @m# /etc",
		// Heredoc syntax and bare `{` block-escape smuggling.
		"{\n\trespond \"hi\" 200\n}",
		"respond /a <<EOF 200\nhello\nEOF",
		"respond /a <<E1 200\n{\nE1\n}\n:9999 {\n\trespond \"hijacked\" 200\n}\ndummy.invalid {\n\trespond /b <<E2 200\n}\nE2",
		// Empty host (:port) and explicit Caddy network prefixes.
		"reverse_proxy :3000",
		"reverse_proxy http://:3000",
		"reverse_proxy /api/* :3000",
		"reverse_proxy {\n\tto :8080\n}",
		"reverse_proxy tcp/127.0.0.1:3000",
		"reverse_proxy tcp4/127.0.0.1:9093",
		"reverse_proxy tcp6/[::1]:3000",
		"reverse_proxy tcp+h2c/127.0.0.1:8080",
		"reverse_proxy tcp/:3000",
		"reverse_proxy {\n\tto tcp/127.0.0.1:3000\n}",
		"reverse_proxy unix+h2c//run/urmail-caddy/admin.sock",
		"reverse_proxy unixgram//run/urmail-caddy/admin.sock",
		"reverse_proxy unixpacket//run/urmail-caddy/admin.sock",
		"reverse_proxy fd/3",
		"reverse_proxy udp/127.0.0.1:53",
		"reverse_proxy ip/127.0.0.1",
		"reverse_proxy srv://_http._tcp.internal.local",
		"reverse_proxy h2c://127.0.0.1:8080",
		"reverse_proxy h2c://:8080",
	} {
		if err := ValidateCustomDirectives(line, "site"); err == nil {
			t.Errorf("directive line accepted: %q", line)
		}
	}
	// Legit lines keep working.
	for _, line := range []string{
		"reverse_proxy https://upstream.example.com",
		"reverse_proxy /api/* https://upstream.example.com",
		"reverse_proxy * https://upstream.example.com",
		"reverse_proxy @api https://upstream.example.com",
		"reverse_proxy tcp/upstream.example.com:8080",
		"reverse_proxy h2c://upstream.example.com:8080",
		"reverse_proxy " + tick + "https://upstream.example.com" + tick,
		"reverse_proxy /api/* {\n\tto https://upstream.example.com\n\theader_up X-Foo bar\n}",
		"reverse_proxy {\n\tto https://upstream.example.com\n\theader_up X-Foo bar\n}",
		"redir /old https://{host}{uri} 301",
		"file_server",
		"# leading comment\nheader X-Foo bar # trailing comment",
		"header X-Foo bar",
	} {
		if err := ValidateCustomDirectives(line, "site"); err != nil {
			t.Errorf("legit directive %q rejected: %v", line, err)
		}
	}
}

func TestBlockedLoopbackPortsCoverAlertmanagerMiltersAndPOP3(t *testing.T) {
	for _, port := range []string{"110", "995", "9091", "9093", "11339", "12301", "12303"} {
		if err := ValidateUpstreamURL("http://127.0.0.1:" + port); err == nil {
			t.Errorf("ValidateUpstreamURL accepted blocked internal loopback port %s", port)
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
