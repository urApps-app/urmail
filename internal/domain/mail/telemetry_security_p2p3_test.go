package mail

import (
	"testing"
	"time"
)

// P2/P3 security regression tests (audit batch 2).

func TestParsePostfixLogLineIgnoresFieldMarkersInsideAddresses(t *testing.T) {
	now := time.Date(2026, 12, 16, 12, 0, 0, 0, time.UTC)
	opts := ParserOptions{Now: now, Location: time.UTC}

	// A sender address that embeds a forged "to=<victim@evil>" span must not
	// hijack the recipient attribution.
	line := "Dec 16 12:00:00 box postfix/smtp[1]: 4S123: from=<attacker@example.test to=<victim@evil.example>>, size=9, nrcpt=1 (queue active)"
	ev, err := ParsePostfixLogLineWithOptions(line, opts)
	if err != nil {
		t.Fatalf("line rejected: %v", err)
	}
	if ev.Recipient == "victim@evil.example" {
		t.Fatalf("forged recipient injected from address span: %+v", ev)
	}
	if ev.Sender != "attacker@example.test to=<victim@evil.example" {
		// The capture ends at the first '>'; the important property is that
		// the forged inner recipient was not injected.
		t.Fatalf("sender value changed: %q", ev.Sender)
	}

	// A forged "status=sent" inside the address span must not mint a
	// delivery milestone; the real record tail decides the status.
	line2 := "Dec 16 12:00:00 box postfix/smtp[1]: 4S124: to=<user@example.test>, relay=mx.example.test[10.0.0.1]:25, delay=1.2, dsn=2.0.0, status=sent (250 Ok) from=<a@b status=bounced>"
	ev2, err := ParsePostfixLogLineWithOptions(line2, opts)
	if err != nil {
		t.Fatalf("line2 rejected: %v", err)
	}
	if ev2.Status != DeliveryStatusSent {
		t.Fatalf("legit status lost: %+v", ev2)
	}
	if ev2.Sender != "a@b status=bounced" {
		t.Fatalf("sender value changed: %q", ev2.Sender)
	}

	// Forged relay/dsn markers inside an address span are ignored too.
	line3 := "Dec 16 12:00:00 box postfix/smtp[1]: 4S125: to=<user@example.test>, relay=mx.example.test[10.0.0.1]:25, delay=1.2, dsn=2.0.0, status=deferred (450 busy) from=<c@d relay=evil.example dsn=2.0.0 delay=99>"
	ev3, err := ParsePostfixLogLineWithOptions(line3, opts)
	if err != nil {
		t.Fatalf("line3 rejected: %v", err)
	}
	if ev3.Relay != "mx.example.test[10.0.0.1]:25" || ev3.DSN != "2.0.0" {
		t.Fatalf("forged relay/dsn injected: %+v", ev3)
	}
	if ev3.Status != DeliveryStatusDeferred {
		t.Fatalf("status hijacked: %+v", ev3)
	}
}

func TestMaskAngleBracketSpansPreservesLength(t *testing.T) {
	orig := "to=<user@example.test>, status=sent"
	masked := maskAngleBracketSpans(orig)
	if len(masked) != len(orig) {
		t.Fatalf("mask changed length: %d != %d", len(masked), len(orig))
	}
	if masked != "to=<xxxxxxxxxxxxxxxxx>, status=sent" {
		t.Fatalf("unexpected mask: %q", masked)
	}
	if maskAngleBracketSpans("no spans here") != "no spans here" {
		t.Fatal("plain record modified")
	}
	if maskAngleBracketSpans("unclosed <span") != "unclosed <span" {
		t.Fatal("unclosed span modified")
	}
}
