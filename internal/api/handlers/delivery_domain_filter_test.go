package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/agentd"
	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

type fakeDomainCatalog struct {
	byID map[int64]store.GetDomainByIDRow
	list []store.ListDomainsByTenantRow
}

func (f fakeDomainCatalog) GetDomainByID(_ context.Context, arg store.GetDomainByIDParams) (store.GetDomainByIDRow, error) {
	row, ok := f.byID[arg.ID]
	if !ok {
		return store.GetDomainByIDRow{}, pgx.ErrNoRows
	}
	return row, nil
}

func (f fakeDomainCatalog) ListDomainsByTenant(context.Context, int64) ([]store.ListDomainsByTenantRow, error) {
	return f.list, nil
}

type countingDeliveryStore struct {
	unfilteredCalls int
	scopedFQDNs     []string
	unfiltered      []store.TenantDeliveryOutcomeCountsRow
	scoped          []store.TenantDeliveryOutcomeCountsForDomainsRow
}

func (s *countingDeliveryStore) TenantDeliveryOutcomeCounts(context.Context, store.TenantDeliveryOutcomeCountsParams) ([]store.TenantDeliveryOutcomeCountsRow, error) {
	s.unfilteredCalls++
	return s.unfiltered, nil
}

func (s *countingDeliveryStore) TenantDeliveryOutcomeCountsForDomains(_ context.Context, arg store.TenantDeliveryOutcomeCountsForDomainsParams) ([]store.TenantDeliveryOutcomeCountsForDomainsRow, error) {
	s.scopedFQDNs = append([]string(nil), arg.DomainFqdns...)
	return s.scoped, nil
}

type denyQueue struct{}

func (denyQueue) QueueSnapshot(context.Context) (agentd.QueueSnapshot, error) {
	return agentd.QueueSnapshot{}, errors.New("queue must not be read")
}

func domainDeliveryContext(method, target string, access *middleware.AdminAccess) (*gin.Context, *httptest.ResponseRecorder) {
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequestWithContext(context.Background(), method, target, nil)
	c.Set(middleware.ContextTenantID, int64(1))
	if access != nil {
		c.Set(middleware.ContextAdminAccess, access)
	}
	return c, w
}

func TestDeliveryHealthDomainIDValidationAndScope(t *testing.T) {
	catalog := fakeDomainCatalog{byID: map[int64]store.GetDomainByIDRow{
		7: {ID: 7, TenantID: 1, Fqdn: "First.Example"},
	}}
	cases := []struct {
		name   string
		target string
		access *middleware.AdminAccess
		want   int
	}{
		{name: "invalid", target: "/api/v1/mail/health?domain_id=nope", access: &middleware.AdminAccess{IsSuperAdmin: true}, want: http.StatusBadRequest},
		{name: "out of scope", target: "/api/v1/mail/health?domain_id=7", access: &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{9}}, want: http.StatusForbidden},
		{name: "missing", target: "/api/v1/mail/health?domain_id=99", access: &middleware.AdminAccess{IsSuperAdmin: true}, want: http.StatusNotFound},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			storeFake := &countingDeliveryStore{}
			h := &DeliveryHandler{Store: storeFake, domainLookup: catalog}
			c, w := domainDeliveryContext(http.MethodGet, tc.target, tc.access)
			h.Health(c)
			if w.Code != tc.want {
				t.Fatalf("status %d, want %d body %s", w.Code, tc.want, w.Body.String())
			}
			if storeFake.unfilteredCalls != 0 || storeFake.scopedFQDNs != nil {
				t.Fatalf("health query ran before the domain check: %+v", storeFake)
			}
		})
	}
}

