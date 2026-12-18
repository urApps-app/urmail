package gateway

import (
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/http"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/platform/contracts"
	"github.com/bushixiucai/urmail/internal/platform/principal"
	"github.com/bushixiucai/urmail/internal/platform/problem"
	"github.com/bushixiucai/urmail/internal/services/integration/catalog"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

func (s *Service) catalogEntries(deps *OpenAPIDeps) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		p, _ := principal.FromContext(ctx)
		if !isAdminRole(p) || !p.HasScope("plugins:read") {
			writeForbidden(c)
			return
		}
		if deps.Catalog == nil {
			problem.Write(c, problem.New(503, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog unavailable"))
			return
		}
		if k := c.DefaultQuery("kind", "all"); k != "all" && k != catalog.KindPlugin {
			problem.Write(c, problem.BadRequest("INVALID_KIND", "Bad Request", "kind must be plugin or all"))
			return
		}
		sources, err := deps.Catalog.ListSources(ctx)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		installed := map[string]plugin.PluginRecord{}
		var summaries []catalog.InstalledSummary
		if deps.Plugins != nil {
			list, err := deps.Plugins.ListPlugins(ctx)
			if err != nil {
				writeDomainError(c, err)
				return
			}
			for _, pl := range list {
				installed[pl.ID] = pl
				summaries = append(summaries, catalog.SummaryFor(pl))
			}
		}
		core := deps.Plugins.ContractsFor(ctx, contracts.NormalizeCoreVersion(s.coreVersion))
		entries := []catalogEntryItem{}
		result := gin.H{"last_synced_at": latestCatalogSyncedAt(sources), "verified": false, "error": "CATALOG_NOT_SYNCED"}
		updates, err := deps.Catalog.AvailableUpdates(ctx, summaries, core, deps.BundledPluginsDir)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		id := c.Param("id")
		for _, src := range sources {
			if !src.Enabled || (c.Query("source_id") != "" && c.Query("source_id") != strconv.FormatInt(src.ID, 10)) {
				continue
			}
			idx, idxErr := loadVerifiedCatalogIndex(ctx, deps.Catalog, src)
			result["error"] = src.LastError
			if idxErr != nil {
				result["error"] = idxErr.Error()
				if !errors.Is(idxErr, catalog.ErrIndexExpired) {
					continue
				}
			}
			if idx == nil {
				continue
			}
			result["verified"] = idxErr == nil
			result["sequence"] = idx.Sequence
			result["expires_at"] = idx.ExpiresAt
			for _, item := range idx.Plugins {
				if id != "" && id != item.ID {
					continue
				}
				item.Kind = catalog.KindPlugin
				pl, exists := installed[item.ID]
				rec := catalog.RecommendedRelease(item, core)
				e := catalogEntryItem{CatalogItem: item, SourceID: src.ID, SourceName: src.Name, Installed: exists, InstalledVersion: catalog.SummaryFor(pl).Version, InstalledStatus: pl.Status, Release: rec, Compatible: rec != nil}
				for _, rel := range item.Releases {
					v, parseErr := contracts.ParseSemVer(rel.Version)
					latest, _ := contracts.ParseSemVer(e.LatestVersion)
					if rel.Available() && parseErr == nil && v.Pre == "" && (e.LatestVersion == "" || contracts.CompareSemVer(v, latest) > 0) {
						e.LatestVersion = rel.Version
					}
					if exists && pl.StagedVersion != "" && rel.Version == pl.StagedVersion {
						e.StagedReleaseStatus = rel.Status
					}
					if exists && rel.Version == e.InstalledVersion {
						e.InstalledReleaseStatus = rel.Status
					}
				}
				if rec == nil {
					e.Reason = "NO_COMPATIBLE_VERSION"
				}
				for _, u := range updates {
					if pl.StagedVersion == "" && u.ID == item.ID && u.SourceID == src.ID {
						e.UpdateAvailable = true
						e.Release = &u.Release
						if u.Automatic != nil {
							e.AutoVersion = u.Automatic.Version
						}
					}
				}
				if idxErr != nil {
					e.Compatible = false
					e.UpdateAvailable = false
					e.Release = nil
					e.AutoVersion = ""
					e.Reason = "CATALOG_EXPIRED"
				}
				if id != "" {
					c.JSON(http.StatusOK, e)
					return
				}
				e.Releases = nil
				entries = append(entries, e)
			}
		}
		if id != "" {
			problem.Write(c, problem.NotFound("ENTRY_NOT_FOUND", "Not Found", "no verified entry"))
			return
		}
		result["entries"] = entries
		c.JSON(http.StatusOK, result)
	}
}

type catalogRequest struct {
	catalogInstallRequest
	Action               string   `json:"action"`
	Digest               string   `json:"digest"`
	ReviewID             string   `json:"review_id"`
	AutoEnable           bool     `json:"auto_enable"`
	ApprovedScopes       []string `json:"approved_scopes"`
	ApprovedHosts        []string `json:"approved_hosts"`
	ApprovedCapabilities []string `json:"approved_host_capabilities"`
}

func checkInstalledApproval(c *gin.Context, pl plugin.PluginRecord, version, digest string, scopes, hosts, caps []string) bool {
	if pl.InstallSource != "catalog" && pl.CatalogSourceID == 0 {
		return true
	}
	if version == "" || digest == "" || scopes == nil || hosts == nil || caps == nil {
		problem.Write(c, problem.New(428, "CATALOG_REVIEW_REQUIRED", "Precondition Required", "read the package version, digest and approvals before confirming"))
		return false
	}
	return true
}

// A short-lived receipt authenticates the reviewed package, principal and
// effective access. Restarting a gateway safely requires a new preview.
var reviewKey = func() []byte { key := make([]byte, 32); _, _ = rand.Read(key); return key }()

func reviewReceipt(expires int64, fields ...any) string {
	prefix := strconv.FormatInt(expires, 10) + "."
	mac := hmac.New(sha256.New, reviewKey)
	mac.Write([]byte(prefix))
	if err := json.NewEncoder(mac).Encode(fields); err != nil {
		return ""
	}
	return prefix + hex.EncodeToString(mac.Sum(nil))
}

func minus(a, b []string) []string {
	out := []string{}
	for _, v := range a {
		if !slices.Contains(b, v) && !slices.Contains(out, v) {
			out = append(out, v)
		}
	}
	return out
}

func (req catalogRequest) matches(rel catalog.ReleaseEntry) bool {
	equal := func(got, want []string) bool {
		return got != nil && len(minus(got, want)) == 0 && len(minus(want, got)) == 0
	}
	return req.Digest == rel.Digest && equal(req.ApprovedScopes, slices.Concat(rel.Scopes, rel.DelegatedScopes)) && equal(req.ApprovedHosts, rel.AllowedHosts) && equal(req.ApprovedCapabilities, rel.HostCapabilities)
}

func previewRelease(r catalog.ReleaseEntry) any {
	return struct {
		catalog.ReleaseEntry
		Scopes       []string `json:"scopes"`
		Delegated    []string `json:"delegated_scopes"`
		Hosts        []string `json:"allowed_hosts"`
		Capabilities []string `json:"host_capabilities"`
	}{r, append([]string{}, r.Scopes...), append([]string{}, r.DelegatedScopes...), append([]string{}, r.AllowedHosts...), append([]string{}, r.HostCapabilities...)}
}

func (s *Service) catalogAction(deps *OpenAPIDeps, route string) gin.HandlerFunc {
	return func(c *gin.Context) {
		ctx := c.Request.Context()
		p, _ := principal.FromContext(ctx)
		if !isAdminRole(p) || !isSuperAdmin(p) || !p.HasScope("plugins:write") {
			writeForbidden(c)
			return
		}
		preview := route == "preview"
		var authMethod string
		if !preview {
			var ok bool
			authMethod, ok = requireStepUp(c, deps)
			if !ok {
				return
			}
		}
		if deps.Catalog == nil || deps.Plugins == nil {
			problem.Write(c, problem.New(503, "CATALOG_UNAVAILABLE", "Service Unavailable", "catalog unavailable"))
			return
		}
		var req catalogRequest
		if err := c.ShouldBindJSON(&req); err != nil || req.SourceID <= 0 || (c.Param("id") != "" && c.Param("id") != req.ID) {
			problem.Write(c, problem.BadRequest("INVALID_REQUEST", "Bad Request", "provide source_id, id and version from catalog preview"))
			return
		}
		action := route
		if preview {
			action = req.Action
		}
		if (action != "install" && action != "upgrade" && action != "restore") || (req.AutoEnable && action != "install") {
			problem.Write(c, problem.BadRequest("INVALID_ACTION", "Bad Request", "invalid catalog action"))
			return
		}
		// Compatibility is limited to a version-pinned first install without activation.
		reviewed := preview || action != "install" || req.AutoEnable || req.ReviewID != ""
		if !preview && reviewed && (req.ReviewID == "" || req.Digest == "") {
			problem.Write(c, problem.New(428, "CATALOG_REVIEW_REQUIRED", "Precondition Required", "POST /catalog/preview before confirming"))
			return
		}
		src, err := deps.Catalog.GetSource(ctx, req.SourceID)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		if !src.Enabled {
			problem.Write(c, problem.NotFound("SOURCE_DISABLED", "Not Found", "source disabled"))
			return
		}
		idx, err := loadVerifiedCatalogIndex(ctx, deps.Catalog, src)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		var rel catalog.ReleaseEntry
		for _, item := range idx.Plugins {
			if item.ID == req.ID {
				for _, r := range item.Releases {
					if r.Version == req.Version {
						rel = r
						break
					}
				}
				break
			}
		}
		core := deps.Plugins.ContractsFor(ctx, contracts.NormalizeCoreVersion(s.coreVersion))
		if rel.Digest == "" || !rel.Available() || !catalog.IsReleaseCompatible(catalog.KindPlugin, rel, core) {
			problem.Write(c, problem.Conflict("RELEASE_UNAVAILABLE", "Conflict", "target is unavailable or incompatible"))
			return
		}
		pl, err := deps.Plugins.GetPlugin(ctx, req.ID)
		if err != nil && !errors.Is(err, plugin.ErrPluginNotFound) {
			writeDomainError(c, err)
			return
		}
		active := catalog.SummaryFor(pl).Version
		if pl.StagedVersion != "" {
			problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", "resolve the staged package before changing versions"))
			return
		}
		if action == "install" && err == nil {
			from, err1 := contracts.ParseSemVer(active)
			to, err2 := contracts.ParseSemVer(req.Version)
			if err1 == nil && err2 == nil && contracts.CompareSemVer(to, from) <= 0 {
				writeDomainError(c, plugin.ErrDowngradeNotAllowed)
				return
			}
		}
		if (action == "install") != (err != nil) {
			problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", "installed version changed"))
			return
		}
		if action != "install" {
			from, e1 := contracts.ParseSemVer(active)
			to, e2 := contracts.ParseSemVer(req.Version)
			cmp := contracts.CompareSemVer(to, from)
			if e1 != nil || e2 != nil || cmp == 0 || (action == "restore") != (cmp < 0) || (action == "restore" && pl.Status != plugin.StatusDisabledIncompatible) {
				problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", "version direction or recovery status changed"))
				return
			}
		}
		data, opts, err := deps.Catalog.VerifiedPackage(ctx, deps.Plugins, src.ID, req.ID, rel, active, action == "restore")
		if err != nil {
			writeDomainError(c, err)
			return
		}
		target := opts.CatalogTarget
		if target == nil {
			problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", "package identity not verified"))
			return
		}
		policy := plugin.VisibilityPolicy{PluginID: req.ID, VisibilityMode: plugin.VisibilityCustom}
		if s.platformPool != nil {
			policy, err = plugin.NewPGWorkspaceAccessStore(s.platformPool).GetVisibilityPolicy(ctx, req.ID)
			if err != nil {
				writeDomainError(c, err)
				return
			}
		}
		target.VisibilityVersion = policy.Version
		visibility := "restricted"
		if policy.DenyAll || (policy.VisibilityMode == plugin.VisibilityCustom && len(policy.GroupIDs)+len(policy.DepartmentIDs)+len(policy.DomainIDs) == 0) {
			visibility = "none"
		} else if policy.VisibilityMode == plugin.VisibilityAll && len(policy.DeniedGroupIDs)+len(policy.DeniedDepartmentIDs)+len(policy.DeniedDomainIDs) == 0 && (pl.DomainScope == "" || pl.DomainScope == "all") {
			visibility = "all"
		}
		now := time.Now().Unix()
		expires := now + 600
		if !preview && reviewed {
			prefix, _, _ := strings.Cut(req.ReviewID, ".")
			expires, _ = strconv.ParseInt(prefix, 10, 64)
		}
		receipt := reviewReceipt(expires, p.UserID, p.MailboxID, p.TenantID, p.CredentialVersion, action, src.ID, src.IndexURL, src.PublicKeyB64, req.ID, rel, target, policy, pl.DomainScope, pl.DomainIDs, pl.StagedVersion)
		if preview {
			scopes := slices.Concat(rel.Scopes, rel.DelegatedScopes)
			diff := gin.H{"added_scopes": minus(scopes, pl.ApprovedScopes), "removed_scopes": minus(pl.ApprovedScopes, scopes), "added_hosts": minus(rel.AllowedHosts, pl.ApprovedHosts), "removed_hosts": minus(pl.ApprovedHosts, rel.AllowedHosts), "added_capabilities": minus(rel.HostCapabilities, pl.ApprovedHostCapabilities), "removed_capabilities": minus(pl.ApprovedHostCapabilities, rel.HostCapabilities)}
			c.JSON(http.StatusOK, gin.H{"id": req.ID, "source_id": src.ID, "publisher": target.Publisher, "release": previewRelease(rel), "review_id": receipt, "sequence": idx.Sequence, "active_version": active, "signature_valid": true, "visibility": visibility, "visibility_policy": policy, "domain_scope": pl.DomainScope, "domain_ids": pl.DomainIDs, "permission_diff": diff, "local": target.Local})
			return
		}
		if (reviewed && (!req.matches(rel) || expires <= now || !hmac.Equal([]byte(receipt), []byte(req.ReviewID)))) || (req.Digest != "" && req.Digest != rel.Digest) {
			problem.Write(c, problem.Conflict("CATALOG_REVIEW_CHANGED", "Conflict", "review the package and access again"))
			return
		}
		pkg, err := deps.Plugins.InstallPackageWithOptions(ctx, data, opts)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		if deps.PluginAuditor != nil {
			deps.PluginAuditor.LogPluginAction(ctx, p.UserID, p.TenantID, action+"_from_catalog", pkg.PluginID, pkg.Digest, authMethod, pkg.Version)
		}
		status := http.StatusOK
		if action == "install" {
			status = http.StatusCreated
		}
		resp := gin.H{"package": pkg}
		if req.AutoEnable {
			rec, enableErr := deps.Plugins.EnablePluginWithOptions(ctx, pkg.PluginID, plugin.EnablePluginOptions{VisibilityVersion: policy.Version, ExpectedVersion: pkg.Version, ExpectedDigest: pkg.Digest, ApprovedScopes: req.ApprovedScopes, ApprovedHosts: req.ApprovedHosts, ApprovedHostCapabilities: req.ApprovedCapabilities, ApprovedHooks: pkg.Manifest.Hooks, ApprovedBackendHooks: pkg.Manifest.BackendHooks})
			resp["enabled"] = enableErr == nil
			if enableErr != nil {
				resp["enable_error"] = enableErr.Error()
			} else if deps.PluginAuditor != nil {
				deps.PluginAuditor.LogPluginAction(ctx, p.UserID, p.TenantID, "enable", rec.ID, rec.ActiveVersion, authMethod, "")
			}
		}
		rec, err := deps.Plugins.GetPlugin(ctx, req.ID)
		if err != nil {
			writeDomainError(c, err)
			return
		}
		resp["plugin"] = rec
		resp["pending_approval"] = rec.StagedVersion != "" || rec.Status == plugin.StatusPendingReapproval
		c.JSON(status, resp)
	}
}
