package collab

import (
	"crypto/sha256"
	"encoding/hex"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"time"
	"unicode/utf8"
)

const calendarHeader = "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nPRODID:-//urMail//Calendar//EN\r\n"

// maxUnfoldedLineBytes bounds one unfolded content line while parsing so a
// pathological fold pattern cannot amplify the 1 MiB input cap.
const maxUnfoldedLineBytes = 1 << 20

// ICalendar renders a series and its exceptions in the same RFC 5545 resource.
func ICalendar(in Event) (string, error) {
	event, err := normalizeForExport(in)
	if err != nil {
		return "", err
	}
	var b strings.Builder
	b.WriteString(calendarHeader)
	if eventNeedsVTimezone(event) {
		minRef, maxRef := eventTimeSpan(event)
		writeVTimezone(&b, event.Timezone, minRef, maxRef)
	}
	writeICalSeries(&b, event)
	b.WriteString("END:VCALENDAR\r\n")
	return b.String(), nil
}

func normalizeForExport(in Event) (Event, error) {
	event, err := NormalizeEvent(in)
	if err != nil {
		return Event{}, err
	}
	if event.UID == "" {
		sum := sha256.Sum256([]byte(event.Summary + event.StartsAt.Format(time.RFC3339Nano) + event.EndsAt.Format(time.RFC3339Nano)))
		event.UID = hex.EncodeToString(sum[:16]) + "@urmail"
	}
	return event, nil
}

func writeICalSeries(b *strings.Builder, event Event) {
	writeICalEvent(b, event, "", false)
	for _, override := range event.Overrides {
		child := InstanceAt(event, override.StartsAt)
		// A canceled instance still needs a component, although it does not expand.
		child.Status = override.Status
		writeICalEvent(b, child, override.RecurrenceID.UTC().Format("20060102T150405Z"), event.AllDay)
	}
}

func eventNeedsVTimezone(event Event) bool {
	if event.Timezone == "" || event.Timezone == "UTC" {
		return false
	}
	if !event.AllDay {
		return true
	}
	for _, o := range event.Overrides {
		if !o.AllDay {
			return true
		}
	}
	return false
}

func eventTimeSpan(event Event) (minRef, maxRef time.Time) {
	minRef, maxRef = event.StartsAt, event.EndsAt
	for _, o := range event.Overrides {
		if o.StartsAt.Before(minRef) {
			minRef = o.StartsAt
		}
		if o.EndsAt.After(maxRef) {
			maxRef = o.EndsAt
		}
	}
	return minRef, maxRef
}

type tzObsKey struct {
	isDST      bool
	fromOffset int
	toOffset   int
	name       string
}

type tzObsGroup struct {
	key    tzObsKey
	starts []string
}