func TestDeliveryHealthDomainFilterUsesEnvelopeDomains(t *testing.T) {
	catalog := fakeDomainCatalog{
		byID: map[int64]store.GetDomainByIDRow{7: {ID: 7, TenantID: 1, Fqdn: "First.Example"}},
		list: []store.ListDomainsByTenantRow{{ID: 7, Fqdn: "first.example"}, {ID: 9, Fqdn: "other.example"}},
	}
	storeFake := &countingDeliveryStore{scoped: []store.TenantDeliveryOutcomeCountsForDomainsRow{{Status: "sent", Count: 2}}}
	h := &DeliveryHandler{Store: storeFake, domainLookup: catalog}
	c, w := domainDeliveryContext(http.MethodGet, "/api/v1/mail/health?domain_id=7", &middleware.AdminAccess{IsSuperAdmin: true})
	h.Health(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d body %s", w.Code, w.Body.String())
	}
	if storeFake.unfilteredCalls != 0 {
		t.Fatal("explicit domain_id used the unfiltered health query")
	}
	if len(storeFake.scopedFQDNs) != 1 || storeFake.scopedFQDNs[0] != "first.example" {
		t.Fatalf("fqdns %+v", storeFake.scopedFQDNs)
	}

	selected := &countingDeliveryStore{}
	h.Store = selected
	c, w = domainDeliveryContext(http.MethodGet, "/api/v1/mail/health", &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{7}})
	h.Health(c)
	if w.Code != http.StatusOK {
		t.Fatalf("selected status %d body %s", w.Code, w.Body.String())
	}
	if len(selected.scopedFQDNs) != 1 || selected.scopedFQDNs[0] != "first.example" {
		t.Fatalf("selected fqdns %+v", selected.scopedFQDNs)
	}

	open := &countingDeliveryStore{unfiltered: []store.TenantDeliveryOutcomeCountsRow{{Status: "sent", Count: 4}}}
	h.Store = open
	c, w = domainDeliveryContext(http.MethodGet, "/api/v1/mail/health", &middleware.AdminAccess{IsSuperAdmin: true})
	h.Health(c)
	if w.Code != http.StatusOK || open.unfilteredCalls != 1 || open.scopedFQDNs != nil {
		t.Fatalf("all-scope health status %d calls %d scoped %+v", w.Code, open.unfilteredCalls, open.scopedFQDNs)
	}
}

func TestFilterQueueByFQDNMatchesEnvelopeAndForwardRecipient(t *testing.T) {
	entries := []agentd.QueueEntry{
		{QueueID: "sender", Sender: "a@first.example", Recipients: []agentd.QueueRecipient{{Address: "out@elsewhere.test"}}},
		{QueueID: "envelope", Sender: "out@elsewhere.test", Recipients: []agentd.QueueRecipient{{Address: "b@first.example"}}},
		{QueueID: "forward", Sender: "a@first.example", Recipients: []agentd.QueueRecipient{{Address: "c@forward.example"}}},
		{QueueID: "other", Sender: "x@other.example", Recipients: []agentd.QueueRecipient{{Address: "y@other.example"}}},
	}
	assertQueueIDs(t, filterQueueByFQDN(entries, "first.example"), []string{"sender", "envelope", "forward"})
	assertQueueIDs(t, filterQueueByFQDN(entries, "forward.example"), []string{"forward"})
	assertQueueIDs(t, filterQueueByFQDN(entries, "other.example"), []string{"other"})
}

func TestQueueDomainIDFiltersSuperadminAndRejectsOutOfScope(t *testing.T) {
	entries := []agentd.QueueEntry{
		{QueueID: "local", Sender: "a@first.example", Recipients: []agentd.QueueRecipient{{Address: "b@first.example"}}},
		{QueueID: "away", Sender: "x@other.example", Recipients: []agentd.QueueRecipient{{Address: "y@other.example"}}},
	}
	h := &DeliveryHandler{
		Queue: fixedQueueReader{Snapshot: agentd.QueueSnapshot{Entries: entries}},
		domainLookup: fakeDomainCatalog{byID: map[int64]store.GetDomainByIDRow{
			7: {ID: 7, TenantID: 1, Fqdn: "first.example"},
		}},
	}
	c, w := domainDeliveryContext(http.MethodGet, "/api/v1/mail/queue?domain_id=7", &middleware.AdminAccess{IsSuperAdmin: true})
	h.QueueForTenant(c)
	if w.Code != http.StatusOK {
		t.Fatalf("status %d body %s", w.Code, w.Body.String())
	}
	var snapshot agentd.QueueSnapshot
	if err := json.Unmarshal(w.Body.Bytes(), &snapshot); err != nil {
		t.Fatal(err)
	}
	assertQueueIDs(t, snapshot.Entries, []string{"local"})

	denied := &DeliveryHandler{Queue: denyQueue{}, domainLookup: h.domainLookup}
	c, w = domainDeliveryContext(http.MethodGet, "/api/v1/mail/queue?domain_id=7", &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{9}})
	denied.QueueForTenant(c)
	if w.Code != http.StatusForbidden {
		t.Fatalf("out of scope status %d body %s", w.Code, w.Body.String())
	}
}

func assertQueueIDs(t *testing.T, entries []agentd.QueueEntry, want []string) {
	t.Helper()
	if len(entries) != len(want) {
		t.Fatalf("len %d want %d (%v)", len(entries), len(want), queueIDs(entries))
	}
	for i, id := range want {
		if entries[i].QueueID != id {
			t.Fatalf("entry %d %q want %q", i, entries[i].QueueID, id)
		}
	}
}

func queueIDs(entries []agentd.QueueEntry) []string {
	out := make([]string, len(entries))
	for i, entry := range entries {
		out[i] = entry.QueueID
	}
	return out
}
