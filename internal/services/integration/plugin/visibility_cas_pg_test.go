package plugin

import (
	"errors"
	"slices"
	"testing"
)

func TestVisibilityCompareAndSwapPG(t *testing.T) {
	f := newPGPluginFixture(t)
	ctx := t.Context()
	store := NewPGWorkspaceAccessStore(f.pool.Pool)
	original, err := store.GetAppPolicy(ctx, AppBuiltin, "notes")
	if err != nil || original.Version == "" {
		t.Fatalf("initial: %+v %v", original, err)
	}
	policy := original
	policy.VisibilityMode = VisibilityCustom
	policy.DepartmentIDs = []int64{12}
	policy.DeniedGroupIDs = []int64{43}
	saved, err := store.SetAppPolicy(ctx, AppBuiltin, policy)
	if err != nil || saved.Version == original.Version {
		t.Fatalf("first write: %+v %v", saved, err)
	}
	if _, err = store.SetAppPolicy(ctx, AppBuiltin, original); !errors.Is(err, ErrPolicyChanged) {
		t.Fatalf("stale write: %v", err)
	}
	saved.DenyAll = true
	off, err := store.SetAppPolicy(ctx, AppBuiltin, saved)
	if err != nil || off.Version == saved.Version {
		t.Fatalf("disable: %+v %v", off, err)
	}
	if _, err = store.SetAppPolicy(ctx, AppBuiltin, saved); !errors.Is(err, ErrPolicyChanged) {
		t.Fatalf("second stale write: %v", err)
	}
	read, err := store.GetAppPolicy(ctx, AppBuiltin, "notes")
	if err != nil || !read.DenyAll || !slices.Equal(read.DepartmentIDs, policy.DepartmentIDs) || !slices.Equal(read.DeniedGroupIDs, policy.DeniedGroupIDs) {
		t.Fatalf("audience changed: %+v %v", read, err)
	}
}