// writeVTimezone emits an RFC 5545 §3.6.5 VTIMEZONE definition synthesized from
// Go's IANA time.Location transition table covering [minRef-1y, maxRef+5y].
func writeVTimezone(b *strings.Builder, tz string, minRef, maxRef time.Time) {
	if tz == "" || tz == "UTC" {
		return
	}
	loc, err := time.LoadLocation(tz)
	if err != nil || loc == nil {
		return
	}
	line := func(value string) { b.WriteString(foldICal(value)); b.WriteString("\r\n") }
	if minRef.IsZero() {
		minRef = time.Now().UTC()
	}
	if maxRef.Before(minRef) {
		maxRef = minRef
	}
	winStart := minRef.AddDate(-1, 0, 0).In(loc)
	winEnd := maxRef.AddDate(5, 0, 0).In(loc)

	var groups []*tzObsGroup
	byKey := map[tzObsKey]*tzObsGroup{}
	addObs := func(isDST bool, fromOff, toOff int, name, dtstart string) {
		k := tzObsKey{isDST: isDST, fromOffset: fromOff, toOffset: toOff, name: name}
		g, ok := byKey[k]
		if !ok {
			g = &tzObsGroup{key: k}
			byKey[k] = g
			groups = append(groups, g)
		}
		if len(g.starts) == 0 || g.starts[len(g.starts)-1] != dtstart {
			g.starts = append(g.starts, dtstart)
		}
	}

	cur := winStart
	obsStart, obsEnd := cur.ZoneBounds()
	name, offset := cur.Zone()
	if obsEnd.IsZero() {
		// Fixed-offset timezone with no future transitions.
		addObs(cur.IsDST(), offset, offset, name, "19700101T000000")
	} else {
		fromOff := offset
		dtstart := "19700101T000000"
		if !obsStart.IsZero() {
			_, fromOff = obsStart.Add(-time.Second).In(loc).Zone()
			dtstart = obsStart.In(time.FixedZone("", fromOff)).Format("20060102T150405")
		}
		addObs(cur.IsDST(), fromOff, offset, name, dtstart)
		prevOff := offset
		for range 32 {
			if obsEnd.IsZero() || !obsEnd.Before(winEnd) {
				break
			}
			next := obsEnd.In(loc)
			nextName, nextOff := next.Zone()
			nextDTStart := obsEnd.In(time.FixedZone("", prevOff)).Format("20060102T150405")
			addObs(next.IsDST(), prevOff, nextOff, nextName, nextDTStart)
			prevOff = nextOff
			_, nextEnd := next.ZoneBounds()
			if nextEnd.IsZero() || !nextEnd.After(obsEnd) {
				break
			}
			obsEnd = nextEnd
		}
	}

	line("BEGIN:VTIMEZONE")
	line("TZID:" + tz)
	for _, g := range groups {
		kind := "STANDARD"
		if g.key.isDST {
			kind = "DAYLIGHT"
		}
		line("BEGIN:" + kind)
		line("DTSTART:" + g.starts[0])
		if len(g.starts) > 1 {
			line("RDATE:" + strings.Join(g.starts[1:], ","))
		}
		line("TZOFFSETFROM:" + formatICalUTCOffset(g.key.fromOffset))
		line("TZOFFSETTO:" + formatICalUTCOffset(g.key.toOffset))
		if g.key.name != "" && !hasControlChar(g.key.name) {
			line("TZNAME:" + escapeVCard(g.key.name))
		}
		line("END:" + kind)
	}
	line("END:VTIMEZONE")
}

func formatICalUTCOffset(seconds int) string {
	sign := "+"
	if seconds < 0 {
		sign = "-"
		seconds = -seconds
	}
	h := seconds / 3600
	m := (seconds % 3600) / 60
	s := seconds % 60
	if s != 0 {
		return fmt.Sprintf("%s%02d%02d%02d", sign, h, m, s)
	}
	return fmt.Sprintf("%s%02d%02d", sign, h, m)
}

