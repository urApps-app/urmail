package caldav

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/timeutil"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/domain/collab"
	"github.com/bushixiucai/urmail/internal/services/workspace/trash"
	"github.com/bushixiucai/urmail/internal/store"
)

/* fakeStore keeps rows in memory and mirrors the change log shape. */
type fakeStore struct {
	byUID   map[string]store.MailboxEvents
	byID    map[int64]store.MailboxEvents
	changes []store.MailboxChanges
	nextID  int64
	nextLog int64
}

func newFakeStore() *fakeStore {
	return &fakeStore{byUID: map[string]store.MailboxEvents{}, byID: map[int64]store.MailboxEvents{}}
}

func tz(t time.Time) int64 { return timeutil.Micro(t.UTC()) }

func attendeeJSONFor(in []string) []byte {
	raw, err := json.Marshal(in)
	if err != nil || in == nil {
		return []byte("[]")
	}
	return raw
}

func (f *fakeStore) EnsureCalendar(_ context.Context, _ appcollab.Principal, _, _ string) (store.MailboxCalendars, error) {
	return store.MailboxCalendars{ID: 7}, nil
}

func (f *fakeStore) CreateEvent(_ context.Context, p appcollab.Principal, calendarID int64, uid string, in collab.Event) (store.PlatformInsertEventRow, error) {
	f.nextID++
	row := store.MailboxEvents{ID: f.nextID, TenantID: p.TenantID, MailboxID: p.MailboxID, CalendarID: calendarID, Uid: uid, Version: 1,
		Summary: in.Summary, Description: in.Description, Location: in.Location, StartsAt: tz(in.StartsAt), EndsAt: tz(in.EndsAt),
		AllDay: in.AllDay, Timezone: in.Timezone, Rrule: in.RRule, Status: in.Status, Attendees: attendeeJSONFor(in.Attendees)}
	f.byUID[uid] = row
	f.byID[row.ID] = row
	f.log(row.ID, row.Version, false)
	return store.PlatformInsertEventRow{ID: row.ID, Version: row.Version, Uid: uid}, nil
}

func (f *fakeStore) UpdateEvent(_ context.Context, _ appcollab.Principal, id, version int64, in collab.Event) (store.PlatformUpdateEventRow, error) {
	row, ok := f.byID[id]
	if !ok || row.DeletedAt != 0 || row.Version != version {
		return store.PlatformUpdateEventRow{}, appcollab.ErrConflict
	}
	row.Version++
	row.Summary, row.Description, row.Location = in.Summary, in.Description, in.Location
	row.StartsAt, row.EndsAt, row.AllDay, row.Timezone = tz(in.StartsAt), tz(in.EndsAt), in.AllDay, in.Timezone
	row.Rrule, row.Status = in.RRule, in.Status
	f.byID[id], f.byUID[row.Uid] = row, row
	f.log(row.ID, row.Version, false)
	return store.PlatformUpdateEventRow{ID: row.ID, Version: row.Version, Uid: row.Uid}, nil
}

func (f *fakeStore) GetEventByUID(_ context.Context, _ appcollab.Principal, uid string) (store.MailboxEvents, error) {
	row, ok := f.byUID[uid]
	if !ok || row.DeletedAt != 0 {
		return store.MailboxEvents{}, appcollab.ErrNotFound
	}
	return row, nil
}

func (f *fakeStore) GetEventAny(_ context.Context, _ appcollab.Principal, id int64) (store.MailboxEvents, error) {
	row, ok := f.byID[id]
	if !ok {
		return store.MailboxEvents{}, appcollab.ErrNotFound
	}
	return row, nil
}

func (f *fakeStore) DeleteEvent(_ context.Context, _ appcollab.Principal, id, version int64) (store.PlatformDeleteEventRow, error) {
	row, ok := f.byID[id]
	if !ok || row.DeletedAt != 0 || row.Version != version {
		return store.PlatformDeleteEventRow{}, appcollab.ErrConflict
	}
	row.DeletedAt, row.Status, row.Version = tz(time.Now()), `cancelled`, row.Version+1 //nolint:misspell // RFC 5545 STATUS:CANCELLED value
	f.byID[id], f.byUID[row.Uid] = row, row
	f.log(row.ID, row.Version, true)
	return store.PlatformDeleteEventRow{ID: row.ID, Version: row.Version}, nil
}

