package reconcile_test

import (
	"context"
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/bushixiucai/urmail/internal/mail/nsd"
	"github.com/bushixiucai/urmail/internal/reconcile"
	"github.com/bushixiucai/urmail/internal/testdb"
)

func TestPersistentZoneVersionsAreAtomicAndWrap(t *testing.T) {
	url := testdb.New(t)
	ctx := context.Background()
	admin, err := pgxpool.New(ctx, url)
	if err != nil {
		t.Fatal(err)
	}
	defer admin.Close()
	schema := fmt.Sprintf("dns_review_%d", time.Now().UnixNano())
	if _, err := admin.Exec(ctx, "CREATE SCHEMA "+schema); err != nil {
		t.Fatal(err)
	}
	defer func() { _, _ = admin.Exec(ctx, "DROP SCHEMA "+schema+" CASCADE") }()
	cfg, err := pgxpool.ParseConfig(url)
	if err != nil {
		t.Fatal(err)
	}
	cfg.ConnConfig.RuntimeParams["search_path"] = schema
	cfg.MaxConns = 20
	pool, err := pgxpool.NewWithConfig(ctx, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer pool.Close()
	if _, err := pool.Exec(ctx, `CREATE TABLE dns_zone_versions(domain text PRIMARY KEY,content_hash text NOT NULL,serial bigint NOT NULL CHECK(serial>=0 AND serial<4294967296),updated_at timestamptz NOT NULL DEFAULT now())`); err != nil {
		t.Fatal(err)
	}
	versions := &reconcile.VersionedStore{DB: pool}
	a := strings.Repeat("a", 64)
	b := strings.Repeat("b", 64)
	serial, err := versions.ReserveZoneSerial(ctx, "example.com", a, 2026102300)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	results := make(chan uint32, 20)
	errs := make(chan error, 20)
	for range 20 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s, err := versions.ReserveZoneSerial(ctx, "example.com", a, 1)
			results <- s
			errs <- err
		}()
	}
	wg.Wait()
	close(results)
	close(errs)
	for err := range errs {
		if err != nil {
			t.Fatal(err)
		}
	}
	for s := range results {
		if s != serial {
			t.Fatalf("unchanged concurrent content advanced serial %d != %d", s, serial)
		}
	}
	advanced, err := versions.ReserveZoneSerial(ctx, "example.com", b, 1)
	if err != nil || advanced != serial+1 {
		t.Fatalf("changed content did not advance: %d %v", advanced, err)
	}
	restored, err := versions.ReserveZoneSerial(ctx, "example.com", a, 1)
	if err != nil || restored != advanced+1 {
		t.Fatalf("rollback did not get new serial: %d %v", restored, err)
	}
	maximum, err := versions.ReserveZoneSerial(ctx, "wrap.example.com", a, 4294967294)
	if err != nil || maximum != 4294967295 {
		t.Fatalf("initial wrap boundary: %d %v", maximum, err)
	}
	wrapped, err := versions.ReserveZoneSerial(ctx, "wrap.example.com", b, 0)
	if err != nil || wrapped != 0 {
		t.Fatalf("RFC serial rollover: %d %v", wrapped, err)
	}
}

type fakeZoneVersionStore struct {
	mu      sync.Mutex
	entries map[string]struct {
		hash   string
		serial uint32
	}
}

func (f *fakeZoneVersionStore) ReserveZoneSerial(_ context.Context, domain, hash string, seed uint32) (uint32, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.entries == nil {
		f.entries = make(map[string]struct {
			hash   string
			serial uint32
		})
	}
	cur, ok := f.entries[domain]
	if ok && cur.hash == hash {
		return cur.serial, nil
	}
	next := seed + 1
	if ok {
		next = cur.serial + 1
	}
	f.entries[domain] = struct {
		hash   string
		serial uint32
	}{hash: hash, serial: next}
	return next, nil
}

