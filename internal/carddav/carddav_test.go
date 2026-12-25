package carddav

import (
	"context"
	"encoding/xml"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/jackc/pgx/v5"

	appcollab "github.com/bushixiucai/urmail/internal/collab"
	"github.com/bushixiucai/urmail/internal/domain/collab"
	"github.com/bushixiucai/urmail/internal/mailbox"
	"github.com/bushixiucai/urmail/internal/services/workspace/trash"
	"github.com/bushixiucai/urmail/internal/store"
)

// fakeStore is an in-memory collab.Store for protocol tests. It mirrors the
// SQL behavior the adapter relies on: version increments, tombstones in the
// change log and strict tenant/mailbox predicates.
type fakeStore struct {
	tenants        map[int64]int64 // tenant -> mailbox for predicate checks
	contacts       map[int64]store.MailboxContacts
	changes        []store.MailboxChanges
	nextID         int64
	crossTenantErr bool
}

func newFakeStore() *fakeStore {
	return &fakeStore{
		tenants:  map[int64]int64{7: 42},
		contacts: map[int64]store.MailboxContacts{},
		nextID:   99,
	}
}

func (f *fakeStore) log(tenant, mailbox, resource int64, version int64, deleted bool) {
	f.changes = append(f.changes, store.MailboxChanges{
		ID: int64(len(f.changes) + 1), TenantID: tenant, MailboxID: mailbox,
		ResourceType: "contact", ResourceID: resource, Version: version, Deleted: deleted,
	})
}

func (f *fakeStore) check(tenant, mailbox int64) error {
	if f.crossTenantErr || f.tenants[tenant] != mailbox {
		return pgx.ErrNoRows
	}
	return nil
}

func (f *fakeStore) PlatformEnsureAddressbook(_ context.Context, arg store.PlatformEnsureAddressbookParams) (store.MailboxAddressbooks, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.MailboxAddressbooks{}, err
	}
	return store.MailboxAddressbooks{ID: 5, TenantID: arg.TenantID, MailboxID: arg.MailboxID, Name: arg.Name, Version: 1}, nil
}

func (f *fakeStore) PlatformGetAddressbookByName(_ context.Context, arg store.PlatformGetAddressbookByNameParams) (store.MailboxAddressbooks, error) {
	return f.PlatformEnsureAddressbook(context.TODO(), store.PlatformEnsureAddressbookParams(arg))
}

func (f *fakeStore) PlatformInsertContact(_ context.Context, arg store.PlatformInsertContactParams) (store.PlatformInsertContactRow, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.PlatformInsertContactRow{}, err
	}
	f.nextID++
	row := store.MailboxContacts{
		ID: f.nextID, TenantID: arg.TenantID, MailboxID: arg.MailboxID,
		AddressbookID: arg.AddressbookID, Version: 1,
		DisplayName: arg.DisplayName, GivenName: arg.GivenName, FamilyName: arg.FamilyName,
		Emails: arg.Emails, Phones: arg.Phones, Note: arg.Note,
	}
	f.contacts[row.ID] = row
	f.log(arg.TenantID, arg.MailboxID, row.ID, 1, false)
	return store.PlatformInsertContactRow{
		ID: row.ID, TenantID: row.TenantID, MailboxID: row.MailboxID,
		AddressbookID: row.AddressbookID, Version: row.Version,
		DisplayName: row.DisplayName, GivenName: row.GivenName, FamilyName: row.FamilyName,
		Emails: row.Emails, Phones: row.Phones, Note: row.Note,
	}, nil
}

func (f *fakeStore) PlatformUpdateContact(_ context.Context, arg store.PlatformUpdateContactParams) (store.PlatformUpdateContactRow, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.PlatformUpdateContactRow{}, err
	}
	row, ok := f.contacts[arg.ID]
	if !ok || row.Version != arg.ExpectedVersion {
		return store.PlatformUpdateContactRow{}, pgx.ErrNoRows
	}
	row.Version++
	row.DisplayName, row.GivenName, row.FamilyName = arg.DisplayName, arg.GivenName, arg.FamilyName
	row.Emails, row.Phones, row.Note = arg.Emails, arg.Phones, arg.Note
	f.contacts[row.ID] = row
	f.log(arg.TenantID, arg.MailboxID, row.ID, row.Version, false)
	return store.PlatformUpdateContactRow{
		ID: row.ID, TenantID: row.TenantID, MailboxID: row.MailboxID, Version: row.Version,
		DisplayName: row.DisplayName, Emails: row.Emails, Phones: row.Phones, Note: row.Note,
	}, nil
}