func (f *fakeStore) ListEvents(_ context.Context, _ appcollab.Principal, _, _ time.Time, _ int32) ([]store.MailboxEvents, error) {
	var rows []store.MailboxEvents
	for _, row := range f.byID {
		if row.DeletedAt == 0 {
			rows = append(rows, row)
		}
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].ID < rows[j].ID })
	return rows, nil
}

func (f *fakeStore) ListEventChanges(_ context.Context, _ appcollab.Principal, after int64, _ int32) ([]store.MailboxChanges, error) {
	var out []store.MailboxChanges
	for _, row := range f.changes {
		if row.ID > after {
			out = append(out, row)
		}
	}
	return out, nil
}

func (f *fakeStore) log(id, version int64, deleted bool) {
	f.nextLog++
	f.changes = append(f.changes, store.MailboxChanges{ID: f.nextLog, ResourceType: `event`, ResourceID: id, Version: version, Deleted: deleted})
}

/* do sends one request to the server with an optional session. */
func do(t *testing.T, server *Server, method, target, body string, session *Session, headers map[string]string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequestWithContext(context.Background(), method, target, strings.NewReader(body))
	for key, value := range headers {
		req.Header.Set(key, value)
	}
	if session != nil {
		req = req.WithContext(WithSession(req.Context(), *session))
	}
	w := httptest.NewRecorder()
	server.ServeHTTP(w, req)
	return w
}

var testSession = &Session{TenantID: 1, MailboxID: 2}

const sampleICS = `BEGIN:VCALENDAR
VERSION:2.0
BEGIN:VEVENT
DTSTART:20260301T090000Z
DTEND:20260301T100000Z
SUMMARY:Standup
RRULE:FREQ=DAILY;COUNT=5
EXDATE:20260303T090000Z
ATTENDEE:mailto:ada@example.test
END:VEVENT
END:VCALENDAR`

func TestAnonymousIsUnauthorized(t *testing.T) {
	w := do(t, &Server{Store: newFakeStore()}, http.MethodGet, "/caldav/calendar/", "", nil, nil)
	if w.Code != http.StatusUnauthorized {
		t.Fatal(w.Code)
	}
}

func TestWellKnownRedirects(t *testing.T) {
	w := do(t, &Server{Store: newFakeStore()}, http.MethodGet, "/.well-known/caldav", "", testSession, nil)
	if w.Code != http.StatusFound || w.Header().Get("Location") != "/caldav/" {
		t.Fatal(w.Code, w.Header().Get(`Location`))
	}
}

func TestOptionsAdvertisesCalendarAccess(t *testing.T) {
	w := do(t, &Server{Store: newFakeStore()}, http.MethodOptions, "/caldav/calendar/", "", testSession, nil)
	if w.Code != http.StatusOK || !strings.Contains(w.Header().Get("DAV"), `calendar-access`) {
		t.Fatal(w.Code, w.Header().Get(`DAV`))
	}
}

