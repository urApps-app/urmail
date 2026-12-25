package agentd

import (
	"bytes"
	"encoding/json"
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestAuthorizationIdentifierRequested(t *testing.T) {
	domains := []string{"Example.COM.", "*.example.org"}
	for _, ok := range []string{"example.com", "EXAMPLE.com.", "example.org"} {
		if !authorizationIdentifierRequested(ok, domains) {
			t.Errorf("identifier %q should be covered", ok)
		}
	}
	for _, bad := range []string{"other.example.net", "attacker.example.com", "example.com.evil.test", ""} {
		if authorizationIdentifierRequested(bad, domains) {
			t.Errorf("identifier %q must not be covered", bad)
		}
	}
}

func TestNormalizedDNSZoneDomain(t *testing.T) {
	cases := map[string]string{
		"Example.COM.": "example.com",
		"example.com":  "example.com",
		"EXAMPLE.com":  "example.com",
	}
	for in, want := range cases {
		if got := normalizedDNSZoneDomain(in); got != want {
			t.Errorf("normalizedDNSZoneDomain(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestLimitedBufferWriterStopsAtBudget(t *testing.T) {
	lb := &limitedBufferWriter{buf: bytes.NewBuffer(nil), rem: 8}
	if n, err := lb.Write([]byte("12345678")); err != nil || n != 8 {
		t.Fatalf("first write: n=%d err=%v", n, err)
	}
	if _, err := lb.Write([]byte("x")); err == nil {
		t.Fatal("write past budget must fail")
	}
}

func TestSiteFSCopyCapsSourceList(t *testing.T) {
	m, err := NewTestApplyManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	sources := make([]string, maxSiteFSSources+1)
	for i := range sources {
		sources[i] = "a.txt"
	}
	payload, _ := json.Marshal(map[string]any{"site_key": "fs-site", "sources": sources, "dest_dir": "out"})
	if _, _, err := m.SiteFSCopy(payload); err == nil {
		t.Fatal("oversized source list accepted")
	}
}

func TestSiteFSCompressCapsPathList(t *testing.T) {
	m, err := NewTestApplyManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	paths := make([]string, maxSiteFSSources+1)
	for i := range paths {
		paths[i] = "."
	}
	payload, _ := json.Marshal(map[string]any{"site_key": "fs-site", "paths": paths})
	if _, _, err := m.SiteFSCompress(payload); err == nil {
		t.Fatal("oversized path list accepted")
	}
}

func TestSiteFSMoveAndDeleteCapSourceLists(t *testing.T) {
	m, err := NewTestApplyManager(t.TempDir(), nil)
	if err != nil {
		t.Fatal(err)
	}
	items := make([]string, maxSiteFSSources+1)
	for i := range items {
		items[i] = "a.txt"
	}
	movePayload, _ := json.Marshal(map[string]any{"site_key": "fs-site", "sources": items, "dest_dir": "out"})
	if _, _, err := m.SiteFSMove(movePayload); err == nil {
		t.Fatal("oversized move source list accepted")
	}
	delPayload, _ := json.Marshal(map[string]any{"site_key": "fs-site", "paths": items})
	if _, _, err := m.SiteFSDelete(delPayload); err == nil {
		t.Fatal("oversized delete path list accepted")
	}
}