func (f *fakeStore) PlatformInsertContactEnhanced(_ context.Context, arg store.PlatformInsertContactEnhancedParams) (store.PlatformInsertContactEnhancedRow, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.PlatformInsertContactEnhancedRow{}, err
	}
	f.nextID++
	row := store.MailboxContacts{
		ID: f.nextID, TenantID: arg.TenantID, MailboxID: arg.MailboxID,
		AddressbookID: arg.AddressbookID, Version: 1,
		DisplayName: arg.DisplayName, GivenName: arg.GivenName, FamilyName: arg.FamilyName,
		Emails: arg.Emails, Phones: arg.Phones, Note: arg.Note,
		Organization: arg.Organization, Department: arg.Department, JobTitle: arg.JobTitle,
		Addresses: arg.Addresses, Birthday: arg.Birthday, Photo: arg.Photo, VcardExtra: arg.VcardExtra,
	}
	f.contacts[row.ID] = row
	f.log(arg.TenantID, arg.MailboxID, row.ID, 1, false)
	return store.PlatformInsertContactEnhancedRow{
		ID: row.ID, TenantID: row.TenantID, MailboxID: row.MailboxID,
		AddressbookID: row.AddressbookID, Version: row.Version,
		DisplayName: row.DisplayName, GivenName: row.GivenName, FamilyName: row.FamilyName,
		Emails: row.Emails, Phones: row.Phones, Note: row.Note,
		Organization: row.Organization, Department: row.Department, JobTitle: row.JobTitle,
		Addresses: row.Addresses, Birthday: row.Birthday, Photo: row.Photo, VcardExtra: row.VcardExtra,
	}, nil
}

func (f *fakeStore) PlatformUpdateContactEnhanced(_ context.Context, arg store.PlatformUpdateContactEnhancedParams) (store.PlatformUpdateContactEnhancedRow, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.PlatformUpdateContactEnhancedRow{}, err
	}
	row, ok := f.contacts[arg.ID]
	if !ok || row.Version != arg.ExpectedVersion {
		return store.PlatformUpdateContactEnhancedRow{}, pgx.ErrNoRows
	}
	row.Version++
	row.DisplayName, row.GivenName, row.FamilyName = arg.DisplayName, arg.GivenName, arg.FamilyName
	row.Emails, row.Phones, row.Note = arg.Emails, arg.Phones, arg.Note
	row.Organization, row.Department, row.JobTitle = arg.Organization, arg.Department, arg.JobTitle
	row.Addresses, row.Birthday, row.Photo, row.VcardExtra = arg.Addresses, arg.Birthday, arg.Photo, arg.VcardExtra
	f.contacts[row.ID] = row
	f.log(arg.TenantID, arg.MailboxID, row.ID, row.Version, false)
	return store.PlatformUpdateContactEnhancedRow{
		ID: row.ID, TenantID: row.TenantID, MailboxID: row.MailboxID, Version: row.Version,
		DisplayName: row.DisplayName, GivenName: row.GivenName, FamilyName: row.FamilyName,
		Emails: row.Emails, Phones: row.Phones, Note: row.Note,
		Organization: row.Organization, Department: row.Department, JobTitle: row.JobTitle,
		Addresses: row.Addresses, Birthday: row.Birthday, Photo: row.Photo, VcardExtra: row.VcardExtra,
	}, nil
}

func (f *fakeStore) PlatformGetContact(_ context.Context, arg store.PlatformGetContactParams) (store.MailboxContacts, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.MailboxContacts{}, err
	}
	row, ok := f.contacts[arg.ID]
	if !ok {
		return store.MailboxContacts{}, pgx.ErrNoRows
	}
	return row, nil
}

func (f *fakeStore) PlatformListContacts(_ context.Context, arg store.PlatformListContactsParams) ([]store.MailboxContacts, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return nil, err
	}
	var rows []store.MailboxContacts
	for i := int64(1); i <= f.nextID; i++ {
		if row, ok := f.contacts[i]; ok {
			rows = append(rows, row)
		}
	}
	return rows, nil
}

func (f *fakeStore) PlatformSearchContacts(_ context.Context, arg store.PlatformSearchContactsParams) ([]store.MailboxContacts, error) {
	return f.PlatformListContacts(context.TODO(), store.PlatformListContactsParams{TenantID: arg.TenantID, MailboxID: arg.MailboxID})
}

func (f *fakeStore) PlatformDeleteContact(_ context.Context, arg store.PlatformDeleteContactParams) (store.PlatformDeleteContactRow, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return store.PlatformDeleteContactRow{}, err
	}
	row, ok := f.contacts[arg.ID]
	if !ok || row.Version != arg.Version {
		return store.PlatformDeleteContactRow{}, pgx.ErrNoRows
	}
	delete(f.contacts, arg.ID)
	f.log(arg.TenantID, arg.MailboxID, arg.ID, row.Version+1, true)
	return store.PlatformDeleteContactRow{ID: row.ID, Version: row.Version + 1}, nil
}

func (f *fakeStore) PlatformListChanges(_ context.Context, arg store.PlatformListChangesParams) ([]store.MailboxChanges, error) {
	if err := f.check(arg.TenantID, arg.MailboxID); err != nil {
		return nil, err
	}
	var rows []store.MailboxChanges
	for _, change := range f.changes {
		if change.ID > arg.ID {
			rows = append(rows, change)
		}
	}
	return rows, nil
}

