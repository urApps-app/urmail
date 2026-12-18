package catalog

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"testing"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func TestAutomaticSelectionFiltersBeforeRanking(t *testing.T) {
	core := contracts.CurrentCoreContracts("2.14.1")
	approved := contracts.PermissionSnapshot{Scopes: []string{"mail:read"}}
	inst := InstalledSummary{ID: "demo", Version: "4.5.0", SourceID: 3, Publisher: "p", Permissions: &approved}
	item := CatalogItem{ID: inst.ID, Publisher: "p", Kind: KindPlugin}
	for _, v := range []string{"6.0.0", "5.0.0", "4.9.0", "4.8.0", "4.7.0", "4.6.0", "4.5.1", "4.10.0-rc.1"} {
		perms := approved
		rel := ReleaseEntry{Version: v, ManifestSchema: 5, Status: "available", Snapshot: &perms, Compatibility: &CatalogCompatibility{HostABI: "^3.0.0", CoreSDK: "^3.0.0", UrmailVersion: ">=2.0.0"}}
		switch v {
		case "6.0.0":
			rel.Status = "quarantined"
		case "4.9.0":
			rel.RequiresManualAction = true
		case "4.8.0":
			perms.Scopes = []string{"mail:send"}
		case "4.7.0":
			rel.Status = "withdrawn"
		}
		item.Releases = append(item.Releases, rel)
	}
	named := []namedIndex{{index: &Index{Plugins: []CatalogItem{item}}, source: SourceRecord{ID: 3}}}
	up := selectUpdate(named, inst, core)
	if up == nil || up.Release.Version != "5.0.0" || up.Automatic == nil || up.Automatic.Version != "4.6.0" {
		t.Fatalf("selection: %+v", up)
	}
	inst.SourceID = 2
	if selectUpdate(named, inst, core) != nil {
		t.Fatal("source mismatch allowed")
	}
	inst.SourceID = 3
	inst.Publisher = "other"
	if selectUpdate(named, inst, core) != nil {
		t.Fatal("publisher mismatch allowed")
	}
	item.Releases[1].Compatibility.UrmailVersion = ">=3.0.0"
	if got := RecommendedRelease(item, core); got == nil || got.Version != "4.9.0" {
		t.Fatalf("wrong recommendation: %+v", got)
	}
}

func TestVerifiedPackageRejectsMislabelledSignedArchive(t *testing.T) {
	key, priv, err := plugin.GeneratePublisherKeypair()
	if err != nil {
		t.Fatal(err)
	}
	b, digest := buildSignedPluginZip(t, priv, "demo", "1.1.0", "publisher", []string{"mail:read"})
	pkg, err := plugin.UnpackArchive(b)
	if err != nil {
		t.Fatal(err)
	}
	src := SourceRecord{Publisher: "publisher", PublicKeyB64: key}
	rel := ReleaseEntry{Version: "1.1.0", Signature: pkg.Signature, Digest: digest, Scopes: []string{"mail:read"}, Compatibility: &CatalogCompatibility{CoreSDK: "^2.0.0", HostABI: ">=1.0.0", HostAPI: ">=1.0.0", UrmailVersion: ">=1.0.0"}}
	if err := validatePackage(pkg, src, "demo", rel); err != nil {
		t.Fatal(err)
	}
	if err := validatePackage(pkg, src, "other", rel); !errors.Is(err, plugin.ErrCatalogTargetChanged) {
		t.Fatal("wrong app accepted")
	}
	rel.Version = "1.2.0"
	if err := validatePackage(pkg, src, "demo", rel); !errors.Is(err, plugin.ErrCatalogTargetChanged) {
		t.Fatal("wrong version accepted")
	}
	rel.Version = "1.1.0"
	rel.Scopes = nil
	if err := validatePackage(pkg, src, "demo", rel); !errors.Is(err, plugin.ErrCatalogTargetChanged) {
		t.Fatal("permission omission accepted")
	}
}