func TestPropfindPrincipalAndCalendar(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	w := do(t, server, `PROPFIND`, "/caldav/", "", testSession, nil)
	if w.Code != http.StatusMultiStatus || !strings.Contains(w.Body.String(), `calendar-home-set`) {
		t.Fatal(w.Code, w.Body.String())
	}
	w = do(t, server, `PROPFIND`, "/caldav/calendar/", "", testSession, map[string]string{"Depth": "1"})
	if w.Code != http.StatusMultiStatus || !strings.Contains(w.Body.String(), `supported-calendar-component-set`) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestPutGetRoundTripKeepsRecurrence(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	w := do(t, server, http.MethodPut, "/caldav/calendar/rec-1@urmail.ics", sampleICS, testSession, nil)
	if w.Code != http.StatusCreated || w.Header().Get("ETag") != quote+"1"+quote {
		t.Fatal(w.Code, w.Header().Get(`ETag`))
	}
	w = do(t, server, http.MethodGet, "/caldav/calendar/rec-1@urmail.ics", "", testSession, nil)
	body := w.Body.String()
	for _, want := range []string{`RRULE:FREQ=DAILY;COUNT=5`, `EXDATE:20260303T090000Z`, `UID:rec-1@urmail`, `ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:ada@example.test`} {
		if !strings.Contains(body, want) {
			t.Fatal(`missing`, want, body)
		}
	}
}

func TestConditionalPutAndDelete(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	if w := do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, map[string]string{"If-None-Match": "*"}); w.Code != http.StatusPreconditionFailed {
		t.Fatal(`if-none-match`, w.Code)
	}
	if w := do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, map[string]string{"If-Match": quote + "9" + quote}); w.Code != http.StatusPreconditionFailed {
		t.Fatal(`stale if-match`, w.Code)
	}
	if w := do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, map[string]string{"If-Match": quote + "1" + quote}); w.Code != http.StatusNoContent || w.Header().Get("ETag") != quote+"2"+quote {
		t.Fatal(`update`, w.Code, w.Header().Get(`ETag`))
	}
	if w := do(t, server, http.MethodDelete, "/caldav/calendar/e1.ics", "", testSession, map[string]string{"If-Match": quote + "1" + quote}); w.Code != http.StatusPreconditionFailed {
		t.Fatal(`stale delete`, w.Code)
	}
	if w := do(t, server, http.MethodDelete, "/caldav/calendar/e1.ics", "", testSession, nil); w.Code != http.StatusNoContent {
		t.Fatal(w.Code)
	}
}
func syncBody(token string) string {
	return `<C:sync-collection xmlns:C=` + quote + `urn:ietf:params:xml:ns:caldav` + quote + ` xmlns:D=` + quote + `DAV:` + quote + `><D:sync-token>` + token + `</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></C:sync-collection>`
}

func TestSyncCollectionTombstonesWithoutResurrection(t *testing.T) {
	store0 := newFakeStore()
	server := &Server{Store: store0}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	do(t, server, http.MethodDelete, "/caldav/calendar/e1.ics", "", testSession, nil)
	w := do(t, server, `REPORT`, "/caldav/calendar/", syncBody(""), testSession, nil)
	if w.Code != http.StatusMultiStatus {
		t.Fatal(w.Code, w.Body.String())
	}
	if !strings.Contains(w.Body.String(), `404 Not Found`) {
		t.Fatal(`tombstone missing`, w.Body.String())
	}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	w = do(t, server, `REPORT`, "/caldav/calendar/", syncBody(""), testSession, nil)
	body := w.Body.String()
	if strings.Count(body, `e1.ics`) != 1 || !strings.Contains(body, `200 OK`) {
		t.Fatal(`resurrected or duplicated`, body)
	}
}

func TestSyncCollectionTokenAdvances(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	w := do(t, server, `REPORT`, "/caldav/calendar/", syncBody(""), testSession, nil)
	body := w.Body.String()
	marker := `<D:sync-token>`
	i := strings.Index(body, marker)
	if i < 0 {
		t.Fatal(body)
	}
	tail := body[i+len(marker):]
	j := strings.Index(tail, `<`)
	if j < 0 {
		t.Fatal(body)
	}
	token := tail[:j]
	if token == "0" {
		t.Fatal(`token did not advance`)
	}
	w = do(t, server, `REPORT`, "/caldav/calendar/", syncBody(token), testSession, nil)
	if strings.Contains(w.Body.String(), `<D:response>`) {
		t.Fatal(`stale token returned entries`, w.Body.String())
	}
}

func TestCalendarQueryTimeRangeFilters(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	body := `<C:calendar-query xmlns:C=` + quote + `urn:ietf:params:xml:ns:caldav` + quote + ` xmlns:D=` + quote + `DAV:` + quote + `><D:prop><D:getetag/></D:prop><C:filter><C:comp-filter name=` + quote + `VCALENDAR` + quote + `><C:comp-filter name=` + quote + `VEVENT` + quote + `><C:time-range start=` + quote + `20260301T000000Z` + quote + ` end=` + quote + `20260302T000000Z` + quote + `/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`
	w := do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	if !strings.Contains(w.Body.String(), `200 OK`) {
		t.Fatal(w.Body.String())
	}
	body = strings.Replace(body, `20260302T000000Z`, `20260102T000000Z`, 1)
	w = do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	if strings.Contains(w.Body.String(), `200 OK`) {
		t.Fatal(`window before event should not match`, w.Body.String())
	}
}

