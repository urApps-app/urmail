package sched

import (
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/teambition/rrule-go"

	"github.com/bushixiucai/urmail/internal/domain/collab"
)

// SplitResult 是 thisandfuture 拆分的结果（§15.2.7）：截断旧系列 + 新建新 UID 系列。
// 不使用 RANGE=THISANDFUTURE（互操作性差）。
type SplitResult struct {
	Truncated collab.Event
	Created   collab.Event
}

type ruleParts struct {
	base       []string // 除 COUNT / UNTIL / EXDATE 之外的片段（保持原序）
	count      int
	until      string
	exceptions []string
}

func parseRuleParts(rule string) ruleParts {
	var p ruleParts
	for _, part := range strings.Split(rule, ";") {
		key, value, ok := strings.Cut(part, "=")
		if !ok {
			continue
		}
		switch strings.ToUpper(key) {
		case "COUNT":
			p.count, _ = strconv.Atoi(value)
		case "UNTIL":
			p.until = value
		case "EXDATE":
			p.exceptions = append(p.exceptions, strings.Split(strings.ToUpper(value), ",")...)
		default:
			p.base = append(p.base, part)
		}
	}
	return p
}

func (p ruleParts) join(count int, until string, exceptions []string) string {
	parts := append([]string{}, p.base...)
	if count > 0 {
		parts = append(parts, "COUNT="+strconv.Itoa(count))
	} else if until != "" {
		parts = append(parts, "UNTIL="+until)
	}
	if len(exceptions) > 0 {
		parts = append(parts, "EXDATE="+strings.Join(exceptions, ","))
	}
	return strings.Join(parts, ";")
}

const splitStamp = "20060102T150405Z"

// Read raw slots before applying exceptions. A cancellation still consumes COUNT.
func seriesSlots(ev collab.Event, through time.Time, limit int) ([]time.Time, error) {
	parts := parseRuleParts(ev.RRule)
	loc, err := time.LoadLocation(ev.Timezone)
	if err != nil {
		return nil, err
	}
	opts, err := rrule.StrToROptionInLocation(parts.join(parts.count, parts.until, nil), loc)
	if err != nil {
		return nil, err
	}
	opts.Dtstart = ev.StartsAt.In(loc)
	rule, err := rrule.NewRRule(*opts)
	if err != nil {
		return nil, err
	}
	next := rule.Iterator()
	var slots []time.Time
	for len(slots) < 20000 {
		t, ok := next()
		if !ok {
			break
		}
		slots = append(slots, t.UTC())
		if limit > 0 && len(slots) >= limit || !through.IsZero() && !t.Before(through) {
			break
		}
	}
	return slots, nil
}

func splitBlocked(ids ...string) error {
	return errWith("SYNC_SCOPE_UNSUPPORTED", "affected_instances", ids)
}

// TruncateSeries never deletes the first occurrence or silently falls back to deleting a series.
func TruncateSeries(master collab.Event, rid time.Time) (collab.Event, error) {
	if !rid.After(master.StartsAt) || master.RRule == "" {
		return collab.Event{}, splitBlocked(fmtTime(rid))
	}
	slots, err := seriesSlots(master, rid, 0)
	if err != nil || len(slots) == 0 || !slots[len(slots)-1].Equal(rid) {
		return collab.Event{}, splitBlocked(fmtTime(rid))
	}
	parts := parseRuleParts(master.RRule)
	var keep []string
	for _, ex := range parts.exceptions {
		t, err := time.Parse(splitStamp, ex)
		if err != nil {
			return collab.Event{}, splitBlocked(ex)
		}
		if t.Before(rid) {
			keep = append(keep, ex)
		}
	}
	trunc := master
	trunc.RRule = parts.join(0, rid.UTC().Add(-time.Second).Format(splitStamp), keep)
	// An explicit empty list clears moved exceptions. A nil patch preserves them.
	trunc.Overrides = []collab.OccurrenceOverride{}
	for _, o := range master.Overrides {
		if o.RecurrenceID.Before(rid) {
			trunc.Overrides = append(trunc.Overrides, o)
		}
	}
	trunc.Sequence++
	trunc, err = collab.NormalizeEvent(trunc)
	if err != nil {
		return collab.Event{}, splitBlocked(fmtTime(rid))
	}
	return trunc, nil
}

// SplitSeries preserves exceptions by their original occurrence number.
func SplitSeries(master collab.Event, rid time.Time, edited collab.Event, newUID string) (SplitResult, error) {
	return SplitSeriesWithCount(master, rid, edited, newUID, false)
}

