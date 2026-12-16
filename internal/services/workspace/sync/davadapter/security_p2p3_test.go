package davadapter

import (
	"bytes"
	"strings"
	"testing"
)

// P2/P3 security regression tests (audit batch 2).

func TestParseXMLDocBoundedCharData(t *testing.T) {
	// Many tiny CharData runs separated by comments used to re-copy the
	// growing node text on every token (quadratic); accumulation is linear
	// now and a per-node byte budget bounds comment/CDATA amplification.
	var b bytes.Buffer
	b.WriteString("<multistatus xmlns=\"DAV:\"><response><prop><displayname>")
	for i := 0; i < 20000; i++ {
		b.WriteString("ab<!--c-->")
	}
	b.WriteString("</displayname></prop></response></multistatus>")
	root, err := parseXMLDoc([]byte(b.String()))
	if err != nil {
		t.Fatalf("comment-separated text rejected: %v", err)
	}
	dn := root.child("DAV:", "response").child("DAV:", "prop").child("DAV:", "displayname")
	if got := dn.text(); !strings.HasPrefix(got, "abab") || len(got) != 40000 {
		t.Fatalf("char data lost: %d bytes", len(got))
	}
	var big bytes.Buffer
	big.WriteString("<a><b>")
	for i := 0; i < (1<<20)/5+200; i++ {
		big.WriteString("xxxxx<!--y-->")
	}
	big.WriteString("</b></a>")
	if _, err := parseXMLDoc([]byte(big.String())); err == nil {
		t.Fatal("node text budget not enforced")
	}
}