func writeICalEvent(b *strings.Builder, event Event, recurrenceID string, recurrenceAllDay bool) {
	line := func(value string) { b.WriteString(foldICal(value)); b.WriteString("\r\n") }
	tz := event.Timezone
	loc, err := time.LoadLocation(tz)
	if err != nil || loc == nil {
		loc = time.UTC
		tz = "UTC"
	}
	line("BEGIN:VEVENT")
	line("UID:" + escapeVCard(event.UID))
	if event.Organizer != "" {
		line("SEQUENCE:" + strconv.Itoa(event.Sequence))
	}
	line("DTSTAMP:" + event.StartsAt.UTC().Format("20060102T150405Z"))
	if recurrenceID != "" {
		if recurrenceAllDay {
			stamp, _ := time.Parse("20060102T150405Z", recurrenceID)
			line("RECURRENCE-ID;VALUE=DATE:" + stamp.In(loc).Format("20060102"))
		} else {
			line("RECURRENCE-ID:" + recurrenceID)
		}
	}
	switch {
	case event.AllDay:
		line("DTSTART;VALUE=DATE:" + event.StartsAt.In(loc).Format("20060102"))
		line("DTEND;VALUE=DATE:" + event.EndsAt.In(loc).Format("20060102"))
		if tz != "" && tz != "UTC" {
			line("X-WR-TIMEZONE:" + tz)
		}
	case tz != "" && tz != "UTC":
		line("DTSTART;TZID=" + tz + ":" + event.StartsAt.In(loc).Format("20060102T150405"))
		line("DTEND;TZID=" + tz + ":" + event.EndsAt.In(loc).Format("20060102T150405"))
		if recurrenceAllDay {
			line("X-WR-TIMEZONE:" + tz)
		}
	default:
		line("DTSTART:" + event.StartsAt.UTC().Format("20060102T150405Z"))
		line("DTEND:" + event.EndsAt.UTC().Format("20060102T150405Z"))
	}
	line("SUMMARY:" + escapeVCard(event.Summary))
	if event.Description != "" {
		line("DESCRIPTION:" + escapeVCard(event.Description))
	}
	if event.Location != "" {
		line("LOCATION:" + escapeVCard(event.Location))
	}
	line("STATUS:" + strings.ToUpper(event.Status))
	if event.RRule != "" {
		rule, exdate := splitException(event.RRule)
		line("RRULE:" + rule)
		if exdate != "" {
			line("EXDATE:" + exdate)
		}
	}
	for _, attendee := range event.Attendees {
		partstat := PartStatNeedsAction
		if state, ok := event.AttendeeStatus[attendee]; ok && ValidPartStat(state) {
			partstat = state
		}
		line("ATTENDEE;PARTSTAT=" + strings.ToUpper(partstat) + ":mailto:" + attendee)
	}
	for _, minutes := range event.ReminderMinutes {
		line("BEGIN:VALARM")
		line("TRIGGER:-PT" + strconv.Itoa(minutes) + "M")
		line("ACTION:DISPLAY")
		line("DESCRIPTION:" + escapeVCard(event.Summary))
		line("END:VALARM")
	}
	if event.Organizer != "" {
		line("ORGANIZER:mailto:" + event.Organizer)
	}
	line("END:VEVENT")
}

func foldICal(value string) string {
	var out strings.Builder
	width := 75
	for len(value) > width {
		split := width
		for split > 0 && !utf8.RuneStart(value[split]) {
			split--
		}
		if split == 0 {
			// A run of invalid UTF-8 continuation bytes left no rune
			// boundary inside the window; emit one raw byte so the loop
			// always makes progress instead of folding forever.
			split = 1
		}
		out.WriteString(value[:split])
		out.WriteString("\r\n ")
		value = value[split:]
		width = 74
	}
	out.WriteString(value)
	return out.String()
}

// ParseICalendar accepts exactly one series, including its override components.
func ParseICalendar(raw string) (Event, error) {
	events, err := ParseCalendar(raw)
	if err != nil || len(events) != 1 {
		return Event{}, ErrInvalidEvent
	}
	return events[0], nil
}

