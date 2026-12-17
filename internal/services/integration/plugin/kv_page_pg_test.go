package plugin

import (
	"context"
	"errors"
	"testing"
	"time"

	plugingo "github.com/urApps-app/urmail/sdk/plugin-go"
)

func TestPGKVPageAndPublication(t *testing.T) {
	f := newPGPluginFixture(t)
	const id = "kv-test"
	f.installEnabled(t, id, "fixture")
	ctx := context.Background()
	_, err := f.pool.Exec(ctx, `INSERT INTO integration.plugin_kv(plugin_id,key,value)
 SELECT $1,'a_b:'||lpad(i::text,4,'0'),'x'::bytea FROM generate_series(1,1001)i`, id)
	if err != nil {
		t.Fatal(err)
	}
	for _, key := range []string{"_bind_secret:a", "axb:", "aa"} {
		if err := f.store.KVPut(ctx, id, key, []byte("x"), nil); err != nil {
			t.Fatal(err)
		}
	}
	past := time.Now().Add(-time.Hour)
	if err := f.store.KVPut(ctx, id, "a_b:0000", []byte("x"), &past); err != nil {
		t.Fatal(err)
	}
	page, next, err := f.store.KVPage(ctx, id, "", "", 1)
	if err != nil || len(page) != 1 || page[0] != "a_b:0001" || next != page[0] {
		t.Fatalf("reserved or expired key: %v / %s / %v", page, next, err)
	}
	for _, limit := range []int{99, 100, 101, 501, 1000} {
		count := 0
		cursor := ""
		for {
			keys, next, err := f.store.KVPage(ctx, id, "a_b:", cursor, limit)
			if err != nil || len(keys) > limit {
				t.Fatalf("page %d: %d %v", limit, len(keys), err)
			}
			count += len(keys)
			if next == "" {
				break
			}
			if next <= cursor {
				t.Fatal("non-advancing cursor")
			}
			cursor = next
		}
		if count != 1001 {
			t.Fatalf("page size %d listed %d", limit, count)
		}
	}
	put := func(digest string) error {
		return f.store.KVConditionalPut(ctx, id, "head", []byte("v1"), nil, digest, "purge")
	}
	if err := put("absent"); err != nil {
		t.Fatal(err)
	}
	if err := put("absent"); !errors.Is(err, ErrKVConflict) {
		t.Fatal("stale publication", err)
	}
	if err := f.store.KVPut(ctx, id, "purge", []byte("x"), nil); err != nil {
		t.Fatal(err)
	}
	if err := put(plugingo.KVDigest([]byte("v1"), true)); !errors.Is(err, ErrKVConflict) {
		t.Fatal("missing deletion fence", err)
	}
}
