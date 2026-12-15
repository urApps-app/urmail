package collections

import (
	"context"
	"errors"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"

	dc "github.com/bushixiucai/urmail/internal/domain/collections"
)

type fakeTx struct {
	pgx.Tx
	execs      []string
	failOnRole error
	rolledBack bool
}

func (f *fakeTx) Exec(_ context.Context, sql string, _ ...any) (pgconn.CommandTag, error) {
	f.execs = append(f.execs, sql)
	if f.failOnRole != nil && strings.Contains(sql, "SET LOCAL ROLE urmail_app") {
		return pgconn.CommandTag{}, f.failOnRole
	}
	return pgconn.CommandTag{}, nil
}

func (f *fakeTx) Rollback(_ context.Context) error {
	f.rolledBack = true
	return nil
}

type fakePool struct {
	begins     int
	failOnRole error
	lastTx     *fakeTx
}

func (p *fakePool) Begin(_ context.Context) (pgx.Tx, error) {
	p.begins++
	tx := &fakeTx{failOnRole: p.failOnRole}
	p.lastTx = tx
	return tx, nil
}

func TestWithMemberPoolRoutesMemberAndPlatformTransactions(t *testing.T) {
	platformPool := &fakePool{}
	memberPool := &fakePool{}
	svc := NewService(platformPool, WithMemberPool(memberPool))

	tx, err := svc.scopedMemberTx(context.Background(), 1, 42, memberStatementTimeout)
	if err != nil {
		t.Fatalf("scopedMemberTx failed: %v", err)
	}
	if tx != memberPool.lastTx {
		t.Fatalf("scopedMemberTx did not return transaction from memberPool")
	}
	if memberPool.begins != 1 || platformPool.begins != 0 {
		t.Fatalf("begin counts = (member=%d, platform=%d), want (1, 0)", memberPool.begins, platformPool.begins)
	}
	if len(memberPool.lastTx.execs) != 2 || !strings.Contains(memberPool.lastTx.execs[1], "SET LOCAL ROLE urmail_app") {
		t.Fatalf("unexpected member tx execs: %v", memberPool.lastTx.execs)
	}

	ptx, err := svc.platformTx(context.Background())
	if err != nil {
		t.Fatalf("platformTx failed: %v", err)
	}
	if ptx != platformPool.lastTx {
		t.Fatalf("platformTx did not return transaction from platformPool")
	}
	if memberPool.begins != 1 || platformPool.begins != 1 {
		t.Fatalf("begin counts after platformTx = (member=%d, platform=%d), want (1, 1)", memberPool.begins, platformPool.begins)
	}
}

func TestScopedMemberTxFallsBackToPrimaryPoolWhenMemberPoolUnset(t *testing.T) {
	primaryPool := &fakePool{}
	svc := NewService(primaryPool)

	tx, err := svc.scopedMemberTx(context.Background(), 1, 7, memberStatementTimeout)
	if err != nil {
		t.Fatalf("scopedMemberTx fallback failed: %v", err)
	}
	if tx != primaryPool.lastTx || primaryPool.begins != 1 {
		t.Fatalf("expected fallback to primary pool, begins=%d", primaryPool.begins)
	}
}

func TestScopedMemberTxFailsClosedWhenSetLocalRoleFails(t *testing.T) {
	memberPool := &fakePool{
		failOnRole: &pgconn.PgError{Code: "42501", Message: `permission denied to set role "urmail_app"`},
	}
	svc := NewService(&fakePool{}, WithMemberPool(memberPool))

	_, err := svc.scopedMemberTx(context.Background(), 1, 9, memberStatementTimeout)
	if err == nil {
		t.Fatal("expected error when SET LOCAL ROLE fails")
	}
	var ce *dc.Error
	if !errors.As(err, &ce) || ce.Code != dc.CodeUnavailable {
		t.Fatalf("err = %v, want CodeUnavailable", err)
	}
	if memberPool.lastTx == nil || !memberPool.lastTx.rolledBack {
		t.Fatal("expected transaction rollback when SET LOCAL ROLE fails")
	}
}