// ParseCalendar accepts a bounded standard calendar without executing URLs or
// alarms. Floating timestamps use UTC; unknown IANA zones are refused.
func ParseCalendar(raw string) ([]Event, error) {
	if len(raw) > 1<<20 || !utf8.ValidString(raw) {
		return nil, ErrInvalidEvent
	}
	raw = strings.ReplaceAll(raw, "\r\n", "\n")
	lines := []string{}
	var cur strings.Builder
	started := false
	flush := func() {
		if started {
			lines = append(lines, cur.String())
			cur.Reset()
		}
	}
	for _, line := range strings.Split(raw, "\n") {
		line = strings.TrimSuffix(line, "\r")
		if len(line) > 0 && (line[0] == ' ' || line[0] == '\t') && len(lines) > 0 {
			if !started {
				flush()
				// Re-open the last logical line so folded continuations
				// accumulate in the builder instead of re-copying the
				// whole string on every continuation line.
				cur.WriteString(lines[len(lines)-1])
				lines = lines[:len(lines)-1]
				started = true
			}
			if cur.Len()+len(line) > maxUnfoldedLineBytes {
				return nil, ErrInvalidEvent
			}
			cur.WriteString(line[1:])
		} else {
			flush()
			cur.WriteString(line)
			started = true
		}
	}
	flush()
	components := []Event{}
	var block []string
	inEvent := false
	calendars := 0
	calendarZone := ""
	alarmDepth := 0
	var alarmLines []string
	var alarms []int
	for _, line := range lines {
		switch strings.ToUpper(line) {
		case "BEGIN:VCALENDAR":
			calendars++
		case "BEGIN:VEVENT":
			if inEvent {
				return nil, ErrInvalidEvent
			}
			inEvent = true
			block = nil
			if calendarZone != "" {
				block = append(block, "X-WR-TIMEZONE:"+calendarZone)
			}
			alarms = nil
		case "END:VEVENT":
			if !inEvent {
				return nil, ErrInvalidEvent
			}
			event, err := parseEventLines(block)
			event.ReminderMinutes = alarms
			if err != nil {
				return nil, err
			}
			components = append(components, event)
			if len(components) > 1000 {
				return nil, ErrInvalidEvent
			}
			inEvent = false
		case "BEGIN:VALARM":
			if inEvent {
				alarmDepth++
				if alarmDepth > 1 {
					return nil, ErrInvalidEvent
				}
				alarmLines = nil
			}
		case "END:VALARM":
			if inEvent {
				alarmDepth--
				if minutes, ok := parseDisplayAlarm(alarmLines); ok {
					alarms = append(alarms, minutes)
					if len(alarms) > 5 {
						return nil, ErrInvalidEvent
					}
				}
			}
			if alarmDepth < 0 {
				return nil, ErrInvalidEvent
			}
		default:
			if !inEvent && strings.HasPrefix(strings.ToUpper(line), "X-WR-TIMEZONE:") {
				_, zone, _ := cutICalProperty(line)
				_, canonical, err := loadICalLocation(zone)
				if err != nil {
					return nil, ErrInvalidEvent
				}
				calendarZone = canonical
			}
			if inEvent && alarmDepth == 0 {
				block = append(block, line)
			} else if inEvent && alarmDepth == 1 {
				alarmLines = append(alarmLines, line)
			}
		}
	}
	if calendars != 1 || inEvent || alarmDepth != 0 || len(components) == 0 {
		return nil, ErrInvalidEvent
	}
	result := []Event{}
	indexes := map[string]int{}
	for _, event := range components {
		if event.RecurrenceID != "" {
			continue
		}
		if event.UID != "" {
			if _, ok := indexes[event.UID]; ok {
				return nil, ErrInvalidEvent
			}
			indexes[event.UID] = len(result)
		}
		result = append(result, event)
	}
	for _, event := range components {
		if event.RecurrenceID == "" {
			continue
		}
		index, ok := indexes[event.UID]
		if !ok || event.UID == "" {
			return nil, ErrInvalidEvent
		}
		id, err := time.Parse(time.RFC3339, event.RecurrenceID)
		if err != nil {
			return nil, ErrInvalidEvent
		}
		result[index].Overrides = append(result[index].Overrides, OccurrenceOverride{RecurrenceID: id, Summary: event.Summary, Description: event.Description, Location: event.Location, StartsAt: event.StartsAt, EndsAt: event.EndsAt, AllDay: event.AllDay, Status: event.Status})
	}
	for i := range result {
		normalized, err := NormalizeEvent(result[i])
		if err != nil {
			return nil, err
		}
		result[i] = normalized
	}
	return result, nil
}