func TestReserveDNSVersionsCrossDomainDMARCBumpsPrimarySOA(t *testing.T) {
	node := nsd.NodeConfig{
		ListenAddresses: []string{"127.0.0.1"},
		Hostname:        "mail.example.test",
		PrimaryDomain:   "example.com",
		PublicIPv4:      "192.0.2.10",
		Nameservers:     []string{"ns1.example.com"},
	}
	versions := &fakeZoneVersionStore{}
	ctx := context.Background()

	// 1. PrimaryDomain alone establishes initial SOA serial.
	snap1 := nsd.Snapshot{
		Zones: []nsd.Zone{
			{Domain: "example.com", Mode: "managed", Serial: 2026102300},
		},
	}
	if err := reconcile.ReserveDNSVersions(ctx, versions, node, &snap1); err != nil {
		t.Fatalf("ReserveDNSVersions(snap1): %v", err)
	}
	if snap1.Zones[0].Serial != 2026102301 {
		t.Fatalf("initial primary serial = %d, want 2026102301", snap1.Zones[0].Serial)
	}

	// 2. Adding a managed external zone adds customer.com._report._dmarc to
	// PrimaryDomain, which must change its content hash and advance its SOA.
	snap2 := nsd.Snapshot{
		Zones: []nsd.Zone{
			{Domain: "example.com", Mode: "managed", Serial: 2026102300},
			{Domain: "customer.com", Mode: "managed", Serial: 2026102300},
		},
	}
	if err := reconcile.ReserveDNSVersions(ctx, versions, node, &snap2); err != nil {
		t.Fatalf("ReserveDNSVersions(snap2): %v", err)
	}
	if snap2.Zones[0].Serial != 2026102302 {
		t.Fatalf("primary serial did not advance on new cross-domain DMARC authorization: got %d, want 2026102302", snap2.Zones[0].Serial)
	}
	if snap2.Zones[1].Serial != 2026102301 {
		t.Fatalf("customer serial = %d, want 2026102301", snap2.Zones[1].Serial)
	}

	// 3. Re-running with identical zones keeps both serials stable.
	snap2Repeat := nsd.Snapshot{
		Zones: []nsd.Zone{
			{Domain: "example.com", Mode: "managed", Serial: 2026102300},
			{Domain: "customer.com", Mode: "managed", Serial: 2026102300},
		},
	}
	if err := reconcile.ReserveDNSVersions(ctx, versions, node, &snap2Repeat); err != nil {
		t.Fatalf("ReserveDNSVersions(snap2Repeat): %v", err)
	}
	if snap2Repeat.Zones[0].Serial != 2026102302 || snap2Repeat.Zones[1].Serial != 2026102301 {
		t.Fatalf("unchanged snapshot unexpectedly bumped serials: primary=%d customer=%d", snap2Repeat.Zones[0].Serial, snap2Repeat.Zones[1].Serial)
	}

	// 4. Switching PrimaryDomain to delegated removes both the cross-domain
	// _report._dmarc authorization and customer.com's cross-domain rua=, so
	// both zones' SOA serials must advance.
	snap3 := nsd.Snapshot{
		Zones: []nsd.Zone{
			{Domain: "example.com", Mode: "delegated", Serial: 2026102300},
			{Domain: "customer.com", Mode: "managed", Serial: 2026102300},
		},
	}
	if err := reconcile.ReserveDNSVersions(ctx, versions, node, &snap3); err != nil {
		t.Fatalf("ReserveDNSVersions(snap3): %v", err)
	}
	if snap3.Zones[0].Serial != 2026102303 {
		t.Fatalf("primary serial did not advance when becoming delegated: got %d, want 2026102303", snap3.Zones[0].Serial)
	}
	if snap3.Zones[1].Serial != 2026102302 {
		t.Fatalf("customer serial did not advance when cross-domain rua fell back to same-domain: got %d, want 2026102302", snap3.Zones[1].Serial)
	}
}
