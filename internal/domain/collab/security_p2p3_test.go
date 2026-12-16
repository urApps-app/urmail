package collab

import (
	"errors"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

// P2/P3 security regression tests (audit batch 2).

func TestGuardCSVCellNeutralizesLocaleDelimiterFormula(t *testing.T) {
	cases := map[string]string{
		"safe;=HYPERLINK(1)": "safe;'=HYPERLINK(1)",
		"safe; =cmd":         "safe; '=cmd",
		"\v=cmd|calc":        "'\v=cmd|calc",
		"=1+1":               "'=1+1",
		"@import":            "'@import",
		"ok value":           "ok value",
		"":                   "",
	}
	for in, want := range cases {
		if got := guardCSVCell(in); got != want {
			t.Errorf("guardCSVCell(%q) = %q, want %q", in, got, want)
		}
	}
}

func TestFormatContactsCSVRejectsSemicolonFormulaSplit(t *testing.T) {
	c, err := NormalizeContact(Contact{DisplayName: "safe;=HYPERLINK(\"http://x\")", Emails: []Email{{Address: "a@example.test"}}})
	if err != nil {
		t.Fatal(err)
	}
	out, err := FormatContactsCSV([]Contact{c})
	if err != nil {
		t.Fatal(err)
	}
	for _, line := range strings.Split(strings.TrimRight(out, "\n"), "\n") {
		for _, cell := range strings.Split(line, ",") {
			for _, seg := range strings.Split(cell, ";") {
				seg = strings.TrimLeft(seg, " \t\r\n\v\f")
				if seg != "" && (seg[0] == '=' || seg[0] == '+' || seg[0] == '@') {
					t.Fatalf("unguarded formula segment in %q", line)
				}
			}
		}
	}
}

func TestEscapeVCardNeutralizesCarriageReturn(t *testing.T) {
	if got := escapeVCard("a\r\nB: injected"); strings.ContainsAny(got, "\r") {
		t.Fatalf("bare CR survived escaping: %q", got)
	}
	if got := escapeVCard("a\r\nB: injected"); strings.Contains(got, "\\n") == false {
		t.Fatalf("CR not escaped as \\n: %q", got)
	}
}

func TestVCardRejectsUnsafeControlCharacters(t *testing.T) {
	_, err := VCard(Contact{DisplayName: "A", Note: "x\x00y", Emails: []Email{{Address: "a@example.test"}}})
	if !errors.Is(err, ErrInvalidContact) {
		t.Fatalf("NUL in note accepted: %v", err)
	}
	// CR and LF are escaped on render and must round-trip without injecting.
	card, err := VCard(Contact{DisplayName: "A", Note: "x\r\nNOTE-INJECTED:1", Emails: []Email{{Address: "a@example.test"}}})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(card, "NOTE:") != 1 {
		t.Fatalf("property injection via CR survived: %q", card)
	}
	parsed, err := ParseVCard(card)
	// CR folds as an escaped newline, so the roundtrip carries a plain LF
	// instead of a bare carriage return.
	if err != nil || parsed.Note != "x\nNOTE-INJECTED:1" {
		t.Fatalf("roundtrip lost: %+v %v", parsed, err)
	}
}

func TestNormalizeEventRejectsUnsafeDescriptionControls(t *testing.T) {
	base := Event{Summary: "s", StartsAt: time.Now(), EndsAt: time.Now().Add(time.Hour)}
	if _, err := NormalizeEvent(base); err != nil {
		t.Fatal(err)
	}
	evil := base
	evil.Description = "a\x00b"
	if _, err := NormalizeEvent(evil); !errors.Is(err, ErrInvalidEvent) {
		t.Fatalf("NUL description accepted: %v", err)
	}
	ok := base
	ok.Description = "line1\r\nline2\ttab"
	if _, err := NormalizeEvent(ok); err != nil {
		t.Fatalf("CRLF description rejected: %v", err)
	}
}

func TestFoldICalTerminatesOnInvalidUTF8Run(t *testing.T) {
	// A long run of bare UTF-8 continuation bytes used to loop forever.
	value := strings.Repeat("\x80", 10000)
	done := make(chan string, 1)
	go func() { done <- foldICal(value) }()
	select {
	case out := <-done:
		if len(out) == 0 {
			t.Fatal("empty fold output")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("foldICal did not terminate on invalid UTF-8")
	}
}

func TestParseSchedulingMessageRejectsInvalidUTF8(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nMETHOD:REQUEST\r\nBEGIN:VEVENT\r\nUID:1\r\nDESCRIPTION:" + strings.Repeat("\xff", 8) + "\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	if utf8.ValidString(raw) {
		t.Fatal("fixture must be invalid UTF-8")
	}
	if _, err := ParseSchedulingMessage(raw); !errors.Is(err, ErrInvalidEvent) {
		t.Fatalf("invalid UTF-8 accepted: %v", err)
	}
}

func TestParseCalendarHandlesManyFoldedLinesLinearly(t *testing.T) {
	// One logical DESCRIPTION folded over 50k physical lines: quadratic
	// unfolding used to copy the growing line on every continuation.
	build := func(folds int) string {
		var b strings.Builder
		b.WriteString("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nSUMMARY:s\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nDESCRIPTION:x\r\n")
		for i := 0; i < folds; i++ {
			b.WriteString("\tabc\r\n")
		}
		b.WriteString("END:VEVENT\r\nEND:VCALENDAR\r\n")
		return b.String()
	}
	// 2000 folds stay within the description limit and must round-trip.
	folded, err := ParseCalendar(build(2000))
	if err != nil {
		t.Fatalf("folded description rejected: %v", err)
	}
	if folded[0].Description != "x"+strings.Repeat("abc", 2000) {
		t.Fatalf("folded content lost: %d bytes", len(folded[0].Description))
	}
	// 50k folds exceed the description limit; the parser must still finish
	// promptly (linear unfolding) instead of grinding on quadratic copies.
	done := make(chan error, 1)
	go func() {
		_, err := ParseCalendar(build(50000))
		done <- err
	}()
	select {
	case <-done: // any outcome (expected ErrInvalidEvent) proves termination
	case <-time.After(10 * time.Second):
		t.Fatal("ParseCalendar did not finish on 50k-folded line")
	}
}

func TestParseCalendarRejectsOverlongUnfoldedLine(t *testing.T) {
	var b strings.Builder
	b.WriteString("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\nUID:x@y\r\nSUMMARY:s\r\nDTSTART:20260101T000000Z\r\nDTEND:20260101T010000Z\r\nDESCRIPTION:x\r\n")
	for i := 0; i < 20000; i++ {
		b.WriteString(strings.Repeat("y", 99) + "\r\n")
	}
	b.WriteString("END:VEVENT\r\nEND:VCALENDAR\r\n")
	if _, err := ParseCalendar(b.String()); !errors.Is(err, ErrInvalidEvent) {
		t.Fatalf("overlong unfolded line accepted: %v", err)
	}
}