func parseEventLines(lines []string) (Event, error) {
	event := Event{}
	defaultZone := "UTC"
	for _, line := range lines {
		if name, value, ok := cutICalProperty(line); ok && strings.EqualFold(name, "X-WR-TIMEZONE") {
			_, canonical, err := loadICalLocation(value)
			if err != nil {
				return Event{}, ErrInvalidEvent
			}
			defaultZone = canonical
		}
	}
	properties := map[string]string{}
	seenAttendees := map[string]bool{}
	var eventDuration time.Duration
	hasDuration := false
	for _, line := range lines {
		name, value, ok := cutICalProperty(line)
		if !ok {
			continue
		}
		parts := splitICalParams(name)
		key := strings.ToUpper(parts[0])
		zone := defaultZone
		allDay := false
		for _, param := range parts[1:] {
			k, v, _ := strings.Cut(param, "=")
			if strings.EqualFold(k, "TZID") {
				zone = strings.Trim(v, "\"")
			}
			if strings.EqualFold(param, "VALUE=DATE") {
				allDay = true
			}
		}
		switch key {
		case "DTSTART", "DTEND", "RECURRENCE-ID":
			location, canonicalZone, err := loadICalLocation(zone)
			if err != nil {
				return Event{}, ErrInvalidEvent
			}
			var stamp time.Time
			switch {
			case len(value) == 8:
				stamp, err = time.ParseInLocation("20060102", value, location)
				allDay = true
			case strings.HasSuffix(value, "Z"):
				stamp, err = time.Parse("20060102T150405Z", value)
			default:
				stamp, err = time.ParseInLocation("20060102T150405", value, location)
			}
			if err != nil {
				return Event{}, ErrInvalidEvent
			}
			switch key {
			case "DTSTART":
				event.StartsAt = stamp.UTC()
				event.Timezone = canonicalZone
				event.AllDay = allDay
			case "DTEND":
				event.EndsAt = stamp.UTC()
			default:
				event.RecurrenceID = stamp.UTC().Format(time.RFC3339)
			}
		case "DURATION":
			if d, ok := parseICalDuration(value); ok && d > 0 {
				eventDuration = d
				hasDuration = true
			}
		case "ORGANIZER":
			if !strings.HasPrefix(strings.ToLower(value), "mailto:") {
				return Event{}, ErrInvalidEvent
			}
			event.Organizer = strings.ToLower(value[len("mailto:"):])
		case "SEQUENCE":
			n, err := strconv.ParseInt(value, 10, 32)
			if err != nil || n < 0 {
				return Event{}, ErrInvalidEvent
			}
			event.Sequence = int(n)
		case "UID":
			event.UID = unescapeVCard(value)
		case "SUMMARY":
			event.Summary = unescapeVCard(value)
		case "DESCRIPTION":
			event.Description = unescapeVCard(value)
		case "LOCATION":
			event.Location = unescapeVCard(value)
		case "STATUS":
			event.Status = strings.ToLower(value)
		case "X-WR-TIMEZONE":
			_, canonical, err := loadICalLocation(value)
			if err != nil {
				return Event{}, ErrInvalidEvent
			}
			event.Timezone = canonical
		case "RRULE":
			properties[key] = value
		case "EXDATE":
			var normalized []string
			for _, item := range strings.Split(value, ",") {
				item = strings.TrimSpace(item)
				if item == "" {
					continue
				}
				stamp, _, _, err := parseICalStamp(name, item, defaultZone)
				if err != nil {
					normalized = append(normalized, item)
				} else {
					normalized = append(normalized, stamp.UTC().Format("20060102T150405Z"))
				}
			}
			if len(normalized) > 0 {
				joined := strings.Join(normalized, ",")
				if properties[key] != "" {
					properties[key] += "," + joined
				} else {
					properties[key] = joined
				}
			}
		case "ATTENDEE":
			email, status, ok := parseAttendeeLine(line)
			if ok {
				if !seenAttendees[email] {
					seenAttendees[email] = true
					event.Attendees = append(event.Attendees, email)
				}
				if status != "" {
					if event.AttendeeStatus == nil {
						event.AttendeeStatus = map[string]string{}
					}
					event.AttendeeStatus[email] = status
				}
			}
		}
	}
	if event.EndsAt.IsZero() && !event.StartsAt.IsZero() {
		if hasDuration {
			event.EndsAt = event.StartsAt.Add(eventDuration)
		} else if event.AllDay {
			event.EndsAt = event.StartsAt.AddDate(0, 0, 1)
		}
	}
	event.RRule = properties["RRULE"]
	if exdate := properties["EXDATE"]; exdate != "" {
		event.RRule += ";EXDATE=" + exdate
	}
	return NormalizeEvent(event)
}

