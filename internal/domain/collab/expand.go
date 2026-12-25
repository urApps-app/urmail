package collab

import (
	"sort"
	"strings"
	"time"

	"github.com/teambition/rrule-go"
)

// ExpandInstances returns bounded occurrences inside the window.
// Weekly, monthly, and yearly rules use the start date's weekday or day.
// Single-occurrence overrides preserve the original series identity.
func ExpandInstances(event Event, windowStart, windowEnd time.Time) ([]time.Time, error) {
	norm, err := NormalizeEvent(event)
	if err != nil {
		return nil, err
	}
	if norm.Status == statusCancelled {
		return nil, nil
	}
	base := norm
	base.Overrides = nil
	starts, err := expandBaseInstances(base, windowStart, windowEnd)
	if err != nil {
		return nil, err
	}
	replaced := map[int64]bool{}
	for _, override := range norm.Overrides {
		replaced[override.RecurrenceID.UnixNano()] = true
	}
	result := make([]time.Time, 0, len(starts)+len(norm.Overrides))
	for _, start := range starts {
		if !replaced[start.UnixNano()] {
			result = append(result, start)
		}
	}
	for _, override := range norm.Overrides {
		if override.Status != statusCancelled && overlaps(override.StartsAt, override.EndsAt, windowStart, windowEnd) {
			result = append(result, override.StartsAt)
		}
	}
	sort.Slice(result, func(i, j int) bool { return result[i].Before(result[j]) })
	if len(result) > MaxInstances {
		return nil, ErrInvalidEvent
	}
	return result, nil
}

func expandBaseInstances(event Event, windowStart, windowEnd time.Time) ([]time.Time, error) {
	norm, err := NormalizeEvent(event)
	if err != nil {
		return nil, err
	}
	if !windowEnd.After(windowStart) {
		return nil, ErrInvalidEvent
	}
	if norm.Status == statusCancelled {
		return nil, nil
	}
	if norm.RRule == "" {
		if overlaps(norm.StartsAt, norm.EndsAt, windowStart, windowEnd) {
			return []time.Time{norm.StartsAt}, nil
		}
		return nil, nil
	}
	loc, _, err := loadICalLocation(norm.Timezone)
	if err != nil {
		return nil, ErrInvalidEvent
	}
	base, exception := splitException(norm.RRule)
	options, err := rrule.StrToROptionInLocation(base, loc)
	if err != nil {
		return nil, ErrInvalidEvent
	}
	options.Dtstart = norm.StartsAt.In(loc)
	rule, err := rrule.NewRRule(*options)
	if err != nil {
		return nil, ErrInvalidEvent
	}
	next := rule.Iterator()
	out := []time.Time{}
	exceptions := map[string]bool{}
	if exception != "" {
		for _, v := range strings.Split(exception, ",") {
			exceptions[v] = true
		}
	}
	remainingExceptions := len(exceptions)
	for scanned := 0; scanned < 20000; scanned++ {
		occurrence, ok := next()
		if !ok {
			if remainingExceptions != 0 {
				return nil, ErrInvalidEvent
			}
			return out, nil
		}
		occurrence = occurrence.UTC()
		if stamp := occurrence.Format("20060102T150405Z"); exceptions[stamp] {
			delete(exceptions, stamp)
			remainingExceptions--
			continue
		}
		if !occurrence.Before(windowEnd) && remainingExceptions == 0 {
			return out, nil
		}
		if overlaps(occurrence, OccurrenceEnd(norm, occurrence), windowStart, windowEnd) {
			out = append(out, occurrence)
			if len(out) > MaxInstances {
				return nil, ErrInvalidEvent
			}
		}
	}
	return nil, ErrInvalidEvent
}

func overlaps(start, end, windowStart, windowEnd time.Time) bool {
	return start.Before(windowEnd) && end.After(windowStart)
}

// OverlapsRange reports whether at least one active instance of event overlaps
// the optional bounds [windowStart, windowEnd). Either bound may be nil to
// represent an open-ended CalDAV time-range (RFC 4791 §9.9).
func OverlapsRange(event Event, windowStart, windowEnd *time.Time) (bool, error) {
	norm, err := NormalizeEvent(event)
	if err != nil {
		return false, err
	}
	if norm.Status == statusCancelled {
		return false, nil
	}
	if windowStart == nil && windowEnd == nil {
		return true, nil
	}
	if windowStart != nil && windowEnd != nil && !windowEnd.After(*windowStart) {
		return false, nil
	}
	inWindow := func(start, end time.Time) bool {
		if windowEnd != nil && !start.Before(*windowEnd) {
			return false
		}
		if windowStart != nil && !end.After(*windowStart) {
			return false
		}
		return true
	}
	if norm.RRule == "" {
		return inWindow(norm.StartsAt, norm.EndsAt), nil
	}
	replaced := make(map[int64]bool, len(norm.Overrides))
	for _, override := range norm.Overrides {
		replaced[override.RecurrenceID.UnixNano()] = true
		if override.Status != statusCancelled && inWindow(override.StartsAt, override.EndsAt) {
			return true, nil
		}
	}
	loc, _, err := loadICalLocation(norm.Timezone)
	if err != nil {
		return false, ErrInvalidEvent
	}
	base, exception := splitException(norm.RRule)
	options, err := rrule.StrToROptionInLocation(base, loc)
	if err != nil {
		return false, ErrInvalidEvent
	}
	options.Dtstart = norm.StartsAt.In(loc)
	rule, err := rrule.NewRRule(*options)
	if err != nil {
		return false, ErrInvalidEvent
	}
	exceptions := map[string]bool{}
	if exception != "" {
		for _, v := range strings.Split(exception, ",") {
			exceptions[v] = true
		}
	}
	next := rule.Iterator()
	for scanned := 0; scanned < 20000; scanned++ {
		occurrence, ok := next()
		if !ok {
			return false, nil
		}
		occurrence = occurrence.UTC()
		if exceptions[occurrence.Format("20060102T150405Z")] {
			continue
		}
		if windowEnd != nil && !occurrence.Before(*windowEnd) {
			return false, nil
		}
		if replaced[occurrence.UnixNano()] {
			continue
		}
		if inWindow(occurrence, OccurrenceEnd(norm, occurrence)) {
			return true, nil
		}
	}
	if windowEnd == nil && options.Count == 0 && options.Until.IsZero() {
		// The rule generated 20,000 occurrences without terminating and has
		// neither COUNT nor UNTIL, while exclusions/overrides are finite
		// (<= MaxInstances), so active instances necessarily exist after
		// windowStart.
		return true, nil
	}
	return false, nil
}
