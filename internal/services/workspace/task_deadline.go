package workspace

import (
	"time"
)

// setDeadline separates exact instants (including legacy end-of-day stamps)
// from a calendar date owned by a specific IANA zone.
func (t *Task) setDeadline(instant *time.Time, date, zone *string, clearDeadline bool) error {
	if date != nil || zone != nil {
		if clearDeadline || instant != nil || date == nil || zone == nil || *zone == "" || *zone == "Local" || len(*zone) > 128 {
			return ErrInvalidInput
		}
		loc, err := time.LoadLocation(*zone)
		if err != nil {
			return ErrInvalidInput
		}
		day, err := time.Parse(time.DateOnly, *date)
		if err != nil || day.Year() < 1 {
			return ErrInvalidInput
		}
		// Use a local calendar boundary, never a fixed 24-hour offset.
		y, m, d := day.Date()
		end := time.Date(y, m, d+1, 0, 0, 0, 0, loc).Add(-time.Second)
		if end.Format(time.DateOnly) != *date || end.Add(time.Second).Format(time.DateOnly) == *date {
			return ErrInvalidInput
		}
		at := end.UTC()
		t.DueAt, t.DueDate, t.DueTimezone = &at, *date, *zone
		return nil
	}
	if clearDeadline && instant != nil {
		return ErrInvalidInput
	}
	if clearDeadline || instant != nil && (t.DueAt == nil || !instant.Equal(*t.DueAt)) {
		t.DueAt, t.DueDate, t.DueTimezone = instant, "", ""
	}
	return nil
}