// Calendar methods are unused by the CardDAV adapter; the interface demands them.
func (f *fakeStore) PlatformEnsureCalendar(context.Context, store.PlatformEnsureCalendarParams) (store.MailboxCalendars, error) {
	return store.MailboxCalendars{}, errors.New("not used")
}
func (f *fakeStore) PlatformGetCalendarByName(context.Context, store.PlatformGetCalendarByNameParams) (store.MailboxCalendars, error) {
	return store.MailboxCalendars{}, errors.New("not used")
}
func (f *fakeStore) PlatformInsertEvent(context.Context, store.PlatformInsertEventParams) (store.PlatformInsertEventRow, error) {
	return store.PlatformInsertEventRow{}, errors.New("not used")
}
func (f *fakeStore) PlatformUpdateEvent(context.Context, store.PlatformUpdateEventParams) (store.PlatformUpdateEventRow, error) {
	return store.PlatformUpdateEventRow{}, errors.New("not used")
}
func (f *fakeStore) PlatformGetEvent(context.Context, store.PlatformGetEventParams) (store.MailboxEvents, error) {
	return store.MailboxEvents{}, errors.New("not used")
}
func (f *fakeStore) PlatformListEvents(context.Context, store.PlatformListEventsParams) ([]store.MailboxEvents, error) {
	return nil, errors.New("not used")
}
func (f *fakeStore) PlatformDeleteEvent(context.Context, store.PlatformDeleteEventParams) (store.PlatformDeleteEventRow, error) {
	return store.PlatformDeleteEventRow{}, errors.New("not used")
}

// fakeSessions authenticates exactly one live token for mailbox 42, tenant 7.
type fakeSessions struct {
	valid bool
}

func (s fakeSessions) GetMailboxSession(_ context.Context, _ string) (mailbox.Session, error) {
	if !s.valid {
		return mailbox.Session{}, errors.New("unknown session")
	}
	return mailbox.Session{
		TenantID: 7, MailboxID: 42, Address: "a@search.test",
		ExpiresAt: time.Now().Add(time.Hour),
	}, nil
}

const testToken = "token-1"

func newTestHandler(f *fakeStore, sessions fakeSessions) (*Handler, *httptest.Server) {
	h := &Handler{
		Service:  appcollab.Service{Q: f},
		Sessions: sessions,
		Prefix:   "/api/v1/carddav",
	}
	mux := http.NewServeMux()
	mux.Handle("/.well-known/carddav", h)
	mux.Handle("/api/v1/carddav/", h)
	srv := httptest.NewServer(mux)
	return h, srv
}

func authedRequest(t *testing.T, srv *httptest.Server, method, path, body string, headers map[string]string) *http.Response {
	t.Helper()
	var reader *strings.Reader
	if body == "" {
		reader = strings.NewReader("")
	} else {
		reader = strings.NewReader(body)
	}
	req, err := http.NewRequestWithContext(context.Background(), method, srv.URL+path, reader)
	if err != nil {
		t.Fatal(err)
	}
	req.Header.Set("Authorization", "Bearer "+testToken)
	if body != "" {
		req.Header.Set("Content-Type", "text/vcard")
	}
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	client := srv.Client()
	client.CheckRedirect = func(_ *http.Request, _ []*http.Request) error {
		return http.ErrUseLastResponse
	}
	resp, err := client.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = resp.Body.Close() })
	return resp
}

const sampleCard = "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:Ada Lovelace\r\nN:Lovelace;Ada;;;\r\nEMAIL;TYPE=INTERNET:ada@example.test\r\nEND:VCARD\r\n"

func TestWellKnownRedirectsToPrincipal(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, http.MethodGet, "/.well-known/carddav", "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	defer func() { _ = resp.Body.Close() }()
	if resp.StatusCode != http.StatusMovedPermanently {
		t.Fatalf("status = %d, want 301", resp.StatusCode)
	}
	if loc := resp.Header.Get("Location"); loc != "/api/v1/carddav/" {
		t.Fatalf("Location = %q", loc)
	}
}

func TestPropfindPrincipalAndCollection(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	body := "<D:propfind xmlns:D=\"DAV:\"><D:prop><D:resourcetype/><D:current-user-principal/><D:supported-report-set/></D:prop></D:propfind>"
	resp := authedRequest(t, srv, "PROPFIND", "/api/v1/carddav/", body, map[string]string{"Depth": "0"}) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusMultiStatus {
		t.Fatalf("status = %d, want 207", resp.StatusCode)
	}
	raw := readAll(t, resp)
	for _, want := range []string{"principal", "addressbook-query", "sync-collection"} {
		if !strings.Contains(raw, want) {
			t.Fatalf("propfind response missing %s: %s", want, raw)
		}
	}
	resp = authedRequest(t, srv, "PROPFIND", "/api/v1/carddav/42/", body, map[string]string{"Depth": "1"}) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	raw = readAll(t, resp)
	if !strings.Contains(raw, "<C:addressbook/>") {
		t.Fatalf("collection propfind missing addressbook: %s", raw)
	}
}