func TestPGVerifiedSnapshotAtomicityAndRevocation(t *testing.T) {
	ctx := context.Background()
	dsn, _ := openRatchetPG(t, 293)
	pool, e := db.OpenPlatform(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(pool.Close)
	cat := NewPGStore(pool.Pool)
	plugins := plugin.NewPGStore(pool.Pool)
	env := newFreshnessEnv(t)
	env.svc.store = cat
	src, e := cat.AddSource(ctx, env.src)
	if e != nil {
		t.Fatal(e)
	}
	env.src = src
	idx := baseIndex(105, inDays(30))
	idx.SchemaVersion = 2
	idx.Plugins[0].SourceRepo = "studio/demo"
	rel := &idx.Plugins[0].Releases[0]
	rel.Status = "available"
	rel.ManifestSchema = 5
	rel.Signature = "fixture"
	rel.Snapshot = &contracts.PermissionSnapshot{}
	env.publish(idx)
	if _, err := env.sync(); err != nil {
		t.Fatal(err)
	}
	cached, e := cat.GetSource(ctx, src.ID)
	if e != nil || !bytes.Equal(cached.CachedIndex, env.raw) {
		t.Fatalf("signed bytes changed: %v", e)
	}
	if _, err := env.svc.VerifiedIndex(ctx, cached); err != nil {
		t.Fatal(err)
	}
	previous := env.raw
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO integration.plugins(id,version,active_version,image_digest,publisher,manifest,enabled,approved_by_operator,status,catalog_source_id)
 VALUES ('demo','1.1.0','1.1.0','digest','urmail-official','{"id":"demo","version":"1.1.0"}',true,true,'running',$1)`, src.ID)
	exec(`INSERT INTO integration.plugin_packages(plugin_id,version,digest,publisher,signature,manifest,package_bytes)
 VALUES('demo','1.1.0','digest','urmail-official','fixture','{}','fixture')`)
	idx.Sequence++
	rel.Status = "withdrawn"
	rel.DownloadURL = ""
	env.publish(idx)
	if _, err := env.sync(); err != nil {
		t.Fatal(err)
	}
	if p, e := plugins.GetPlugin(ctx, "demo"); e != nil || !p.Enabled {
		t.Fatalf("withdrawal disabled running app: %v", e)
	}
	if _, err := plugins.RollbackPlugin(ctx, "demo", rel.Version); !errors.Is(err, plugin.ErrCatalogTargetChanged) {
		t.Fatalf("rollback to withdrawn: %v", err)
	}
	var stale Index
	if e = json.Unmarshal(previous, &stale); e != nil {
		t.Fatal(e)
	}
	if err := cat.acceptSnapshot(ctx, src, &stale, previous, cached.IndexSignature, env.now); !errors.Is(err, ErrIndexRollback) {
		t.Fatalf("late PG commit: %v", err)
	}
	if _, err := env.svc.VerifiedIndex(ctx, cached); !errors.Is(err, ErrIndexRollback) {
		t.Fatalf("stale cache: %v", err)
	}
	idx.Sequence++
	rel.Status = "revoked"
	env.publish(idx)
	if _, err := env.sync(); err != nil {
		t.Fatal(err)
	}
	if p, e := plugins.GetPlugin(ctx, "demo"); e != nil || p.Enabled || p.LastError != "catalog release revoked" {
		t.Fatalf("revocation did not stop app: %v, %+v", e, p)
	}
	if _, err := plugins.SetPluginEnabledV2(ctx, "demo", true, nil, nil, ""); !errors.Is(err, plugin.ErrCatalogTargetChanged) {
		t.Fatalf("re-enable revoked: %v", err)
	}
	if seq, e := cat.GetIndexRatchet(ctx, src.IndexURL); e != nil || seq.MaxSequence != 107 {
		t.Fatalf("ratchet: %+v %v", seq, e)
	}
}

func TestPGOfficialSnapshotRatchetAndLinking(t *testing.T) {
	ctx := context.Background()
	dsn, _ := openRatchetPG(t, 293)
	pool, e := db.OpenPlatform(ctx, dsn)
	if e != nil {
		t.Fatal(e)
	}
	t.Cleanup(pool.Close)
	cat := NewPGStore(pool.Pool)
	src, e := cat.AddSource(ctx, SourceRecord{Name: "official", Publisher: plugin.OfficialPublisher, IndexURL: officialRoot + "index.json", PublicKeyB64: plugin.OfficialPublicKeyB64, Enabled: true})
	if e != nil {
		t.Fatal(e)
	}
	// Exercise the post-signature transaction with a fixture, without official keys.
	idx := baseIndex(8, inDays(30))
	idx.SchemaVersion = 2
	idx.Plugins[0].SourceRepo = "studio/demo"
	rel := &idx.Plugins[0].Releases[0]
	rel.Status = "available"
	rel.Signature = "test"
	rel.Digest = canonicalIndexDigest([]byte("demo"))
	exec := func(q string, args ...any) {
		t.Helper()
		if _, e := pool.Exec(ctx, q, args...); e != nil {
			t.Fatal(e)
		}
	}
	exec(`INSERT INTO integration.plugins(id,version,active_version,image_digest,publisher,manifest,enabled,approved_by_operator,status,install_source,auto_update)
 VALUES ('demo','1.1.0','1.1.0','digest','urmail-official','{"id":"demo","version":"1.1.0"}',true,true,'running','cli',false)`)
	exec(`INSERT INTO integration.plugin_packages(plugin_id,version,digest,publisher,signature,manifest,package_bytes)
 VALUES('demo','1.1.0','digest','urmail-official','test','{}','wrong')`)
	if err := cat.AdvanceIndexRatchet(ctx, src.IndexURL, 9, "v1"); err != nil {
		t.Fatal(err)
	}
	accept := func() error {
		raw, err := json.Marshal(idx)
		if err != nil {
			t.Fatal(err)
		}
		return cat.acceptSnapshot(ctx, src, &idx, raw, "fixture", freshnessNow)
	}
	if err := accept(); !errors.Is(err, ErrIndexRollback) {
		t.Fatalf("lost v1 high-water mark: %v", err)
	}
	idx.Sequence++
	if err := accept(); err != nil {
		t.Fatal(err)
	}
	plugins := plugin.NewPGStore(pool.Pool)
	if p, e := plugins.GetPlugin(ctx, "demo"); e != nil || p.CatalogSourceID != 0 {
		t.Fatalf("wrong archive acquired a binding: %v", e)
	}
	exec(`UPDATE integration.plugin_packages SET package_bytes='demo' WHERE plugin_id='demo'`)
	if err := accept(); err != nil {
		t.Fatal(err)
	}
	if p, e := plugins.GetPlugin(ctx, "demo"); e != nil || p.CatalogSourceID != src.ID || p.AutoUpdate || p.InstallSource != "cli" || !p.Enabled || !p.ApprovedByOperator {
		t.Fatalf("bad CLI link: %+v %v", p, e)
	}
	for _, key := range []string{src.IndexURL, distributionURL(src)} {
		rat, e := cat.GetIndexRatchet(ctx, key)
		if e != nil || rat.MaxSequence != 9 || (key == src.IndexURL) != (rat.ContentDigest == "v1") {
			t.Fatalf("shared sequence, independent digests: %v %v", rat, e)
		}
	}
}
