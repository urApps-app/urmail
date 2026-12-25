package collab

import (
	"errors"
	"testing"
	"time"
)

func TestExpandDailyCount(t *testing.T) {
	start := time.Date(2026, 10, 26, 9, 0, 0, 0, time.UTC)
	got, err := ExpandInstances(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=3"}, start, start.AddDate(0, 0, 10))
	if err != nil || len(got) != 3 || !got[2].Equal(start.AddDate(0, 0, 2)) {
		t.Fatalf("%v %v", got, err)
	}
}

func TestExpandRejectsHugeCount(t *testing.T) {
	start := time.Date(2026, 10, 26, 9, 0, 0, 0, time.UTC)
	if _, err := ExpandInstances(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=99999"}, start, start.AddDate(0, 0, 10)); !errors.Is(err, ErrInvalidEvent) {
		t.Fatal(err)
	}
}

func TestExcludedDateIsOmitted(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	got, err := ExpandInstances(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=3;EXDATE=20260302T090000Z"}, start, start.AddDate(0, 0, 10))
	if err != nil || len(got) != 2 || got[1].Day() != 3 {
		t.Fatalf("%v %v", got, err)
	}
}

func TestExceptionOutsideSeriesIsRejected(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	_, err := ExpandInstances(Event{Summary: "A", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=3;EXDATE=20260305T090000Z"}, start, start.AddDate(0, 0, 10))
	if !errors.Is(err, ErrInvalidEvent) {
		t.Fatal(err)
	}
}

func TestOverlapsRangeOneSidedAndUnbounded(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	unbounded := Event{Summary: "Daily", StartsAt: start, EndsAt: start.Add(time.Hour), RRule: "FREQ=DAILY"}
	future := time.Date(2028, 1, 1, 0, 0, 0, 0, time.UTC)
	matched, err := OverlapsRange(unbounded, &future, nil)
	if err != nil || !matched {
		t.Fatalf("unbounded start-only: matched=%v err=%v", matched, err)
	}
	beforeStart := start
	matched, err = OverlapsRange(unbounded, nil, &beforeStart)
	if err != nil || matched {
		t.Fatalf("end-only at DTSTART should be exclusive: matched=%v err=%v", matched, err)
	}
	afterStart := start.Add(time.Minute)
	matched, err = OverlapsRange(unbounded, nil, &afterStart)
	if err != nil || !matched {
		t.Fatalf("end-only after DTSTART should match: matched=%v err=%v", matched, err)
	}

	// Unbounded recurrence starting >20,000 occurrences before windowStart must still match
	// when windowEnd is nil (no false negative from the scan cap).
	epochStart := time.Date(1970, 1, 1, 9, 0, 0, 0, time.UTC)
	farFuture := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	matched, err = OverlapsRange(Event{Summary: "Ancient daily", StartsAt: epochStart, EndsAt: epochStart.Add(time.Hour), RRule: "FREQ=DAILY"}, &farFuture, nil)
	if err != nil || !matched {
		t.Fatalf("unbounded >20k occurrences before start: matched=%v err=%v", matched, err)
	}
	// Bounded rule from 1970 that ended long before 2026 must remain false.
	matched, err = OverlapsRange(Event{Summary: "Old finite", StartsAt: epochStart, EndsAt: epochStart.Add(time.Hour), RRule: "FREQ=DAILY;COUNT=10"}, &farFuture, nil)
	if err != nil || matched {
		t.Fatalf("bounded old rule should not match: matched=%v err=%v", matched, err)
	}
}