func TestPutGetRoundTripAndETag(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/new.vcf", sampleCard, nil) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("PUT status = %d, want 201", resp.StatusCode)
	}
	location := resp.Header.Get("Location")
	if location == "" || !strings.HasSuffix(location, ".vcf") {
		t.Fatalf("Location = %q", location)
	}
	etag := strings.Trim(resp.Header.Get("ETag"), "\"")
	if etag != "1" {
		t.Fatalf("ETag = %q, want 1", etag)
	}
	resp = authedRequest(t, srv, http.MethodGet, location, "", nil) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET status = %d", resp.StatusCode)
	}
	card := readAll(t, resp)
	if !strings.Contains(card, "FN:Ada Lovelace") || !strings.Contains(card, "UID:100@urmail") {
		t.Fatalf("GET card = %q", card)
	}
	if resp.Header.Get("ETag") != etagHeaderVersion(1) {
		t.Fatalf("GET ETag = %q", resp.Header.Get("ETag"))
	}
}

func etagHeaderVersion(version int64) string { return "\"" + intToString(version) + "\"" }

func intToString(v int64) string {
	if v == 0 {
		return "0"
	}
	digits := ""
	for v > 0 {
		digits = string(rune('0'+v%10)) + digits
		v /= 10
	}
	return digits
}

func readAll(t *testing.T, resp *http.Response) string {
	t.Helper()
	defer func() { _ = resp.Body.Close() }()
	raw, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	return string(raw)
}

func TestPutIfNoneMatchStarConflicts(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/new.vcf", sampleCard, nil) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	location := resp.Header.Get("Location")
	resp = authedRequest(t, srv, http.MethodPut, location, sampleCard, map[string]string{"If-None-Match": "*"}) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("If-None-Match status = %d, want 412", resp.StatusCode)
	}
}

func TestPutIfMatchConflictReturns412(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/new.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	location := resp.Header.Get("Location")
	resp = authedRequest(t, srv, http.MethodPut, location, sampleCard, map[string]string{"If-Match": "\"999\""}) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("stale If-Match status = %d, want 412", resp.StatusCode)
	}
	resp = authedRequest(t, srv, http.MethodPut, location, sampleCard, map[string]string{"If-Match": "\"1\""}) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("fresh If-Match status = %d, want 204", resp.StatusCode)
	}
	if resp.Header.Get("ETag") != etagHeaderVersion(2) {
		t.Fatalf("updated ETag = %q", resp.Header.Get("ETag"))
	}
}

func TestDeleteTombstonesAndSyncReports404(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/new.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	location := resp.Header.Get("Location")
	resp = authedRequest(t, srv, http.MethodDelete, location, "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("DELETE status = %d, want 204", resp.StatusCode)
	}
	resp = authedRequest(t, srv, http.MethodGet, location, "", nil) //nolint:bodyclose // closed via readAll/t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusNotFound {
		t.Fatalf("GET after delete = %d, want 404", resp.StatusCode)
	}
	report := "<D:sync-collection xmlns:D=\"DAV:\"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>"
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", report, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw := readAll(t, resp)
	if !strings.Contains(raw, "404 Not Found") || !strings.Contains(raw, "sync-token") {
		t.Fatalf("sync report = %s", raw)
	}
}

func TestSyncCollectionOnlyChangesSinceToken(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/one.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	report := "<D:sync-collection xmlns:D=\"DAV:\"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>"
	resp := authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", report, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw := readAll(t, resp)
	token := tokenFrom(raw)
	// Second contact after the first sync must be the only delta.
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/two.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	sync := "<D:sync-collection xmlns:D=\"DAV:\"><D:sync-token>" + token + "</D:sync-token><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>"
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", sync, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw = readAll(t, resp)
	if strings.Count(raw, "<D:response>") != 1 {
		t.Fatalf("delta should contain exactly one change: %s", raw)
	}
}

func tokenFrom(doc string) string {
	marker := "<D:sync-token>"
	start := strings.Index(doc, marker)
	if start < 0 {
		return ""
	}
	start += len(marker)
	end := strings.Index(doc[start:], "</D:sync-token>")
	return doc[start : start+end]
}

func TestAddressbookQueryTextMatch(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/ada.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	query := "<C:addressbook-query xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\"><D:prop><D:getetag/><C:address-data/></D:prop><C:filter><C:prop-filter name=\"FN\"><C:text-match>ada</C:text-match></C:prop-filter></C:filter></C:addressbook-query>"
	resp := authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", query, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw := readAll(t, resp)
	if !strings.Contains(raw, "Ada Lovelace") {
		t.Fatalf("query should match FN case-insensitively: %s", raw)
	}
	miss := strings.Replace(query, "ada", "nomatch", 1)
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", miss, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw = readAll(t, resp)
	if strings.Contains(raw, "Ada Lovelace") {
		t.Fatalf("query should not match: %s", raw)
	}
}

