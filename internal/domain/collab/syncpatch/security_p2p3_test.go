package syncpatch

import (
	"bytes"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/domain/collab"
)

// P2/P3 security regression tests (audit batch 2).

func TestParseDocRejectsEscapeAmbiguousOrganizer(t *testing.T) {
	// The quote/colon scan must honor backslash escapes exactly like the
	// consumer parser (collab.cutICalProperty); when the two disagree the
	// line could classify as self-organized in the scanner and foreign in
	// collab, unlocking a foreign event for editing.
	raw := []byte("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nSUMMARY:s\r\nORGANIZER;X=\\\";x\\\":mailto:attacker.example\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	if _, err := parseDoc(raw); err == nil {
		t.Fatal("escape-ambiguous ORGANIZER line accepted")
	}
	// collab must reject it too, so no parser differential remains.
	if _, err := collab.ParseCalendar(string(raw)); err == nil {
		t.Fatal("differential: collab accepts what syncpatch rejects")
	}
}

func TestSplitContentLineMatchesCollabOnQuotedParams(t *testing.T) {
	// Legitimate quoted parameter values keep working.
	raw := []byte("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nSUMMARY:s\r\nORGANIZER;CN=\"Alice; Smith\":mailto:alice.example\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n")
	d, err := parseDoc(raw)
	if err != nil {
		t.Fatalf("quoted param line rejected: %v", err)
	}
	org := d.propsNamed(d.events()[0], "ORGANIZER")
	if len(org) != 1 || d.lines[org[0]].value != "mailto:alice.example" {
		t.Fatalf("organizer value mis-split: %+v", d.lines[org[0]])
	}
}

func TestParseDocBoundsPhysicalFoldedLines(t *testing.T) {
	var b bytes.Buffer
	b.WriteString("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nSUMMARY:s\r\nDESCRIPTION:x\r\n")
	for i := 0; i < 201000; i++ {
		b.WriteString("\tab\r\n")
	}
	b.WriteString("END:VEVENT\r\nEND:VCALENDAR\r\n")
	raw := b.Bytes()
	if len(raw) > maxDocBytes {
		t.Skipf("fixture exceeds maxDocBytes: %d", len(raw))
	}
	done := make(chan error, 1)
	go func() {
		_, err := parseDoc(raw)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("pathological fold count accepted")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("parseDoc did not finish on 201k folded lines")
	}
}

func TestParseDocFoldedLongLineLinear(t *testing.T) {
	var b bytes.Buffer
	b.WriteString("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nSUMMARY:s\r\nDESCRIPTION:x\r\n")
	for i := 0; i < 50000; i++ {
		b.WriteString("\tabc\r\n")
	}
	b.WriteString("END:VEVENT\r\nEND:VCALENDAR\r\n")
	done := make(chan error, 1)
	go func() {
		_, err := parseDoc(b.Bytes())
		done <- err
	}()
	select {
	case err := <-done:
		if err != nil {
			t.Fatalf("folded line rejected: %v", err)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("parseDoc did not finish on 50k folded lines")
	}
}

func TestParseVCardBoundsPhysicalFoldedLines(t *testing.T) {
	var b bytes.Buffer
	b.WriteString("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:x\r\nNOTE:y\r\n")
	for i := 0; i < 201000; i++ {
		b.WriteString("\tab\r\n")
	}
	b.WriteString("END:VCARD\r\n")
	raw := b.Bytes()
	if len(raw) > maxVCardBytes {
		t.Skipf("fixture exceeds maxVCardBytes: %d", len(raw))
	}
	done := make(chan error, 1)
	go func() {
		_, err := parseVCard(raw)
		done <- err
	}()
	select {
	case err := <-done:
		if err == nil {
			t.Fatal("pathological fold count accepted")
		}
	case <-time.After(10 * time.Second):
		t.Fatal("parseVCard did not finish on 201k folded lines")
	}
}

func TestParseVCardFoldedLineRoundTrip(t *testing.T) {
	var b bytes.Buffer
	b.WriteString("BEGIN:VCARD\r\nVERSION:3.0\r\nFN:x\r\nNOTE:y\r\n")
	for i := 0; i < 20000; i++ {
		b.WriteString("\tabc\r\n")
	}
	b.WriteString("END:VCARD\r\n")
	c, err := parseVCard(b.Bytes())
	if err != nil {
		t.Fatalf("folded vcard rejected: %v", err)
	}
	note := ""
	for _, p := range c.props {
		if p.name == "NOTE" {
			note = p.value
		}
	}
	if !strings.HasPrefix(note, "y") {
		t.Fatalf("folded note lost: %q", note)
	}
}
