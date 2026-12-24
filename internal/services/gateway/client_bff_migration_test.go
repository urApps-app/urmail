package gateway

import (
	"errors"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestClientBFFDirectoryVersionUpgradePG(t *testing.T) {
	ctx := t.Context()
	dsn := testdb.New(t)
	testdb.MigrateTo(t, dsn, 282)
	testdb.MigrateTo(t, dsn, 286)
	testdb.MigrateTo(t, dsn, 282)
	testdb.MigrateTo(t, dsn, 286)

	app, err := db.OpenApp(ctx, dsn)
	if err != nil {
		t.Fatal(err)
	}
	defer app.Close()
	backend := &PGClientSyncBackend{pool: app.Pool}
	check := func(tenant, want int64) {
		t.Helper()
		if got, err := backend.fetchDirectoryVersion(ctx, tenant); err != nil || got != want {
			t.Fatalf("tenant %d: directory version = %d, want %d, err = %v", tenant, got, want, err)
		}
	}
	bump := func(tenant int64) {
		t.Helper()
		tx, err := app.TenantTx(ctx, tenant)
		if err != nil {
			t.Fatal(err)
		}
		defer func() { _ = tx.Rollback(ctx) }()
		if _, err := tx.Exec(ctx, "SELECT identity.bump_directory_state($1)", tenant); err != nil {
			t.Fatal(err)
		}
		if err := tx.Commit(ctx); err != nil {
			t.Fatal(err)
		}
	}

	check(1, 1)
	check(27, 1)
	bump(1)
	check(1, 2)
	check(27, 1)
	bump(27)
	bump(27)
	check(1, 2)
	check(27, 3)

	tx, err := app.TenantTx(ctx, 27)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var visible int
	if err := tx.QueryRow(ctx, "SELECT count(*) FROM identity.directory_state").Scan(&visible); err != nil || visible != 1 {
		t.Fatalf("visible directory state rows = %d, want 1, err = %v", visible, err)
	}
	var denied *pgconn.PgError
	if _, err := tx.Exec(ctx, "SELECT identity.bump_directory_state(1)"); !errors.As(err, &denied) || denied.Code != "42501" {
		t.Fatalf("cross-tenant directory update: want insufficient privilege, got %v", err)
	}
}