func TestUnknownMethodAndReportRejected(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	resp := authedRequest(t, srv, "PROPPATCH", "/api/v1/carddav/42/", "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("PROPPATCH = %d, want 405", resp.StatusCode)
	}
	report := "<D:expand-property xmlns:D=\"DAV:\"/>"
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", report, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("unknown report = %d, want 403", resp.StatusCode)
	}
}

func TestAnonymousAndCrossMailboxRejected(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: false})
	resp := authedRequest(t, srv, "PROPFIND", "/api/v1/carddav/42/", "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("anonymous = %d, want 401", resp.StatusCode)
	}
	_, srv2 := newTestHandler(newFakeStore(), fakeSessions{valid: true})
	// Mailbox 43 belongs to someone else; the authenticated principal owns 42.
	resp = authedRequest(t, srv2, "PROPFIND", "/api/v1/carddav/43/", "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-mailbox = %d, want 403", resp.StatusCode)
	}
	resp = authedRequest(t, srv2, http.MethodGet, "/api/v1/carddav/43/100.vcf", "", nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	if resp.StatusCode != http.StatusForbidden {
		t.Fatalf("cross-mailbox GET = %d, want 403", resp.StatusCode)
	}
}

func TestMultigetForeignHrefsAre404(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/ada.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	report := "<C:addressbook-multiget xmlns:D=\"DAV:\" xmlns:C=\"urn:ietf:params:xml:ns:carddav\"><D:prop><D:getetag/></D:prop>" +
		"<D:href>/api/v1/carddav/42/100.vcf</D:href><D:href>/api/v1/carddav/43/100.vcf</D:href></C:addressbook-multiget>"
	resp := authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", report, nil) //nolint:bodyclose // closed via t.Cleanup in authedRequest
	raw := readAll(t, resp)
	if strings.Count(raw, "200 OK") != 1 || strings.Count(raw, "404 Not Found") != 1 {
		t.Fatalf("multiget = %s", raw)
	}
}

func TestPutGetRoundTripPreservesAllEnhancedFields(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	t.Cleanup(srv.Close)

	fullCard := strings.Join([]string{
		"BEGIN:VCARD",
		"VERSION:3.0",
		"FN:Ada Lovelace",
		"N:Lovelace;Ada;;;",
		"EMAIL;TYPE=INTERNET,WORK;X-URMAIL-LABEL=work:ada@example.test",
		"TEL;X-URMAIL-LABEL=cell:+44 20 7946 0958",
		"ORG:Analytical Engine Co;Mathematics",
		"TITLE:Chief Architect",
		"ADR;TYPE=WORK;X-URMAIL-LABEL=work:;;10 Downing St;London;LDN;SW1A 2AA;UK",
		"BDAY:1815-12-10",
		"PHOTO;ENCODING=b;TYPE=PNG:iVBORw0KGgo=",
		"NOTE:First programmer\\nLine two",
		"X-CUSTOM-FIELD:keep-me",
		"X-SECOND-EXTRA:also-kept",
		"END:VCARD",
		"",
	}, "\r\n")

	put := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/ada.vcf", fullCard, nil) //nolint:bodyclose // closed via t.Cleanup
	if put.StatusCode != http.StatusCreated {
		t.Fatalf("PUT create = %d, want 201", put.StatusCode)
	}
	location := put.Header.Get("Location")

	get1 := authedRequest(t, srv, http.MethodGet, location, "", nil) //nolint:bodyclose // closed via t.Cleanup
	if get1.StatusCode != http.StatusOK {
		t.Fatalf("GET #1 = %d, want 200", get1.StatusCode)
	}
	card1 := readAll(t, get1)
	parsed1, err := collab.ParseVCard(card1)
	if err != nil {
		t.Fatalf("ParseVCard GET #1: %v\n%s", err, card1)
	}
	wantAddrs := []collab.Address{{
		Street: "10 Downing St", City: "London", Region: "LDN",
		PostalCode: "SW1A 2AA", Country: "UK", Label: "work",
	}}
	wantExtra := map[string]any{"X-CUSTOM-FIELD": "keep-me", "X-SECOND-EXTRA": "also-kept"}
	if parsed1.Organization != "Analytical Engine Co" ||
		parsed1.Department != "Mathematics" ||
		parsed1.JobTitle != "Chief Architect" ||
		parsed1.Birthday != "1815-12-10" ||
		parsed1.Photo != "data:image/png;base64,iVBORw0KGgo=" ||
		!reflect.DeepEqual(parsed1.Addresses, wantAddrs) ||
		!reflect.DeepEqual(parsed1.VcardExtra, wantExtra) {
		t.Fatalf("GET #1 dropped fields: %+v\nraw:\n%s", parsed1, card1)
	}

	// Simulate a CardDAV client editing only FN and PUTting the fetched card back.
	editedCard := strings.Replace(card1, "FN:Ada Lovelace", "FN:Augusta Ada King", 1)
	put2 := authedRequest(t, srv, http.MethodPut, location, editedCard, map[string]string{"If-Match": "\"1\""}) //nolint:bodyclose // closed via t.Cleanup
	if put2.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT update = %d, want 204", put2.StatusCode)
	}

	get2 := authedRequest(t, srv, http.MethodGet, location, "", nil) //nolint:bodyclose // closed via t.Cleanup
	card2 := readAll(t, get2)
	parsed2, err := collab.ParseVCard(card2)
	if err != nil {
		t.Fatalf("ParseVCard GET #2: %v", err)
	}
	if parsed2.DisplayName != "Augusta Ada King" ||
		parsed2.Organization != "Analytical Engine Co" ||
		parsed2.Department != "Mathematics" ||
		parsed2.JobTitle != "Chief Architect" ||
		parsed2.Birthday != "1815-12-10" ||
		parsed2.Photo != "data:image/png;base64,iVBORw0KGgo=" ||
		!reflect.DeepEqual(parsed2.Addresses, wantAddrs) ||
		!reflect.DeepEqual(parsed2.VcardExtra, wantExtra) {
		t.Fatalf("round-trip PUT lost fields: %+v\nraw:\n%s", parsed2, card2)
	}
}