func parseICalDuration(raw string) (time.Duration, bool) {
	raw = strings.TrimPrefix(raw, "+")
	if !strings.HasPrefix(raw, "P") {
		return 0, false
	}
	d, ok := parseICalDurationBody(strings.TrimPrefix(raw, "P"), 365)
	return d, ok && d > 0
}

// parseICalDurationBody parses the unsigned portion of an RFC 5545 §3.3.6
// duration (after "[+/-]P"), supporting week durations ("1W") as well as
// day/time forms ("1DT2H30M", "T0S").
func parseICalDurationBody(rest string, maxDays int) (time.Duration, bool) {
	if rest == "" {
		return 0, false
	}
	if weeks, ok := strings.CutSuffix(rest, "W"); ok {
		n, ok := parseNonNegDigits(weeks, maxDays/7)
		if !ok {
			return 0, false
		}
		return time.Duration(n) * 7 * 24 * time.Hour, true
	}
	var total time.Duration
	if days, after, ok := strings.Cut(rest, "D"); ok {
		n, ok := parseNonNegDigits(days, maxDays)
		if !ok {
			return 0, false
		}
		total += time.Duration(n) * 24 * time.Hour
		rest = after
	}
	if rest != "" {
		if !strings.HasPrefix(rest, "T") {
			return 0, false
		}
		d, ok := parseICalClock(strings.TrimPrefix(rest, "T"))
		if !ok {
			return 0, false
		}
		total += d
	}
	return total, true
}

func parseNonNegDigits(raw string, maxVal int) (int, bool) {
	if raw == "" {
		return 0, false
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return 0, false
		}
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 0 || n > maxVal {
		return 0, false
	}
	return n, true
}

func parseICalClock(clock string) (time.Duration, bool) {
	if clock == "" {
		return 0, false
	}
	var total time.Duration
	order := 0
	for i := 0; i < len(clock); {
		start := i
		for i < len(clock) && clock[i] >= '0' && clock[i] <= '9' {
			i++
		}
		if i == start || i >= len(clock) {
			return 0, false
		}
		n, err := strconv.Atoi(clock[start:i])
		if err != nil || n < 0 || n > 100000 {
			return 0, false
		}
		unit := clock[i]
		i++
		var nextOrder int
		var mult time.Duration
		switch unit {
		case 'H', 'h':
			nextOrder, mult = 1, time.Hour
		case 'M', 'm':
			nextOrder, mult = 2, time.Minute
		case 'S', 's':
			nextOrder, mult = 3, time.Second
		default:
			return 0, false
		}
		if nextOrder <= order {
			return 0, false
		}
		order = nextOrder
		total += time.Duration(n) * mult
	}
	return total, true
}

