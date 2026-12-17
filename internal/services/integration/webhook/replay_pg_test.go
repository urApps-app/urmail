package webhook

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestPGReplayReceiptSurvivesDuplicateAndFailure(t *testing.T) {
	ctx := t.Context()
	dsn := testdb.New(t)
	testdb.MigrateTo(t, dsn, 286)
	pool, err := pgxpool.New(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer srv.Close()
	s := NewPGStore(pool)
	var ep, event int64
	if err := s.withTenantTx(ctx, 1, func(tx pgx.Tx) error {
		if err := tx.QueryRow(ctx, `INSERT INTO integration.webhook_endpoints(tenant_id,url,secret_encrypted) VALUES(1,$1,'fixture') RETURNING id`, srv.URL).Scan(&ep); err != nil {
			return err
		}
		return tx.QueryRow(ctx, `INSERT INTO integration.outbox_events(tenant_id,event_type,payload) VALUES(1,'fixture','{}') RETURNING id`).Scan(&event)
	}); err != nil {
		t.Fatal(err)
	}
	id, err := s.CreateDelivery(ctx, Delivery{TenantID: 1, EndpointID: ep, EventID: event, EventType: "fixture", Status: StatusFailed})
	if err != nil {
		t.Fatal(err)
	}
	d, err := NewDispatcher(s, Config{Guard: mustLoopbackGuard(), SecretDecryptor: func(context.Context, string) ([]byte, error) { return []byte("fixture"), nil }})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.ReplayOnce(ctx, 1, id, ep+1, "op"); !errors.Is(err, ErrReplayConflict) {
		t.Fatal("endpoint mismatch", err)
	}
	if _, err := d.ReplayReceipt(ctx, 1, id, ep, "op"); !errors.Is(err, ErrDeliveryNotFound) {
		t.Fatal("lookup created a delivery", err)
	}
	var ids [8]int64
	var wg sync.WaitGroup
	for i := range ids {
		wg.Add(1)
		go func() {
			defer wg.Done()
			n, err := d.ReplayOnce(ctx, 1, id, ep, "op")
			if n == 0 {
				t.Errorf("missing receipt: %v", err)
			}
			ids[i] = n
		}()
	}
	wg.Wait()
	receipt, err := d.ReplayReceipt(ctx, 1, id, ep, "op")
	if err != nil || receipt == 0 || hits.Load() != 1 {
		t.Fatalf("receipt=%d attempts=%d err=%v", receipt, hits.Load(), err)
	}
	for _, n := range ids {
		if n != receipt {
			t.Fatal("duplicate receipt", n)
		}
	}
	list, _, _, err := d.ListDeliveries(ctx, 1, ep, "", 10)
	if err != nil || len(list) != 2 || list[0].ReplayOf != id || list[0].Status != StatusFailed || list[0].NextRetryAt == nil {
		t.Fatalf("lost failure or retry: %+v %v", list, err)
	}
	if _, err := d.ReplayOnce(ctx, 1, receipt, ep, "op"); !errors.Is(err, ErrReplayConflict) {
		t.Fatal("cross-target key reuse", err)
	}
	if _, err := d.ReplayReceipt(ctx, 2, id, ep, "op"); !errors.Is(err, ErrDeliveryNotFound) {
		t.Fatal("cross-tenant lookup", err)
	}
}