func TestChunkedAndUnknownContentLengthRequests(t *testing.T) {
	f := newFakeStore()
	h := &Handler{
		Service:  appcollab.Service{Q: f},
		Sessions: fakeSessions{valid: true},
		Prefix:   "/api/v1/carddav",
	}

	doChunked := func(method, target, body string, headers map[string]string) *httptest.ResponseRecorder {
		t.Helper()
		req := httptest.NewRequestWithContext(context.Background(), method, target, io.NopCloser(strings.NewReader(body)))
		req.ContentLength = -1
		req.Header.Set("Authorization", "Bearer "+testToken)
		for k, v := range headers {
			req.Header.Set(k, v)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		return rec
	}

	// Create a contact first.
	putRec := doChunked(http.MethodPut, "/api/v1/carddav/42/ada.vcf", sampleCard, nil)
	if putRec.Code != http.StatusCreated {
		t.Fatalf("PUT = %d", putRec.Code)
	}

	// 1. REPORT with ContentLength = -1 must succeed (not 400 missing report body).
	reportBody := `<D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>`
	repRec := doChunked("REPORT", "/api/v1/carddav/42/", reportBody, nil)
	if repRec.Code != http.StatusMultiStatus || !strings.Contains(repRec.Body.String(), "<D:getetag>") {
		t.Fatalf("chunked REPORT = %d %s", repRec.Code, repRec.Body.String())
	}

	// 2. Empty REPORT with ContentLength = -1 still returns 400.
	emptyRep := doChunked("REPORT", "/api/v1/carddav/42/", "", nil)
	if emptyRep.Code != http.StatusBadRequest {
		t.Fatalf("empty chunked REPORT = %d, want 400", emptyRep.Code)
	}

	// 3. Principal PROPFIND with ContentLength = -1 must honor requested <D:prop>.
	propBody := `<D:propfind xmlns:D="DAV:"><D:prop><D:displayname/></D:prop></D:propfind>`
	pRec := doChunked("PROPFIND", "/api/v1/carddav/", propBody, map[string]string{"Depth": "0"})
	if pRec.Code != http.StatusMultiStatus {
		t.Fatalf("chunked principal PROPFIND = %d", pRec.Code)
	}
	if !strings.Contains(pRec.Body.String(), "<D:displayname>") || strings.Contains(pRec.Body.String(), "supported-report-set") {
		t.Fatalf("chunked principal PROPFIND ignored requested prop: %s", pRec.Body.String())
	}

	// 4. Collection PROPFIND with ContentLength = -1 must honor requested <D:prop>.
	cRec := doChunked("PROPFIND", "/api/v1/carddav/42/", propBody, map[string]string{"Depth": "0"})
	if cRec.Code != http.StatusMultiStatus {
		t.Fatalf("chunked collection PROPFIND = %d", cRec.Code)
	}
	if !strings.Contains(cRec.Body.String(), "<D:displayname>") || strings.Contains(cRec.Body.String(), "supported-report-set") {
		t.Fatalf("chunked collection PROPFIND ignored requested prop: %s", cRec.Body.String())
	}

	// 5. Empty collection PROPFIND with ContentLength = -1 falls back to allprop.
	allRec := doChunked("PROPFIND", "/api/v1/carddav/42/", "", map[string]string{"Depth": "0"})
	if allRec.Code != http.StatusMultiStatus || !strings.Contains(allRec.Body.String(), "supported-report-set") {
		t.Fatalf("empty chunked PROPFIND = %d %s", allRec.Code, allRec.Body.String())
	}
}

func TestSyncCollectionHonorsPropsAndNResults(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	t.Cleanup(srv.Close)

	cardNamed := func(fn string) string {
		return "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:" + fn + "\r\nEND:VCARD\r\n"
	}
	put1 := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/c1.vcf", cardNamed("Contact One"), nil) //nolint:bodyclose // closed via t.Cleanup
	loc1 := put1.Header.Get("Location")
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/c2.vcf", cardNamed("Contact Two"), nil)   //nolint:bodyclose // closed via t.Cleanup
	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/c3.vcf", cardNamed("Contact Three"), nil) //nolint:bodyclose // closed via t.Cleanup
	// Update c1 so its latest change id is newer than c2 and c3.
	authedRequest(t, srv, http.MethodPut, loc1, cardNamed("Contact One Updated"), map[string]string{"If-Match": "\"1\""}) //nolint:bodyclose // closed via t.Cleanup

	// 1. Requested <D:getetag/> only must omit address-data.
	etagOnly := `<D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/></D:prop></D:sync-collection>`
	resp := authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", etagOnly, nil) //nolint:bodyclose // closed via t.Cleanup
	raw := readAll(t, resp)
	if resp.StatusCode != http.StatusMultiStatus || !strings.Contains(raw, "<D:getetag>") || strings.Contains(raw, "address-data") || strings.Contains(raw, "BEGIN:VCARD") {
		t.Fatalf("getetag-only sync returned address-data: %s", raw)
	}

	// 2. Requested <C:address-data/> returns address-data.
	withData := `<D:sync-collection xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:carddav"><D:sync-token/><D:sync-level>1</D:sync-level><D:prop><D:getetag/><C:address-data/></D:prop></D:sync-collection>`
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", withData, nil) //nolint:bodyclose // closed via t.Cleanup
	raw = readAll(t, resp)
	if !strings.Contains(raw, "<C:address-data>") || !strings.Contains(raw, "Contact One Updated") {
		t.Fatalf("address-data sync missing card payload: %s", raw)
	}

	// 3. nresults=2 truncates 3 contacts, returns 507 number-of-matches-within-limits,
	//    and advances token so a follow-up sync delivers the remaining contact without skipping any.
	page1Req := `<D:sync-collection xmlns:D="DAV:"><D:sync-token/><D:sync-level>1</D:sync-level><D:limit><D:nresults>2</D:nresults></D:limit><D:prop><D:getetag/></D:prop></D:sync-collection>`
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", page1Req, nil) //nolint:bodyclose // closed via t.Cleanup
	page1 := readAll(t, resp)
	if resp.StatusCode != http.StatusMultiStatus {
		t.Fatalf("page1 status = %d", resp.StatusCode)
	}
	if strings.Count(page1, "200 OK") != 2 {
		t.Fatalf("page1 want 2 contact responses, got: %s", page1)
	}
	if !strings.Contains(page1, "507 Insufficient Storage") || !strings.Contains(page1, "<D:number-of-matches-within-limits/>") {
		t.Fatalf("page1 missing RFC 6578 507 truncation notice: %s", page1)
	}
	tok1 := tokenFrom(page1)
	if tok1 == "" {
		t.Fatalf("page1 missing sync-token: %s", page1)
	}

	page2Req := `<D:sync-collection xmlns:D="DAV:"><D:sync-token>` + tok1 + `</D:sync-token><D:sync-level>1</D:sync-level><D:limit><D:nresults>2</D:nresults></D:limit><D:prop><D:getetag/></D:prop></D:sync-collection>`
	resp = authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", page2Req, nil) //nolint:bodyclose // closed via t.Cleanup
	page2 := readAll(t, resp)
	if strings.Count(page2, "200 OK") != 1 || !strings.Contains(page2, loc1) {
		t.Fatalf("page2 want remaining updated contact %s, got: %s", loc1, page2)
	}
	if strings.Contains(page2, "507") {
		t.Fatalf("page2 should not be truncated: %s", page2)
	}
}

func TestPropfindPropnamePreservesNamespaces(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	t.Cleanup(srv.Close)

	authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/ada.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup
	body := `<D:propfind xmlns:D="DAV:"><D:propname/></D:propfind>`
	for _, target := range []string{"/api/v1/carddav/", "/api/v1/carddav/42/"} {
		resp := authedRequest(t, srv, "PROPFIND", target, body, map[string]string{"Depth": "1"}) //nolint:bodyclose // closed via t.Cleanup
		if resp.StatusCode != http.StatusMultiStatus {
			t.Fatalf("%s status = %d", target, resp.StatusCode)
		}
		raw := readAll(t, resp)
		dec := xml.NewDecoder(strings.NewReader(raw))
		inProp := false
		propCount := 0
		for {
			tok, err := dec.Token()
			if errors.Is(err, io.EOF) {
				break
			}
			if err != nil {
				t.Fatalf("%s invalid XML: %v\n%s", target, err, raw)
			}
			switch elem := tok.(type) {
			case xml.StartElement:
				if elem.Name.Local == "prop" && elem.Name.Space == "DAV:" {
					inProp = true
					continue
				}
				if inProp {
					propCount++
					if elem.Name.Space != "DAV:" && elem.Name.Space != "urn:ietf:params:xml:ns:carddav" {
						t.Fatalf("%s propname element %q lost namespace (got %q): %s", target, elem.Name.Local, elem.Name.Space, raw)
					}
				}
			case xml.EndElement:
				if elem.Name.Local == "prop" && elem.Name.Space == "DAV:" {
					inProp = false
				}
			}
		}
		if propCount == 0 {
			t.Fatalf("%s propname returned zero properties: %s", target, raw)
		}
	}
}

func TestIfMatchRejectsWeakETag(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	t.Cleanup(srv.Close)

	resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/new.vcf", sampleCard, nil) //nolint:bodyclose // closed via t.Cleanup
	location := resp.Header.Get("Location")

	// Weak ETag in If-Match must be rejected with 412 per RFC 9110 §13.1.1.
	resp = authedRequest(t, srv, http.MethodPut, location, sampleCard, map[string]string{"If-Match": `W/"1"`}) //nolint:bodyclose // closed via t.Cleanup
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("PUT If-Match weak ETag = %d, want 412", resp.StatusCode)
	}
	resp = authedRequest(t, srv, http.MethodDelete, location, "", map[string]string{"If-Match": `W/"1"`}) //nolint:bodyclose // closed via t.Cleanup
	if resp.StatusCode != http.StatusPreconditionFailed {
		t.Fatalf("DELETE If-Match weak ETag = %d, want 412", resp.StatusCode)
	}
	// A list containing a weak tag alongside a matching strong tag succeeds.
	resp = authedRequest(t, srv, http.MethodPut, location, sampleCard, map[string]string{"If-Match": `W/"1", "1"`}) //nolint:bodyclose // closed via t.Cleanup
	if resp.StatusCode != http.StatusNoContent {
		t.Fatalf("PUT If-Match mixed list with strong match = %d, want 204", resp.StatusCode)
	}
}