func TestMultigetReportsMissingAs404(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	body := `<C:calendar-multiget xmlns:C=` + quote + `urn:ietf:params:xml:ns:caldav` + quote + ` xmlns:D=` + quote + `DAV:` + quote + `><D:href>/caldav/calendar/e1.ics</D:href><D:href>/caldav/calendar/nope.ics</D:href></C:calendar-multiget>`
	w := do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	if w.Code != http.StatusMultiStatus || !strings.Contains(w.Body.String(), `200 OK`) || !strings.Contains(w.Body.String(), `404 Not Found`) {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestUnsupportedReportIsRejected(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	body := `<D:expand-property xmlns:D=` + quote + `DAV:` + quote + `/>`
	w := do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	if w.Code != http.StatusForbidden {
		t.Fatal(w.Code, w.Body.String())
	}
}

func TestUnknownPathIs404(t *testing.T) {
	w := do(t, &Server{Store: newFakeStore()}, http.MethodGet, "/caldav/other/", "", testSession, nil)
	if w.Code != http.StatusNotFound {
		t.Fatal(w.Code)
	}
}

func TestPropfindPrincipalDepth1AndCalendarSyncToken(t *testing.T) {
	server := &Server{Store: newFakeStore()}

	// Depth 0 on principal lists only /caldav/.
	w := do(t, server, `PROPFIND`, "/caldav/", "", testSession, map[string]string{"Depth": "0"})
	if w.Code != http.StatusMultiStatus {
		t.Fatalf("Depth 0 status = %d", w.Code)
	}
	if strings.Contains(w.Body.String(), "/caldav/calendar/") {
		t.Fatalf("Depth 0 should not list child calendar: %s", w.Body.String())
	}

	// Depth 1 on principal must discover /caldav/calendar/ with supported-report-set & sync-token.
	w = do(t, server, `PROPFIND`, "/caldav/", "", testSession, map[string]string{"Depth": "1"})
	if w.Code != http.StatusMultiStatus {
		t.Fatalf("Depth 1 status = %d", w.Code)
	}
	body := w.Body.String()
	for _, want := range []string{
		"<D:href>/caldav/calendar/</D:href>",
		"<D:resourcetype><D:collection/><C:calendar/></D:resourcetype>",
		"<D:supported-report-set>",
		"<C:calendar-query/>",
		"<C:calendar-multiget/>",
		"<D:sync-collection/>",
		"<D:sync-token>urn:urmail:sync:0</D:sync-token>",
	} {
		if !strings.Contains(body, want) {
			t.Fatalf("Depth 1 principal PROPFIND missing %s:\n%s", want, body)
		}
	}

	// PUT one event and verify propfindCalendar exposes the updated sync-token and supported-report-set.
	if w := do(t, server, http.MethodPut, "/caldav/calendar/ev1.ics", sampleICS, testSession, nil); w.Code != http.StatusCreated {
		t.Fatalf("PUT = %d", w.Code)
	}
	propBody := `<D:propfind xmlns:D="DAV:"><D:prop><D:supported-report-set/><D:sync-token/></D:prop></D:propfind>`
	w = do(t, server, `PROPFIND`, "/caldav/calendar/", propBody, testSession, map[string]string{"Depth": "0"})
	if w.Code != http.StatusMultiStatus {
		t.Fatalf("calendar PROPFIND status = %d", w.Code)
	}
	calBody := w.Body.String()
	if !strings.Contains(calBody, "<D:supported-report-set>") || !strings.Contains(calBody, "<D:sync-token>urn:urmail:sync:1</D:sync-token>") {
		t.Fatalf("calendar PROPFIND missing report-set/sync-token:\n%s", calBody)
	}

	// Feeding that sync-token into sync-collection yields an empty delta.
	w = do(t, server, `REPORT`, "/caldav/calendar/", syncBody("urn:urmail:sync:1"), testSession, nil)
	if w.Code != http.StatusMultiStatus || strings.Contains(w.Body.String(), "<D:response>") {
		t.Fatalf("sync-collection with PROPFIND sync-token should be up-to-date: %s", w.Body.String())
	}
}

func TestPutPreservesParameterizedPropsAndIsolatesValarmDescription(t *testing.T) {
	f := newFakeStore()
	server := &Server{Store: f}

	icsWithParamsAndAlarm := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"BEGIN:VEVENT",
		"UID:param-1@urmail",
		"DTSTART:20260301T090000Z",
		"DTEND:20260301T100000Z",
		"SUMMARY:Design Review",
		"BEGIN:VALARM",
		"ACTION:DISPLAY",
		"TRIGGER:-PT15M",
		"DESCRIPTION:Alarm reminder text",
		"END:VALARM",
		"DESCRIPTION;LANGUAGE=en-US:Real event agenda\\NSecond line",
		`LOCATION;ALTREP="http://example.test/rooms/42":Room 42`,
		"STATUS;X-CUSTOM=1:TENTATIVE",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	}, "\r\n")

	w := do(t, server, http.MethodPut, "/caldav/calendar/param-1@urmail.ics", icsWithParamsAndAlarm, testSession, nil)
	if w.Code != http.StatusCreated {
		t.Fatalf("PUT param event = %d %s", w.Code, w.Body.String())
	}
	stored := f.byUID["param-1@urmail"]
	if stored.Description != "Real event agenda\nSecond line" {
		t.Fatalf("Description = %q, want %q", stored.Description, "Real event agenda\nSecond line")
	}
	if stored.Location != "Room 42" {
		t.Fatalf("Location = %q, want Room 42", stored.Location)
	}
	if stored.Status != "tentative" {
		t.Fatalf("Status = %q, want tentative", stored.Status)
	}

	// An event without VEVENT DESCRIPTION must NOT inherit VALARM's DESCRIPTION.
	icsAlarmOnlyDesc := strings.Join([]string{
		"BEGIN:VCALENDAR",
		"VERSION:2.0",
		"BEGIN:VEVENT",
		"UID:alarm-only@urmail",
		"DTSTART:20260301T110000Z",
		"DTEND:20260301T120000Z",
		"SUMMARY:No Event Description",
		"BEGIN:VALARM",
		"ACTION:DISPLAY",
		"TRIGGER:PT0S",
		"DESCRIPTION:Do not leak into event",
		"END:VALARM",
		"END:VEVENT",
		"END:VCALENDAR",
		"",
	}, "\r\n")
	w = do(t, server, http.MethodPut, "/caldav/calendar/alarm-only@urmail.ics", icsAlarmOnlyDesc, testSession, nil)
	if w.Code != http.StatusCreated {
		t.Fatalf("PUT alarm-only event = %d %s", w.Code, w.Body.String())
	}
	if got := f.byUID["alarm-only@urmail"].Description; got != "" {
		t.Fatalf("VALARM DESCRIPTION leaked into VEVENT: %q", got)
	}
}

