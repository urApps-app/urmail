package mailbox

import (
	"strings"
	"testing"
	"time"
)

// P2/P3 security regression tests (audit batch 2).

func TestNormalizeThreadSubjectDeepPrefixChainLinear(t *testing.T) {
	// "Re: " x 50k used to lowercase the whole remaining subject on every
	// iteration (quadratic); the linear strip must finish promptly and keep
	// the exact normalized result.
	subject := strings.Repeat("Re: ", 50000) + "  actual topic "
	done := make(chan string, 1)
	go func() { done <- NormalizeThreadSubject(subject) }()
	select {
	case got := <-done:
		if got != "actual topic" {
			t.Fatalf("normalized to %q", got)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("NormalizeThreadSubject did not finish on 50k prefix chain")
	}
}

func TestNormalizeThreadSubjectMarkers(t *testing.T) {
	cases := map[string]string{
		"RE: hello":        "hello",
		"Fwd: RE: fw: x":   "x",
		"回复:你好":            "你好",
		"转发： RE: 混合":       "混合",
		"no marker":        "no marker",
		"reforwarded: re:": "reforwarded: re:",
	}
	for in, want := range cases {
		if got := NormalizeThreadSubject(in); got != want {
			t.Errorf("NormalizeThreadSubject(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestInlineCSSRejectsOversizedDocuments(t *testing.T) {
	doc := "<style>a{color:red}</style>" + strings.Repeat("x", MaxHTMLBytes+1)
	if InlineCSS(doc, "", "") != doc {
		t.Fatal("oversized document was processed instead of returned unchanged")
	}
}

func TestInlineCSSStripsExternalStylesheetReferences(t *testing.T) {
	doc := "<html><head><link rel=\"stylesheet\" href=\"http://attacker.example/x.css\"><style>body{color:red}</style></head><body style=\"font:12px sans\">hi</body></html>"
	out := InlineCSS(doc, "", "")
	if strings.Contains(out, "attacker.example") {
		t.Fatalf("external stylesheet reference survived inlining: %q", out)
	}
	if !strings.Contains(out, "color") {
		t.Fatalf("inline styles lost: %q", out)
	}
}
