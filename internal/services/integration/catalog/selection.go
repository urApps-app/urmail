package catalog

import (
	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

// SummaryFor preserves origin, active version and approval boundaries from
// the same installed record used to generate the operator's view.
func SummaryFor(p plugin.PluginRecord) InstalledSummary {
	v := p.ActiveVersion
	if v == "" {
		v = p.Version
	}
	snap := plugin.ApprovedPermissionSnapshot(p)
	return InstalledSummary{ID: p.ID, Kind: KindPlugin, Version: v, Publisher: p.Publisher, SourceID: p.CatalogSourceID, InstallSource: p.InstallSource,
		Incompatible: p.Status == plugin.StatusDisabledIncompatible, Permissions: &snap}
}

// RecommendedRelease is independent of the publisher's ordering.
func RecommendedRelease(item CatalogItem, core contracts.CoreContracts) *ReleaseEntry {
	if item.Kind != "" && item.Kind != KindPlugin {
		return nil
	}
	var best *ReleaseEntry
	for _, r := range item.Releases {
		if !IsReleaseCompatible(KindPlugin, r, core) {
			continue
		}
		if newerStable(r, best) {
			rel := r
			best = &rel
		}
	}
	return best
}

func newerStable(r ReleaseEntry, best *ReleaseEntry) bool {
	v, err := contracts.ParseSemVer(r.Version)
	if err != nil || v.Pre != "" {
		return false
	}
	if best == nil {
		return true
	}
	current, _ := contracts.ParseSemVer(best.Version)
	return contracts.CompareSemVer(v, current) > 0
}

func selectUpdate(named []namedIndex, inst InstalledSummary, core contracts.CoreContracts) *AvailableUpdate {
	if inst.Kind != "" && inst.Kind != KindPlugin {
		return nil
	}
	cur, err := contracts.ParseSemVer(inst.Version)
	if err != nil {
		return nil
	}
	var upd *AvailableUpdate
	for _, ni := range named {
		if inst.SourceID != 0 && ni.source.ID != inst.SourceID {
			continue
		}
		// A package without a verified association must not acquire a new
		// publisher or source merely by sharing an application ID.
		if inst.Publisher != "" && inst.SourceID == 0 && (ni.source.ID != 0 || inst.InstallSource != "bundled") {
			continue
		}
		for _, item := range ni.index.Plugins {
			if item.ID != inst.ID || (item.Kind != "" && item.Kind != KindPlugin) || (inst.Publisher != "" && item.Publisher != inst.Publisher) {
				continue
			}
			var best, auto *ReleaseEntry
			for _, rel := range item.Releases {
				if !IsReleaseCompatible(KindPlugin, rel, core) {
					continue
				}
				version, e := contracts.ParseSemVer(rel.Version)
				if e != nil || version.Pre != "" {
					continue
				}
				cmp := contracts.CompareSemVer(version, cur)
				if cmp == 0 || (cmp < 0 && !inst.Incompatible) {
					continue
				}
				if newerStable(rel, best) {
					candidate := rel
					best = &candidate
				}
				if inst.Permissions == nil || cmp < 0 || version.Major != cur.Major || rel.RequiresManualAction || !newerStable(rel, auto) {
					continue
				}
				diff := contracts.ComputePermissionDiff(*inst.Permissions, rel.PermissionSnapshot())
				if !diff.HasExpansion() {
					candidate := rel
					auto = &candidate
				}
			}
			if best == nil || (upd != nil && !newerStable(*best, &upd.Release)) {
				continue
			}
			action := UpdateActionUpgrade
			if version, _ := contracts.ParseSemVer(best.Version); contracts.CompareSemVer(version, cur) < 0 {
				action = UpdateActionCompatDowngrade
			}
			upd = &AvailableUpdate{ID: inst.ID, Kind: KindPlugin, CurrentVersion: inst.Version, Action: action, Release: *best, Publisher: item.Publisher, SourceID: ni.source.ID, SourceName: ni.sourceName, Automatic: auto}
			if inst.Permissions != nil {
				d := contracts.ComputePermissionDiff(*inst.Permissions, best.PermissionSnapshot())
				upd.PermissionDiff = &d
			}
		}
	}
	return upd
}