func TestCalendarQueryOneSidedTimeRange(t *testing.T) {
	server := &Server{Store: newFakeStore()}

	oneShot := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTSTART:20260301T090000Z\r\nDTEND:20260301T100000Z\r\nSUMMARY:OneShot\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	finiteRec := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTSTART:20260301T090000Z\r\nDTEND:20260301T100000Z\r\nSUMMARY:Finite\r\nRRULE:FREQ=DAILY;COUNT=5\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"
	unboundedRec := "BEGIN:VCALENDAR\r\nVERSION:2.0\r\nBEGIN:VEVENT\r\nDTSTART:20260301T090000Z\r\nDTEND:20260301T100000Z\r\nSUMMARY:Forever\r\nRRULE:FREQ=DAILY\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n"

	do(t, server, http.MethodPut, "/caldav/calendar/one.ics", oneShot, testSession, nil)
	do(t, server, http.MethodPut, "/caldav/calendar/fin.ics", finiteRec, testSession, nil)
	do(t, server, http.MethodPut, "/caldav/calendar/inf.ics", unboundedRec, testSession, nil)

	query := func(attrs string) string {
		body := `<C:calendar-query xmlns:C="urn:ietf:params:xml:ns:caldav" xmlns:D="DAV:"><D:prop><D:getetag/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range ` + attrs + `/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>`
		w := do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
		if w.Code != http.StatusMultiStatus {
			t.Fatalf("query(%s) status = %d", attrs, w.Code)
		}
		return w.Body.String()
	}

	// Start-only at 2026-03-05T09:30Z: excludes one.ics (ended Mar 1), includes fin.ics (5th ends 10:00Z) & inf.ics.
	res := query(`start="20260305T093000Z"`)
	if strings.Contains(res, "one.ics") || !strings.Contains(res, "fin.ics") || !strings.Contains(res, "inf.ics") {
		t.Fatalf("start-only 09:30 mismatch:\n%s", res)
	}

	// Start-only at 2026-03-05T10:00Z: excludes one.ics and fin.ics, keeps inf.ics (unbounded).
	res = query(`start="20260305T100000Z"`)
	if strings.Contains(res, "one.ics") || strings.Contains(res, "fin.ics") || !strings.Contains(res, "inf.ics") {
		t.Fatalf("start-only 10:00 mismatch:\n%s", res)
	}

	// End-only at 2026-03-01T09:00Z (exclusive): excludes all three.
	res = query(`end="20260301T090000Z"`)
	if strings.Contains(res, "200 OK") {
		t.Fatalf("end-only before start should match nothing:\n%s", res)
	}

	// End-only at 2026-03-01T09:01Z: includes all three.
	res = query(`end="20260301T090100Z"`)
	if !strings.Contains(res, "one.ics") || !strings.Contains(res, "fin.ics") || !strings.Contains(res, "inf.ics") {
		t.Fatalf("end-only 09:01 should match all three:\n%s", res)
	}
}

