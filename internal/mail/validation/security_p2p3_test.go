package validation

import (
	"strings"
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestNormalizeDomainRejectsTrailingAndMappedSeparators(t *testing.T) {
	for _, in := range []string{
		"victim.example..",
		"victim.example\u3002",
		"victim.example\uFF0E",
		"..victim.example",
		"victim..example",
	} {
		got, err := NormalizeDomain(in)
		if err == nil {
			t.Errorf("NormalizeDomain(%q) accepted, got %q", in, got)
			continue
		}
		if got != "" {
			t.Errorf("NormalizeDomain(%q) returned value %q alongside error", in, got)
		}
	}
	// Legit spellings still normalize identically.
	for _, in := range []string{"Example.COM", "example.com", "bücher.example"} {
		got, err := NormalizeDomain(in)
		if err != nil {
			t.Errorf("NormalizeDomain(%q) rejected: %v", in, err)
		}
		if strings.HasPrefix(got, ".") || strings.HasSuffix(got, ".") || strings.Contains(got, "..") {
			t.Errorf("NormalizeDomain(%q) = %q has an empty label", in, got)
		}
	}
	if got, _ := NormalizeDomain("Example.COM"); got != "example.com" {
		t.Fatalf("plain normalization changed: %q", got)
	}
}
