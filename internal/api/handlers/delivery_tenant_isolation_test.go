package handlers

import (
	"bytes"
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	"github.com/bushixiucai/urmail/internal/agentd"
	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/store"
)

// deliveryTenantDBTX fakes only the tenant/domain and queue-ownership lookups
// used by the queue scope checks. Domain listing respects tenant_id so a
// DomainScopeAll admin only ever sees its own tenant's domains.
type deliveryTenantDBTX struct {
	domains        map[int64][]store.ListDomainsByTenantRow
	owners         map[string]int64
	mailboxTenants map[string]int64
}

func (db *deliveryTenantDBTX) Exec(context.Context, string, ...any) (pgconn.CommandTag, error) {
	return pgconn.CommandTag{}, errors.New("unexpected Exec")
}

func (db *deliveryTenantDBTX) Query(_ context.Context, sql string, args ...any) (pgx.Rows, error) {
	if strings.Contains(sql, "ListDomainsByTenant") {
		tenantID, _ := args[0].(int64)
		rows := make([][]any, 0, len(db.domains[tenantID]))
		for _, d := range db.domains[tenantID] {
			rows = append(rows, []any{
				d.ID, d.TenantID, d.Fqdn, d.Mode, d.Status, d.DnsProvider, d.ProviderRef,
				d.VerificationToken, d.VerifiedAt, d.MxHost, d.TlsMode, d.DkimSelector,
				d.DkimPrivateKey, d.CreatedAt, d.VerificationIssuedAt, d.VerificationExpiresAt,
				d.ProvisioningState, d.DnsExplicit,
			})
		}
		return &fakePGXRows{rows: rows}, nil
	}
	return &fakePGXRows{}, nil
}

func (db *deliveryTenantDBTX) QueryRow(_ context.Context, sql string, args ...any) pgx.Row {
	switch {
	case strings.Contains(sql, "PlatformQueueAuthenticatedTenant"):
		if len(args) >= 3 {
			if queueID, ok := args[2].(string); ok {
				if tenantID, ok := db.owners[queueID]; ok {
					return deliveryIntRow{value: tenantID}
				}
			}
		}
		return deliveryIntRow{err: pgx.ErrNoRows}
	case strings.Contains(sql, "PlatformResolveDeliveryMailboxTenant"):
		if len(args) >= 1 {
			if address, ok := args[0].(string); ok {
				if tenantID, ok := db.mailboxTenants[address]; ok {
					return deliveryIntRow{value: tenantID}
				}
			}
		}
		return deliveryIntRow{err: pgx.ErrNoRows}
	default:
		return deliveryIntRow{err: pgx.ErrNoRows}
	}
}

type deliveryIntRow struct {
	value int64
	err   error
}

func (r deliveryIntRow) Scan(dest ...any) error {
	if r.err != nil {
		return r.err
	}
	if len(dest) != 1 {
		return errors.New("unexpected scan destination count")
	}
	target, ok := dest[0].(*int64)
	if !ok {
		return errors.New("unexpected scan destination type")
	}
	*target = r.value
	return nil
}

func newDeliveryTenantFixture() (*DeliveryHandler, *stubQueueController, *deliveryTenantDBTX) {
	snap := agentd.QueueSnapshot{Entries: []agentd.QueueEntry{
		{QueueID: "Q_ALLOW", Sender: "user@allowed.test", Recipients: []agentd.QueueRecipient{{Address: "rcpt@allowed.test"}}},
		{QueueID: "Q_FOREIGN", Sender: "user@foreign.test", Recipients: []agentd.QueueRecipient{{Address: "rcpt@foreign.test"}}},
	}}
	ctrl := &stubQueueController{snap: snap}
	db := &deliveryTenantDBTX{
		domains: map[int64][]store.ListDomainsByTenantRow{
			1: {{ID: 10, TenantID: 1, Fqdn: "allowed.test"}},
			2: {{ID: 20, TenantID: 2, Fqdn: "foreign.test"}},
		},
		owners: map[string]int64{"Q_FOREIGN": 2},
		mailboxTenants: map[string]int64{
			"rcpt@allowed.test": 1,
			"rcpt@foreign.test": 2,
		},
	}
	h := &DeliveryHandler{Queue: ctrl, Platform: store.New(db), Stream: "node"}
	return h, ctrl, db
}

