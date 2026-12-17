package sched

import (
	"errors"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/domain/collab"
)

func TestSplitPreservesOrdinalAcrossDST(t *testing.T) {
	loc, err := time.LoadLocation("America/New_York")
	if err != nil {
		t.Fatal(err)
	}
	day := func(n int) time.Time { return time.Date(2026, 3, n, 9, 0, 0, 0, loc) }
	master := collab.Event{UID: "master", Summary: "Standup", Timezone: loc.String(), StartsAt: day(2), EndsAt: day(2).Add(time.Hour), RRule: "FREQ=WEEKLY;COUNT=6;BYDAY=MO;WKST=MO;EXDATE=20260309T130000Z,20260406T130000Z", Overrides: []collab.OccurrenceOverride{{RecurrenceID: day(30), StartsAt: day(32), EndsAt: day(32).Add(time.Hour), Summary: "Moved", Status: "confirmed"}}}
	edited := master
	edited.StartsAt, edited.EndsAt = day(17), day(17).Add(time.Hour)
	dragged, err := SplitSeries(master, day(16), edited, "new")
	if err != nil || !strings.Contains(dragged.Created.RRule, "BYDAY=TU") || !strings.Contains(dragged.Created.RRule, "EXDATE=20260407T130000Z") {
		t.Fatalf("dragged weekly series %+v, %v", dragged, err)
	}
	edited.RRule = "FREQ=WEEKLY;COUNT=6;BYDAY=TU;WKST=MO"
	result, err := SplitSeries(master, day(16), edited, "new")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(result.Truncated.RRule, "UNTIL=20260316T125959Z") || !strings.Contains(result.Truncated.RRule, "EXDATE=20260309T130000Z") || !strings.Contains(result.Created.RRule, "COUNT=4") || !strings.Contains(result.Created.RRule, "EXDATE=20260407T130000Z") {
		t.Fatalf("%+v", result)
	}
	if len(result.Created.Overrides) != 1 || !result.Created.Overrides[0].RecurrenceID.Equal(day(31)) || !result.Created.Overrides[0].StartsAt.Equal(day(32)) {
		t.Fatalf("%+v", result.Created.Overrides)
	}
	result, err = SplitSeriesWithCount(master, day(16), edited, "new", true)
	if err != nil || !strings.Contains(result.Created.RRule, "COUNT=6") {
		t.Fatalf("explicit COUNT %+v, %v", result, err)
	}
	edited.RRule = "FREQ=WEEKLY;COUNT=1;BYDAY=TU"
	_, err = SplitSeries(master, day(16), edited, "new")
	var typed *Error
	if !errors.As(err, &typed) || len(typed.Details["affected_instances"].([]string)) != 2 {
		t.Fatalf("expected blocked exceptions, got %v", err)
	}
}

func TestSplitCancelledAllDay(t *testing.T) {
	day := func(n int) time.Time { return time.Date(2026, 11, n, 0, 0, 0, 0, time.UTC) }
	ev := collab.Event{Summary: "All day", Timezone: "UTC", StartsAt: day(1), EndsAt: day(2), AllDay: true, RRule: "FREQ=DAILY;COUNT=5", Overrides: []collab.OccurrenceOverride{{RecurrenceID: day(5), StartsAt: day(5), EndsAt: day(6), Summary: "Off", AllDay: true, Status: "cancelled"}}}
	edited := ev
	edited.StartsAt, edited.EndsAt = day(4), day(5)
	res, err := SplitSeries(ev, day(3), edited, "new")
	if err != nil || !strings.Contains(res.Created.RRule, "COUNT=3") || len(res.Created.Overrides) != 1 || !res.Created.Overrides[0].RecurrenceID.Equal(day(6)) || res.Created.Overrides[0].Status != "cancelled" {
		t.Fatalf("%+v, %v", res, err)
	}
}
