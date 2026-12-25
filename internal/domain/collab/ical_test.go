package collab

import (
	"errors"
	"strings"
	"testing"
	"time"
)

func TestICalendarRoundTrip(t *testing.T) {
	start := time.Date(2026, 10, 26, 9, 0, 0, 0, time.UTC)
	raw, err := ICalendar(Event{Summary: "Plan; review", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=3"})
	if err != nil {
		t.Fatal(err)
	}
	got, err := ParseICalendar(raw)
	if err != nil || got.Summary != "Plan; review" || got.RRule != "FREQ=DAILY;COUNT=3" || !got.StartsAt.Equal(start) {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestParseICalendarRejectsTwoEvents(t *testing.T) {
	one, err := ICalendar(Event{Summary: "A", StartsAt: time.Date(2026, 10, 26, 9, 0, 0, 0, time.UTC), EndsAt: time.Date(2026, 10, 26, 10, 0, 0, 0, time.UTC)})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = ParseICalendar(one + one); !errors.Is(err, ErrInvalidEvent) {
		t.Fatal(err)
	}
}

func TestAttendeeRoundTripStaysOnEvent(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	raw, err := ICalendar(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), Attendees: []string{"ada@example.test"}})
	if err != nil || strings.Contains(raw, "METHOD:REQUEST") {
		t.Fatal(err)
	}
	got, err := ParseICalendar(raw)
	if err != nil || len(got.Attendees) != 1 || got.Attendees[0] != "ada@example.test" {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestExceptionExportsAsOwnLine(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	raw, err := ICalendar(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=3;EXDATE=20260302T090000Z"})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(raw, "RRULE:FREQ=DAILY;COUNT=3\r\n") || !strings.Contains(raw, "EXDATE:20260302T090000Z") {
		t.Fatal(raw)
	}
	got, err := ParseICalendar(raw)
	if err != nil || !strings.Contains(got.RRule, "EXDATE=20260302T090000Z") {
		t.Fatalf("%+v %v", got, err)
	}
}

func TestParseICalendarCompatibilityExtensions(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:compat-1@example.test\r\nSUMMARY:Weekly Standup\r\nDTSTART;TZID=\"China Standard Time\":20261209T093000\r\nDURATION:PT1H\r\nRRULE:FREQ=MONTHLY;BYDAY=1MO;UNTIL=20261231\r\nEXDATE;TZID=Asia/Shanghai:20261216T093000\r\nATTENDEE:mailto:a@example.test\r\nATTENDEE:mailto:A@EXAMPLE.TEST\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	got, err := ParseICalendar(raw)
	if err != nil {
		t.Fatalf("ParseICalendar failed: %v", err)
	}
	if got.Timezone != "Asia/Shanghai" {
		t.Fatalf("expected Asia/Shanghai, got %q", got.Timezone)
	}
	if !got.EndsAt.Equal(got.StartsAt.Add(time.Hour)) {
		t.Fatalf("expected DURATION PT1H, got %s -> %s", got.StartsAt, got.EndsAt)
	}
	if len(got.Attendees) != 1 || got.Attendees[0] != "a@example.test" {
		t.Fatalf("expected deduplicated attendees, got %+v", got.Attendees)
	}
	if !strings.Contains(got.RRule, "EXDATE=20261216T013000Z") {
		t.Fatalf("expected UTC normalized EXDATE, got %q", got.RRule)
	}
}

func TestWriteICalEventNilLocationGuardAndRecurringTZID(t *testing.T) {
	// Direct call with an invalid timezone must not panic on all-day RECURRENCE-ID
	// and must reset tz to UTC (no invalid X-WR-TIMEZONE or TZID emitted).
	var b strings.Builder
	writeICalEvent(&b, Event{
		UID:      "nil-loc@example.test",
		Summary:  "All day override",
		StartsAt: time.Date(2026, 3, 2, 0, 0, 0, 0, time.UTC),
		EndsAt:   time.Date(2026, 3, 3, 0, 0, 0, 0, time.UTC),
		AllDay:   true,
		Timezone: "Not/A_Real_Zone",
		Status:   "confirmed",
	}, "20260302T000000Z", true)
	if !strings.Contains(b.String(), "RECURRENCE-ID;VALUE=DATE:20260302") || strings.Contains(b.String(), "Not/A_Real_Zone") {
		t.Fatalf("unexpected all-day fallback output:\n%s", b.String())
	}

	b.Reset()
	writeICalEvent(&b, Event{
		UID:      "nil-loc-timed@example.test",
		Summary:  "Timed fallback",
		StartsAt: time.Date(2026, 3, 2, 9, 0, 0, 0, time.UTC),
		EndsAt:   time.Date(2026, 3, 2, 10, 0, 0, 0, time.UTC),
		Timezone: "Not/A_Real_Zone",
		Status:   "confirmed",
	}, "", false)
	if !strings.Contains(b.String(), "DTSTART:20260302T090000Z\r\n") || strings.Contains(b.String(), "Not/A_Real_Zone") {
		t.Fatalf("unexpected timed fallback output:\n%s", b.String())
	}

	// Recurring non-UTC timed event must emit VTIMEZONE + DTSTART;TZID=... (not UTC + VEVENT X-WR-TIMEZONE)
	// per RFC 5545 §3.2.19 / §3.6.5 / §3.8.5.3.
	start := time.Date(2026, 3, 7, 14, 0, 0, 0, time.UTC) // 09:00 EST in America/New_York
	ev := Event{
		UID:      "dst-tzid@example.test",
		Summary:  "Morning Standup",
		StartsAt: start,
		EndsAt:   start.Add(time.Hour),
		Timezone: "America/New_York",
		RRule:    "FREQ=DAILY;COUNT=3",
	}
	raw, err := ICalendar(ev)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{
		"BEGIN:VTIMEZONE\r\n",
		"TZID:America/New_York\r\n",
		"BEGIN:STANDARD\r\n",
		"BEGIN:DAYLIGHT\r\n",
		"TZOFFSETFROM:-0500\r\n",
		"TZOFFSETTO:-0400\r\n",
		"TZOFFSETFROM:-0400\r\n",
		"TZOFFSETTO:-0500\r\n",
		"END:VTIMEZONE\r\n",
		"DTSTART;TZID=America/New_York:20260307T090000\r\n",
		"DTEND;TZID=America/New_York:20260307T100000\r\n",
	} {
		if !strings.Contains(raw, want) {
			t.Fatalf("missing %q:\n%s", want, raw)
		}
	}
	if strings.Contains(raw, "X-WR-TIMEZONE:") {
		t.Fatalf("timed VEVENT should not emit non-standard X-WR-TIMEZONE:\n%s", raw)
	}
	parsed, err := ParseICalendar(raw)
	if err != nil {
		t.Fatalf("ParseICalendar failed: %v", err)
	}
	if parsed.Timezone != "America/New_York" || !parsed.StartsAt.Equal(start) || !parsed.EndsAt.Equal(start.Add(time.Hour)) {
		t.Fatalf("roundtrip mismatch: %+v", parsed)
	}

	// Fixed-offset IANA timezone emits a valid STANDARD VTIMEZONE.
	shRaw, err := ICalendar(Event{
		UID:      "shanghai@example.test",
		Summary:  "Sync",
		StartsAt: time.Date(2026, 3, 7, 2, 0, 0, 0, time.UTC),
		EndsAt:   time.Date(2026, 3, 7, 3, 0, 0, 0, time.UTC),
		Timezone: "Asia/Shanghai",
	})
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"BEGIN:VTIMEZONE\r\n", "TZID:Asia/Shanghai\r\n", "TZOFFSETFROM:+0800\r\n", "TZOFFSETTO:+0800\r\n", "DTSTART;TZID=Asia/Shanghai:20260307T100000\r\n"} {
		if !strings.Contains(shRaw, want) {
			t.Fatalf("Asia/Shanghai missing %q:\n%s", want, shRaw)
		}
	}

	// Calendar() deduplicates VTIMEZONE across multiple events sharing a TZID.
	ev2 := ev
	ev2.UID = "dst-tzid-2@example.test"
	ev2.StartsAt = start.Add(24 * time.Hour)
	ev2.EndsAt = ev2.StartsAt.Add(time.Hour)
	calRaw, err := Calendar([]Event{ev, ev2})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(calRaw, "BEGIN:VTIMEZONE\r\n") != 1 {
		t.Fatalf("expected deduplicated VTIMEZONE, got:\n%s", calRaw)
	}
	calParsed, err := ParseCalendar(calRaw)
	if err != nil || len(calParsed) != 2 {
		t.Fatalf("ParseCalendar failed: len=%d err=%v", len(calParsed), err)
	}

	// InvitationICS and ResponseICS include matching VTIMEZONE for non-UTC zoned events.
	invEvent := ev
	invEvent.RRule = ""
	invEvent.Attendees = []string{"ada@example.test"}
	invRaw, err := InvitationICS(Invitation{
		UID:       "inv-tz@example.test",
		Sequence:  0,
		Method:    MethodRequest,
		Organizer: "org@example.test",
		Stamp:     time.Date(2026, 3, 1, 0, 0, 0, 0, time.UTC),
		Event:     invEvent,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(invRaw, "BEGIN:VTIMEZONE\r\n") || !strings.Contains(invRaw, "TZID:America/New_York\r\n") {
		t.Fatalf("InvitationICS missing VTIMEZONE:\n%s", invRaw)
	}
	msg, err := ParseSchedulingMessage(invRaw)
	if err != nil || msg.Event == nil || msg.Event.Timezone != "America/New_York" {
		t.Fatalf("ParseSchedulingMessage roundtrip failed: %+v err=%v", msg, err)
	}
	respRaw, err := ResponseICS(invEvent, "org@example.test", "ada@example.test", PartStatAccepted, 0, time.Date(2026, 3, 1, 1, 0, 0, 0, time.UTC))
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(respRaw, "BEGIN:VTIMEZONE\r\n") || !strings.Contains(respRaw, "TZID:America/New_York\r\n") {
		t.Fatalf("ResponseICS missing VTIMEZONE:\n%s", respRaw)
	}
	if _, err := ParseReply(respRaw); err != nil {
		t.Fatalf("ParseReply failed on zoned ResponseICS: %v", err)
	}
}

func TestParseICalendarWeekDurationsAndUppercaseEscapedNewline(t *testing.T) {
	raw := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nUID:week-1@example.test\r\nSUMMARY:Sprint\r\nDESCRIPTION:Line1\\NLine2\\nLine3\\\\NLiteral\r\nDTSTART:20260301T090000Z\r\nDURATION:P1W\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	got, err := ParseICalendar(raw)
	if err != nil {
		t.Fatalf("ParseICalendar P1W failed: %v", err)
	}
	wantEnd := got.StartsAt.Add(7 * 24 * time.Hour)
	if !got.EndsAt.Equal(wantEnd) {
		t.Fatalf("P1W EndsAt = %s, want %s", got.EndsAt, wantEnd)
	}
	if got.Description != "Line1\nLine2\nLine3\\NLiteral" {
		t.Fatalf("Description = %q", got.Description)
	}
	if d, ok := parseICalDuration("+P2W"); !ok || d != 14*24*time.Hour {
		t.Fatalf("+P2W = (%v, %v)", d, ok)
	}
	if _, ok := parseICalDuration("P1WT1H"); ok {
		t.Fatal("RFC 5545 forbids combining W with T")
	}
}