type mockCardFloorSource struct {
	floor   map[string]int64
	changes *[]store.MailboxChanges
}

func (m mockCardFloorSource) Floor(_ context.Context, _ trash.Owner, resourceType string) (int64, error) {
	return m.floor[resourceType], nil
}

func (m mockCardFloorSource) HasChanges(_ context.Context, _ trash.Owner, resourceType string, after, upTo int64) (bool, error) {
	for _, c := range *m.changes {
		if c.ResourceType == resourceType && c.ID > after && c.ID <= upTo {
			return true, nil
		}
	}
	return false, nil
}

func TestSyncCollectionNResultsBelowTrashFloorDoesNotLoop(t *testing.T) {
	f := newFakeStore()
	_, srv := newTestHandler(f, fakeSessions{valid: true})
	t.Cleanup(srv.Close)

	cardNamed := func(fn string) string {
		return "BEGIN:VCARD\r\nVERSION:3.0\r\nFN:" + fn + "\r\nEND:VCARD\r\n"
	}
	for _, name := range []string{"c1", "c2", "c3", "c4"} {
		resp := authedRequest(t, srv, http.MethodPut, "/api/v1/carddav/42/"+name+".vcf", cardNamed(name), nil) //nolint:bodyclose // closed via t.Cleanup
		if resp.StatusCode != http.StatusCreated {
			t.Fatalf("PUT %s = %d", name, resp.StatusCode)
		}
	}
	restore := trash.UseFloorSource(mockCardFloorSource{
		floor:   map[string]int64{trash.ResourceContact: 2},
		changes: &f.changes,
	})
	t.Cleanup(restore)

	syncPage := func(token string, n int) (int, string) {
		body := `<D:sync-collection xmlns:D="DAV:"><D:sync-token>` + token + `</D:sync-token><D:sync-level>1</D:sync-level><D:limit><D:nresults>` + string(rune('0'+n)) + `</D:nresults></D:limit><D:prop><D:getetag/></D:prop></D:sync-collection>`
		resp := authedRequest(t, srv, "REPORT", "/api/v1/carddav/42/", body, nil) //nolint:bodyclose // closed via readAll/t.Cleanup
		return resp.StatusCode, readAll(t, resp)
	}

	// Fresh sync with nresults=1 must advance cut past floor=2 so token is >= floor (no 403 loop).
	code1, page1 := syncPage("", 1)
	if code1 != http.StatusMultiStatus || strings.Count(page1, "200 OK") != 2 || !strings.Contains(page1, "507 Insufficient Storage") {
		t.Fatalf("page1 = %d %s", code1, page1)
	}
	tok1 := tokenFrom(page1)
	if tok1 != "urn:urmail:carddav:2" {
		t.Fatalf("page1 token = %q, want urn:urmail:carddav:2", tok1)
	}

	// Follow-up sync with tok1 must succeed (not 403 valid-sync-token) and deliver c3.
	code2, page2 := syncPage(tok1, 1)
	if code2 != http.StatusMultiStatus || strings.Count(page2, "200 OK") != 1 || !strings.Contains(page2, "507 Insufficient Storage") {
		t.Fatalf("page2 = %d %s", code2, page2)
	}
	tok2 := tokenFrom(page2)

	// Final page delivers c4 with no 507.
	code3, page3 := syncPage(tok2, 1)
	if code3 != http.StatusMultiStatus || strings.Count(page3, "200 OK") != 1 || strings.Contains(page3, "507") {
		t.Fatalf("page3 = %d %s", code3, page3)
	}
}