func TestSyncCollectionNResultsTruncationReturns507(t *testing.T) {
	server := &Server{Store: newFakeStore()}
	do(t, server, http.MethodPut, "/caldav/calendar/e1.ics", sampleICS, testSession, nil)
	do(t, server, http.MethodPut, "/caldav/calendar/e2.ics", sampleICS, testSession, nil)
	do(t, server, http.MethodPut, "/caldav/calendar/e3.ics", sampleICS, testSession, nil)

	limitedSync := func(token string, n int) *httptest.ResponseRecorder {
		body := `<D:sync-collection xmlns:D="DAV:"><D:sync-token>` + token + `</D:sync-token><D:sync-level>1</D:sync-level><D:limit><D:nresults>` + string(rune('0'+n)) + `</D:nresults></D:limit><D:prop><D:getetag/></D:prop></D:sync-collection>`
		return do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	}

	w1 := limitedSync("", 2)
	body1 := w1.Body.String()
	if w1.Code != http.StatusMultiStatus || strings.Count(body1, "200 OK") != 2 {
		t.Fatalf("page1 = %d %s", w1.Code, body1)
	}
	if !strings.Contains(body1, `<D:href>/caldav/calendar/</D:href><D:status>HTTP/1.1 507 Insufficient Storage</D:status><D:error><D:number-of-matches-within-limits/></D:error>`) {
		t.Fatalf("page1 missing RFC 6578 507 truncation element:\n%s", body1)
	}

	tok1 := between(body1, `<D:sync-token>`, `</D:sync-token>`)
	if tok1 == "" {
		t.Fatalf("page1 missing sync-token:\n%s", body1)
	}

	w2 := limitedSync(tok1, 2)
	body2 := w2.Body.String()
	if w2.Code != http.StatusMultiStatus || strings.Count(body2, "200 OK") != 1 || !strings.Contains(body2, "e3.ics") {
		t.Fatalf("page2 = %d %s", w2.Code, body2)
	}
	if strings.Contains(body2, "507") {
		t.Fatalf("page2 should not be truncated:\n%s", body2)
	}

	// Exact fit (nresults == total) must NOT emit 507.
	wAll := limitedSync("", 3)
	if strings.Count(wAll.Body.String(), "200 OK") != 3 || strings.Contains(wAll.Body.String(), "507") {
		t.Fatalf("exact fit should not emit 507:\n%s", wAll.Body.String())
	}
}

type mixedChangesQueryStore struct {
	changes     []store.MailboxChanges
	listCalls   int
	eventsByUID map[string]store.MailboxEvents
}