// Calendar exports a bounded set of complete series with their exceptions,
// deduplicating any emitted VTIMEZONE components across events.
func Calendar(events []Event) (string, error) {
	if len(events) > 1000 {
		return "", ErrInvalidEvent
	}
	normalized := make([]Event, 0, len(events))
	type span struct{ min, max time.Time }
	tzSpans := map[string]span{}
	for _, in := range events {
		event, err := normalizeForExport(in)
		if err != nil {
			return "", err
		}
		normalized = append(normalized, event)
		if eventNeedsVTimezone(event) {
			minRef, maxRef := eventTimeSpan(event)
			if prev, ok := tzSpans[event.Timezone]; ok {
				if minRef.Before(prev.min) {
					prev.min = minRef
				}
				if maxRef.After(prev.max) {
					prev.max = maxRef
				}
				tzSpans[event.Timezone] = prev
			} else {
				tzSpans[event.Timezone] = span{min: minRef, max: maxRef}
			}
		}
	}
	tzList := make([]string, 0, len(tzSpans))
	for tz := range tzSpans {
		tzList = append(tzList, tz)
	}
	sort.Strings(tzList)
	var b strings.Builder
	b.WriteString(calendarHeader)
	for _, tz := range tzList {
		s := tzSpans[tz]
		writeVTimezone(&b, tz, s.min, s.max)
	}
	for _, event := range normalized {
		writeICalSeries(&b, event)
	}
	b.WriteString("END:VCALENDAR\r\n")
	return b.String(), nil
}

func splitException(rule string) (string, string) {
	parts := strings.Split(rule, ";")
	base := []string{}
	exceptions := []string{}
	for _, part := range parts {
		if key, value, ok := strings.Cut(part, "="); ok && strings.EqualFold(key, "EXDATE") {
			exceptions = append(exceptions, strings.ToUpper(value))
		} else {
			base = append(base, part)
		}
	}
	sort.Strings(exceptions)
	return strings.Join(base, ";"), strings.Join(exceptions, ",")
}

// parseDisplayAlarm accepts bounded start-relative DISPLAY alarms only. Other
// actions, repetition, external URLs and absolute triggers are never executed.
func parseDisplayAlarm(lines []string) (int, bool) {
	action, trigger, description := "", "", ""
	for _, line := range lines {
		key, value, ok := cutICalProperty(line)
		if !ok {
			return 0, false
		}
		switch strings.ToUpper(key) {
		case "ACTION":
			action = value
		case "TRIGGER", "TRIGGER;RELATED=START":
			trigger = value
		case "DESCRIPTION":
			description = value
		default:
			return 0, false
		}
	}
	if action != "DISPLAY" || description == "" || trigger == "" {
		return 0, false
	}
	switch {
	case strings.HasPrefix(trigger, "-P"):
		duration, ok := parseICalDurationBody(strings.TrimPrefix(trigger, "-P"), 28)
		if !ok || duration%time.Minute != 0 || duration < 0 || duration > 28*24*time.Hour {
			return 0, false
		}
		return int(duration / time.Minute), true
	case strings.HasPrefix(trigger, "P") || strings.HasPrefix(trigger, "+P"):
		rest := strings.TrimPrefix(strings.TrimPrefix(trigger, "+"), "P")
		duration, ok := parseICalDurationBody(rest, 28)
		if ok && duration == 0 {
			return 0, true
		}
		return 0, false
	default:
		return 0, false
	}
}

// cutICalProperty respects quoted parameter values containing a colon. A
// display name cannot change the field's actual value delimiter.
func cutICalProperty(line string) (string, string, bool) {
	quoted, escaped := false, false
	for index, char := range line {
		if escaped {
			escaped = false
			continue
		}
		if char == '\\' {
			escaped = true
			continue
		}
		if char == '"' {
			quoted = !quoted
			continue
		}
		if char == ':' && !quoted {
			return line[:index], line[index+1:], true
		}
	}
	return "", "", false
}

func splitICalParams(value string) []string {
	var out []string
	start := 0
	quoted, escaped := false, false
	for index, char := range value {
		if escaped {
			escaped = false
			continue
		}
		if char == '\\' {
			escaped = true
			continue
		}
		if char == '"' {
			quoted = !quoted
			continue
		}
		if char == ';' && !quoted {
			out = append(out, value[start:index])
			start = index + 1
		}
	}
	return append(out, value[start:])
}