func deliveryQueueContext(t *testing.T, tenantID int64, access *middleware.AdminAccess, method, target, queueID, body string) (*gin.Context, *httptest.ResponseRecorder) {
	t.Helper()
	gin.SetMode(gin.TestMode)
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	c.Request = httptest.NewRequestWithContext(t.Context(), method, target, bytes.NewReader([]byte(body)))
	c.Set(middleware.ContextTenantID, tenantID)
	if access != nil {
		c.Set(middleware.ContextAdminAccess, access)
	}
	if queueID != "" {
		c.Params = gin.Params{{Key: "queue_id", Value: queueID}}
	}
	return c, w
}

func TestQueueActionsEnforceTenantOwnershipForAllDomainScopeAdmins(t *testing.T) {
	allScope := func(tenantUserID int64) *middleware.AdminAccess {
		return &middleware.AdminAccess{
			UserID:       tenantUserID,
			IsSuperAdmin: false,
			DomainScope:  rbac.DomainScopeAll,
			Permissions:  []string{rbac.PermDeliveryManage},
		}
	}

	t.Run("all-domain tenant admin cannot flush the unscoped queue", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		c, w := deliveryQueueContext(t, 1, allScope(5), http.MethodPost, "/api/v1/mail/queue/flush", "", ``)
		h.FlushQueue(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("unscoped flush status = %d body=%s, want 403", w.Code, w.Body.String())
		}
		if len(ctrl.flushedIDs) != 0 {
			t.Fatalf("unscoped flush reached the controller: %v", ctrl.flushedIDs)
		}
	})

	t.Run("all-domain tenant admin cannot flush or delete another tenant's entry", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		c, w := deliveryQueueContext(t, 1, allScope(5), http.MethodPost, "/api/v1/mail/queue/flush", "", `{"queue_id":"Q_FOREIGN"}`)
		h.FlushQueue(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("foreign flush status = %d body=%s, want 403", w.Code, w.Body.String())
		}
		if len(ctrl.flushedIDs) != 0 {
			t.Fatalf("foreign flush reached the controller: %v", ctrl.flushedIDs)
		}

		c, w = deliveryQueueContext(t, 1, allScope(5), http.MethodDelete, "/api/v1/mail/queue/Q_FOREIGN", "Q_FOREIGN", "")
		h.DeleteQueueEntry(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("foreign delete status = %d body=%s, want 403", w.Code, w.Body.String())
		}
		if len(ctrl.deletedIDs) != 0 {
			t.Fatalf("foreign delete reached the controller: %v", ctrl.deletedIDs)
		}
	})

	t.Run("all-domain tenant admin can act on own tenant's entry", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		c, w := deliveryQueueContext(t, 1, allScope(5), http.MethodPost, "/api/v1/mail/queue/flush", "", `{"queue_id":"Q_ALLOW"}`)
		h.FlushQueue(c)
		if w.Code != http.StatusOK {
			t.Fatalf("own flush status = %d body=%s, want 200", w.Code, w.Body.String())
		}
		c, w = deliveryQueueContext(t, 1, allScope(5), http.MethodDelete, "/api/v1/mail/queue/Q_ALLOW", "Q_ALLOW", "")
		h.DeleteQueueEntry(c)
		if w.Code != http.StatusOK {
			t.Fatalf("own delete status = %d body=%s, want 200", w.Code, w.Body.String())
		}
		if len(ctrl.flushedIDs) != 1 || ctrl.flushedIDs[0] != "Q_ALLOW" {
			t.Fatalf("own flush reached controller with %v", ctrl.flushedIDs)
		}
		if len(ctrl.deletedIDs) != 1 || ctrl.deletedIDs[0] != "Q_ALLOW" {
			t.Fatalf("own delete reached controller with %v", ctrl.deletedIDs)
		}
	})

	t.Run("a tenant admin cannot act on entries from the other tenant", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		c, w := deliveryQueueContext(t, 2, allScope(6), http.MethodPost, "/api/v1/mail/queue/flush", "", `{"queue_id":"Q_ALLOW"}`)
		h.FlushQueue(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("tenant 2 foreign flush status = %d, want 403", w.Code)
		}
		c, w = deliveryQueueContext(t, 2, allScope(6), http.MethodDelete, "/api/v1/mail/queue/Q_ALLOW", "Q_ALLOW", "")
		h.DeleteQueueEntry(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("tenant 2 foreign delete status = %d, want 403", w.Code)
		}
		if len(ctrl.flushedIDs) != 0 || len(ctrl.deletedIDs) != 0 {
			t.Fatalf("cross-tenant tenant-2 actions reached controller: flush=%v delete=%v", ctrl.flushedIDs, ctrl.deletedIDs)
		}
	})

	t.Run("missing admin access is treated as non-superadmin", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		c, w := deliveryQueueContext(t, 1, nil, http.MethodPost, "/api/v1/mail/queue/flush", "", `{"queue_id":"Q_ALLOW"}`)
		h.FlushQueue(c)
		if w.Code != http.StatusOK {
			t.Fatalf("nil access own-tenant flush status = %d body=%s, want 200", w.Code, w.Body.String())
		}
		c, w = deliveryQueueContext(t, 1, nil, http.MethodPost, "/api/v1/mail/queue/flush", "", `{"queue_id":"Q_FOREIGN"}`)
		h.FlushQueue(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("nil access foreign flush status = %d, want 403", w.Code)
		}
		c, w = deliveryQueueContext(t, 1, nil, http.MethodPost, "/api/v1/mail/queue/flush", "", ``)
		h.FlushQueue(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("nil access unscoped flush status = %d, want 403", w.Code)
		}
		c, w = deliveryQueueContext(t, 1, nil, http.MethodDelete, "/api/v1/mail/queue/Q_FOREIGN", "Q_FOREIGN", "")
		h.DeleteQueueEntry(c)
		if w.Code != http.StatusForbidden {
			t.Fatalf("nil access foreign delete status = %d, want 403", w.Code)
		}
		if len(ctrl.flushedIDs) != 1 || ctrl.flushedIDs[0] != "Q_ALLOW" {
			t.Fatalf("nil access flush ids = %v", ctrl.flushedIDs)
		}
		if len(ctrl.deletedIDs) != 0 {
			t.Fatalf("nil access delete ids = %v", ctrl.deletedIDs)
		}
	})

	t.Run("superadmin retains unscoped queue actions", func(t *testing.T) {
		h, ctrl, _ := newDeliveryTenantFixture()
		super := &middleware.AdminAccess{UserID: 1, IsSuperAdmin: true, DomainScope: rbac.DomainScopeAll}
		c, w := deliveryQueueContext(t, 1, super, http.MethodPost, "/api/v1/mail/queue/flush", "", ``)
		h.FlushQueue(c)
		if w.Code != http.StatusOK {
			t.Fatalf("superadmin flush all status = %d body=%s", w.Code, w.Body.String())
		}
		c, w = deliveryQueueContext(t, 1, super, http.MethodDelete, "/api/v1/mail/queue/Q_FOREIGN", "Q_FOREIGN", "")
		h.DeleteQueueEntry(c)
		if w.Code != http.StatusOK {
			t.Fatalf("superadmin delete foreign status = %d body=%s", w.Code, w.Body.String())
		}
		if len(ctrl.flushedIDs) != 1 || ctrl.flushedIDs[0] != "" {
			t.Fatalf("superadmin flush ids = %v", ctrl.flushedIDs)
		}
		if len(ctrl.deletedIDs) != 1 || ctrl.deletedIDs[0] != "Q_FOREIGN" {
			t.Fatalf("superadmin delete ids = %v", ctrl.deletedIDs)
		}
	})
}