func (m *mixedChangesQueryStore) PlatformListChanges(_ context.Context, arg store.PlatformListChangesParams) ([]store.MailboxChanges, error) {
	m.listCalls++
	out := make([]store.MailboxChanges, 0)
	for _, row := range m.changes {
		if row.ID > arg.ID {
			out = append(out, row)
			if int32(len(out)) >= arg.PageLimit {
				break
			}
		}
	}
	return out, nil
}
func (m *mixedChangesQueryStore) PlatformListEvents(context.Context, store.PlatformListEventsParams) ([]store.MailboxEvents, error) {
	return nil, nil
}
func (m *mixedChangesQueryStore) PlatformEnsureAddressbook(context.Context, store.PlatformEnsureAddressbookParams) (store.MailboxAddressbooks, error) {
	return store.MailboxAddressbooks{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformGetAddressbookByName(context.Context, store.PlatformGetAddressbookByNameParams) (store.MailboxAddressbooks, error) {
	return store.MailboxAddressbooks{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformInsertContact(context.Context, store.PlatformInsertContactParams) (store.PlatformInsertContactRow, error) {
	return store.PlatformInsertContactRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformUpdateContact(context.Context, store.PlatformUpdateContactParams) (store.PlatformUpdateContactRow, error) {
	return store.PlatformUpdateContactRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformGetContact(context.Context, store.PlatformGetContactParams) (store.MailboxContacts, error) {
	return store.MailboxContacts{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformListContacts(context.Context, store.PlatformListContactsParams) ([]store.MailboxContacts, error) {
	return nil, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformSearchContacts(context.Context, store.PlatformSearchContactsParams) ([]store.MailboxContacts, error) {
	return nil, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformDeleteContact(context.Context, store.PlatformDeleteContactParams) (store.PlatformDeleteContactRow, error) {
	return store.PlatformDeleteContactRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformEnsureCalendar(context.Context, store.PlatformEnsureCalendarParams) (store.MailboxCalendars, error) {
	return store.MailboxCalendars{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformGetCalendarByName(context.Context, store.PlatformGetCalendarByNameParams) (store.MailboxCalendars, error) {
	return store.MailboxCalendars{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformInsertEvent(context.Context, store.PlatformInsertEventParams) (store.PlatformInsertEventRow, error) {
	return store.PlatformInsertEventRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformUpdateEvent(context.Context, store.PlatformUpdateEventParams) (store.PlatformUpdateEventRow, error) {
	return store.PlatformUpdateEventRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformGetEvent(context.Context, store.PlatformGetEventParams) (store.MailboxEvents, error) {
	return store.MailboxEvents{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformDeleteEvent(context.Context, store.PlatformDeleteEventParams) (store.PlatformDeleteEventRow, error) {
	return store.PlatformDeleteEventRow{}, errors.New("unused")
}
func (m *mixedChangesQueryStore) PlatformGetEventByUID(_ context.Context, arg store.PlatformGetEventByUIDParams) (store.MailboxEvents, error) {
	if ev, ok := m.eventsByUID[arg.Uid]; ok {
		return ev, nil
	}
	return store.MailboxEvents{}, appcollab.ErrNotFound
}
func (m *mixedChangesQueryStore) PlatformGetEventAny(context.Context, store.PlatformGetEventAnyParams) (store.MailboxEvents, error) {
	return store.MailboxEvents{}, appcollab.ErrNotFound
}

func TestPropfindSyncTokenCrossesNonEventBatchAndSkipsUnrequested(t *testing.T) {
	q := &mixedChangesQueryStore{eventsByUID: map[string]store.MailboxEvents{}}
	// Seed more than one syncBatch of non-event changes before an event change.
	for i := int64(1); i <= syncBatch+5; i++ {
		q.changes = append(q.changes, store.MailboxChanges{ID: i, TenantID: 1, MailboxID: 2, ResourceType: "contact", ResourceID: i})
	}
	eventChangeID := int64(syncBatch + 6)
	q.changes = append(q.changes, store.MailboxChanges{ID: eventChangeID, TenantID: 1, MailboxID: 2, ResourceType: "event", ResourceID: 1})

	server := NewServer(q)

	// PROPFIND not requesting sync-token must not scan mailbox_changes at all.
	noTok := `<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>`
	w := do(t, server, `PROPFIND`, "/caldav/calendar/", noTok, testSession, map[string]string{"Depth": "0"})
	if w.Code != http.StatusMultiStatus || q.listCalls != 0 {
		t.Fatalf("unrequested sync-token scanned changes: code=%d calls=%d", w.Code, q.listCalls)
	}
	w = do(t, server, `PROPFIND`, "/caldav/", noTok, testSession, map[string]string{"Depth": "1"})
	if w.Code != http.StatusMultiStatus || q.listCalls != 0 {
		t.Fatalf("principal Depth 1 without sync-token scanned changes: code=%d calls=%d", w.Code, q.listCalls)
	}

	// PROPFIND requesting sync-token must page across the non-event batch to reach id=2006.
	wantTok := `<D:sync-token>urn:urmail:sync:2006</D:sync-token>`
	w = do(t, server, `PROPFIND`, "/caldav/calendar/", "", testSession, map[string]string{"Depth": "0"})
	if w.Code != http.StatusMultiStatus || !strings.Contains(w.Body.String(), wantTok) {
		t.Fatalf("sync-token froze before event change: code=%d body=%s", w.Code, w.Body.String())
	}
	if q.listCalls < 2 {
		t.Fatalf("expected multi-page scan across batch boundary, got %d calls", q.listCalls)
	}
}

type mockCalFloorSource struct {
	floor   map[string]int64
	changes *[]store.MailboxChanges
}

func (m mockCalFloorSource) Floor(_ context.Context, _ trash.Owner, resourceType string) (int64, error) {
	return m.floor[resourceType], nil
}

func (m mockCalFloorSource) HasChanges(_ context.Context, _ trash.Owner, resourceType string, after, upTo int64) (bool, error) {
	for _, c := range *m.changes {
		if c.ResourceType == resourceType && c.ID > after && c.ID <= upTo {
			return true, nil
		}
	}
	return false, nil
}

func TestSyncCollectionNResultsBelowTrashFloorDoesNotLoop(t *testing.T) {
	f := newFakeStore()
	server := &Server{Store: f}
	for _, name := range []string{"e1", "e2", "e3", "e4"} {
		if w := do(t, server, http.MethodPut, "/caldav/calendar/"+name+".ics", sampleICS, testSession, nil); w.Code != http.StatusCreated {
			t.Fatalf("PUT %s = %d", name, w.Code)
		}
	}
	restore := trash.UseFloorSource(mockCalFloorSource{
		floor:   map[string]int64{trash.ResourceEvent: 2},
		changes: &f.changes,
	})
	t.Cleanup(restore)

	limitedSync := func(token string, n int) *httptest.ResponseRecorder {
		body := `<D:sync-collection xmlns:D="DAV:"><D:sync-token>` + token + `</D:sync-token><D:sync-level>1</D:sync-level><D:limit><D:nresults>` + string(rune('0'+n)) + `</D:nresults></D:limit><D:prop><D:getetag/></D:prop></D:sync-collection>`
		return do(t, server, `REPORT`, "/caldav/calendar/", body, testSession, nil)
	}

	// Fresh sync with nresults=1 must advance cut past floor=2 so token is >= floor (no 403 loop).
	w1 := limitedSync("", 1)
	b1 := w1.Body.String()
	if w1.Code != http.StatusMultiStatus || strings.Count(b1, "200 OK") != 2 || !strings.Contains(b1, "507 Insufficient Storage") {
		t.Fatalf("page1 = %d %s", w1.Code, b1)
	}
	tok1 := between(b1, `<D:sync-token>`, `</D:sync-token>`)
	if tok1 != "urn:urmail:sync:2" {
		t.Fatalf("page1 token = %q, want urn:urmail:sync:2", tok1)
	}

	// Follow-up with tok1 must succeed (not 403 valid-sync-token) and return e3.
	w2 := limitedSync(tok1, 1)
	b2 := w2.Body.String()
	if w2.Code != http.StatusMultiStatus || strings.Count(b2, "200 OK") != 1 || !strings.Contains(b2, "e3.ics") || !strings.Contains(b2, "507 Insufficient Storage") {
		t.Fatalf("page2 = %d %s", w2.Code, b2)
	}
	tok2 := between(b2, `<D:sync-token>`, `</D:sync-token>`)

	// Final page returns e4 with no 507.
	w3 := limitedSync(tok2, 1)
	b3 := w3.Body.String()
	if w3.Code != http.StatusMultiStatus || strings.Count(b3, "200 OK") != 1 || !strings.Contains(b3, "e4.ics") || strings.Contains(b3, "507") {
		t.Fatalf("page3 = %d %s", w3.Code, b3)
	}
}