// Dragging an unedited, single-weekday rule carries its old BYDAY. Anchor it to
// the new local start. Explicit rule edits and multi-day patterns stay intact.
func alignWeeklyStart(parts ruleParts, edited collab.Event) {
	if !slices.Contains(parts.base, "FREQ=WEEKLY") {
		return
	}
	loc, err := time.LoadLocation(edited.Timezone)
	if err != nil {
		return
	}
	days := [...]string{"SU", "MO", "TU", "WE", "TH", "FR", "SA"}
	for i, field := range parts.base {
		if day, ok := strings.CutPrefix(field, "BYDAY="); ok && slices.Contains(days[:], day) {
			parts.base[i] = "BYDAY=" + days[edited.StartsAt.In(loc).Weekday()]
		}
	}
}

// SplitSeriesWithCount remaps exception IDs by ordinal while keeping overridden times intact.
func SplitSeriesWithCount(master collab.Event, rid time.Time, edited collab.Event, newUID string, resetCount bool) (SplitResult, error) {
	rid = rid.UTC()
	if master.RRule == "" || rid.Before(master.StartsAt) {
		return SplitResult{}, splitBlocked(fmtTime(rid))
	}
	var result SplitResult
	if rid.After(master.StartsAt) {
		var err error
		result.Truncated, err = TruncateSeries(master, rid)
		if err != nil {
			return SplitResult{}, err
		}
	}
	parts := parseRuleParts(master.RRule)
	last := rid
	var exceptions []time.Time
	for _, ex := range parts.exceptions {
		t, err := time.Parse(splitStamp, ex)
		if err != nil {
			return SplitResult{}, splitBlocked(ex)
		}
		if t.Before(rid) {
			continue
		}
		exceptions = append(exceptions, t)
		if t.After(last) {
			last = t
		}
	}
	for _, o := range master.Overrides {
		if o.RecurrenceID.After(last) {
			last = o.RecurrenceID
		}
	}
	slots, err := seriesSlots(master, last, 0)
	if err != nil {
		return SplitResult{}, splitBlocked(fmtTime(rid))
	}
	index := make(map[time.Time]int, len(slots))
	for i, t := range slots {
		index[t] = i
	}
	cut, ok := index[rid]
	if !ok {
		return SplitResult{}, splitBlocked(fmtTime(rid))
	}
	if cut > 0 {
		edited.UID = newUID
		edited.Sequence = 0
		edited.Organizer = ""
		edited.AttendeeStatus = nil
	} else {
		edited.UID = master.UID
	}
	edited.RecurrenceID = ""
	edited.Overrides = nil
	target := parseRuleParts(edited.RRule)
	if edited.RRule == master.RRule {
		alignWeeklyStart(target, edited)
	}
	if !resetCount && target.count > 0 && target.count == parts.count {
		target.count -= cut
	}
	var mapped []time.Time
	if edited.RRule != "" {
		edited.RRule = target.join(target.count, target.until, nil)
		mapped, err = seriesSlots(edited, time.Time{}, len(slots)-cut)
		if err != nil || len(mapped) == 0 || !mapped[0].Equal(edited.StartsAt) {
			return SplitResult{}, splitBlocked(fmtTime(rid))
		}
	}
	var blocked, exNew []string
	remap := func(t time.Time) time.Time {
		i, found := index[t.UTC()]
		if !found || i < cut || i-cut >= len(mapped) {
			blocked = append(blocked, fmtTime(t))
			return time.Time{}
		}
		return mapped[i-cut]
	}
	for _, t := range exceptions {
		exNew = append(exNew, remap(t).Format(splitStamp))
	}
	if len(exNew) > 0 {
		edited.RRule = target.join(target.count, target.until, exNew)
	}
	for _, o := range master.Overrides {
		if !o.RecurrenceID.Before(rid) {
			o.RecurrenceID = remap(o.RecurrenceID)
			edited.Overrides = append(edited.Overrides, o)
		}
	}
	if len(blocked) > 0 {
		return SplitResult{}, splitBlocked(blocked...)
	}
	if len(edited.Overrides) > MaxOverrides {
		return SplitResult{}, splitBlocked(fmtTime(rid))
	}
	result.Created, err = collab.NormalizeEvent(edited)
	if err != nil {
		return SplitResult{}, splitBlocked(fmtTime(rid))
	}
	return result, nil
}
