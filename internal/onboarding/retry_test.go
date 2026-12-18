package onboarding

import (
	"context"
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/bushixiucai/urmail/internal/store"
)

func TestOnboardingRetryGuardsAndHistory(t *testing.T) {
	f := newFixture(t)
	ctx := context.Background()
	exec := func(statement string) {
		t.Helper()
		if _, err := f.p.Exec(ctx, statement, f.domain); err != nil {
			t.Fatal(err)
		}
	}
	read := func() (store.GetDomainOnboardingSnapshotRow, []store.OnboardingTasks) {
		t.Helper()
		tx, err := f.a.UserTx(ctx, f.tenant, f.user)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		q := store.New(tx)
		snapshot, err := q.GetDomainOnboardingSnapshot(ctx, store.GetDomainOnboardingSnapshotParams{TenantID: f.tenant, ID: f.domain})
		if err != nil {
			t.Fatal(err)
		}
		jobs, err := q.ListOnboardingTasksByDomain(ctx, store.ListOnboardingTasksByDomainParams{TenantID: f.tenant, DomainID: f.domain})
		if err != nil {
			t.Fatal(err)
		}
		return snapshot, jobs
	}
	submit := func(intent, version string) error {
		tx, err := f.a.UserTx(ctx, f.tenant, f.user)
		if err != nil {
			return err
		}
		defer func() { _ = tx.Rollback(ctx) }()
		err = store.New(tx).RequestOnboardingRetry(ctx, store.RequestOnboardingRetryParams{
			TenantID: f.tenant, DomainID: f.domain, Intent: intent, ExpectedVersion: version,
		})
		if err != nil {
			return err
		}
		return tx.Commit(ctx)
	}
	rejected := func(err error, code string) {
		t.Helper()
		var pg *pgconn.PgError
		if !errors.As(err, &pg) || pg.Message != code {
			t.Fatalf("expected %s, got %v", code, err)
		}
	}
	const stale = "ONBOARDING_RETRY_STALE"
	exec("UPDATE domains SET provisioning_state='ready' WHERE id=$1")
	ready, _ := read()
	rejected(submit("retry", ready.RetryVersion), stale)
	rejected(submit("reconfigure", ""), stale)
	if err := submit("reconfigure", ready.RetryVersion); err != nil {
		t.Fatal(err)
	}
	rejected(submit("reconfigure", ready.RetryVersion), stale)
	pending, jobs := read()
	if pending.ProvisioningState != "pending" || len(jobs) != 1 {
		t.Fatalf("unexpected retry: %+v %+v", pending, jobs)
	}
	rejected(submit("reconfigure", pending.RetryVersion), stale)
	exec("UPDATE onboarding_tasks SET status='failed',last_error_code='ONBOARDING_RETRIES_EXHAUSTED' WHERE domain_id=$1")
	rejected(submit("retry", pending.RetryVersion), stale)
	failed, _ := read()

	results := make(chan error, 2)
	for range 2 {
		go func() { results <- submit("retry", failed.RetryVersion) }()
	}
	first, second := <-results, <-results
	if first != nil {
		first, second = second, first
	}
	if first != nil {
		t.Fatalf("no successful retry: %v, %v", first, second)
	}
	rejected(second, stale)

	next, jobs := read()
	if len(jobs) != 2 || jobs[0].Status != "pending" || jobs[1].SupersededByTaskID.Int64 != jobs[0].ID ||
		jobs[1].PreviousErrorCode.String != "ONBOARDING_RETRIES_EXHAUSTED" || jobs[1].LastErrorCode.String != "SUPERSEDED_BY_EXPLICIT_RETRY" {
		t.Fatalf("unexpected history: %+v", jobs)
	}
	if err := submit("retry", next.RetryVersion); err != nil {
		t.Fatal(err)
	}
	_, history := read()
	if len(history) != 3 || history[2] != jobs[1] || history[1].SupersededByTaskID.Int64 != history[0].ID {
		t.Fatalf("replaced historical retry: %+v", history)
	}
	exec("UPDATE onboarding_tasks SET status='blocked', last_error='RESTORE_RECONCILIATION_REQUIRED' WHERE domain_id=$1 AND status='pending'")
	blocked, _ := read()
	rejected(submit("retry", blocked.RetryVersion), "RESTORE_DNS_RECONCILIATION_REQUIRED")
	exec("UPDATE domains SET status='disabled' WHERE id=$1")
	disabled, _ := read()
	rejected(submit("retry", disabled.RetryVersion), "ONBOARDING_RETRY_INVALID")
}
