package plugin

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
)

// 成员个人声明式应用（EX-08 修订）常量与配额。
const (
	PersonalAppIDPrefix              = "user."
	PersonalPublisher                = "user"
	InstallSourcePersonalDeclarative = "personal_declarative"

	MaxPersonalAppsPerMailbox    = 10
	MaxPersonalManifestBytes     = 128 << 10
	MaxPersonalHTTPSources       = 3
	MaxPersonalCollectionRecords = 2000

	HTTPPolicyPublicHTTPS   = "public_https"
	HTTPPolicyAllowlistOnly = "allowlist_only"
	HTTPPolicyDisabled      = "disabled"
)

var (
	personalAppIDPattern = regexp.MustCompile(`^user\.([1-9][0-9]*)\.([a-z][a-z0-9-]{1,40})$`)

	// ErrPersonalAppsDisabled reports that policy disallows personal apps.
	ErrPersonalAppsDisabled = errors.New("plugin: personal declarative apps are disabled by policy")
	// ErrPersonalAppQuota reports personal application capacity exhaustion.
	ErrPersonalAppQuota = errors.New("plugin: personal declarative app quota exceeded")
	// ErrPersonalHTTPHost rejects hosts outside the configured policy.
	ErrPersonalHTTPHost = errors.New("plugin: external HTTP host is not allowed by personal app policy")
	// ErrPersonalAppForbidden rejects access outside the current mailbox.
	ErrPersonalAppForbidden = errors.New("plugin: personal declarative app does not belong to this mailbox")
	errPolicyStoreRequired  = errors.New("plugin: declarative policy store is not supported")
)

// IsPersonalAppID 报告 id 是否以保留前缀 user. 开头。
func IsPersonalAppID(id string) bool { return strings.HasPrefix(id, PersonalAppIDPrefix) }

// IsValidPersonalAppID 报告 id 是否是合法的 user.<mailbox_id>.<slug>。
func IsValidPersonalAppID(id string) bool { return personalAppIDPattern.MatchString(id) }

// IsDeclarativeAppID 报告 id 是否是合法的声明式应用 ID（组织级 local.<slug> 或个人级 user.<mailbox_id>.<slug>）。
func IsDeclarativeAppID(id string) bool { return IsValidLocalAppID(id) || IsValidPersonalAppID(id) }

// ParsePersonalAppID 解析 user.<mailbox_id>.<slug>。
func ParsePersonalAppID(id string) (ownerMailboxID int64, slug string, ok bool) {
	m := personalAppIDPattern.FindStringSubmatch(id)
	if len(m) != 3 {
		return 0, "", false
	}
	mid, err := strconv.ParseInt(m[1], 10, 64)
	if err != nil || mid <= 0 {
		return 0, "", false
	}
	return mid, m[2], true
}

// FormatPersonalAppID 构造 user.<mailbox_id>.<slug>。
func FormatPersonalAppID(ownerMailboxID int64, slug string) string {
	return fmt.Sprintf("user.%d.%s", ownerMailboxID, strings.TrimSpace(slug))
}

// DeclarativePolicy 是实例级声明式应用治理策略（主要管控成员自建个人应用与外网 HTTP）。
type DeclarativePolicy struct {
	PersonalEnabled    bool      `json:"personal_enabled"`
	PersonalHTTPPolicy string    `json:"personal_http_policy"`
	HTTPHostAllowlist  []string  `json:"http_host_allowlist"`
	UpdatedAt          time.Time `json:"updated_at,omitempty"`
}

// DefaultDeclarativePolicy 返回开箱即用的默认策略：允许成员自建，个人应用默认允许受控公网 HTTPS。
func DefaultDeclarativePolicy() DeclarativePolicy {
	return DeclarativePolicy{
		PersonalEnabled:    true,
		PersonalHTTPPolicy: HTTPPolicyPublicHTTPS,
		HTTPHostAllowlist:  []string{},
	}
}

// NormalizeAndValidate 规范化并校验策略字段。
func (p DeclarativePolicy) NormalizeAndValidate() (DeclarativePolicy, error) {
	p.PersonalHTTPPolicy = strings.TrimSpace(p.PersonalHTTPPolicy)
	if p.PersonalHTTPPolicy == "" {
		p.PersonalHTTPPolicy = HTTPPolicyPublicHTTPS
	}
	switch p.PersonalHTTPPolicy {
	case HTTPPolicyPublicHTTPS, HTTPPolicyAllowlistOnly, HTTPPolicyDisabled:
	default:
		return p, fmt.Errorf("%w: invalid personal_http_policy %q", ErrInvalidManifest, p.PersonalHTTPPolicy)
	}
	seen := map[string]bool{}
	clean := make([]string, 0, len(p.HTTPHostAllowlist))
	for _, raw := range p.HTTPHostAllowlist {
		h := strings.ToLower(strings.TrimSpace(raw))
		if h == "" {
			continue
		}
		if strings.ContainsAny(h, "*/\\:@ \t\r\n") || !strings.Contains(h, ".") {
			return p, fmt.Errorf("%w: invalid allowlist host %q (exact hostname required)", ErrInvalidManifest, raw)
		}
		if !seen[h] {
			seen[h] = true
			clean = append(clean, h)
		}
	}
	slices.Sort(clean)
	p.HTTPHostAllowlist = clean
	return p, nil
}

// CheckPersonalHTTPHost 按策略检查个人应用是否允许访问指定公网主机。
func (p DeclarativePolicy) CheckPersonalHTTPHost(host string) error {
	h := strings.ToLower(strings.TrimSpace(host))
	switch p.PersonalHTTPPolicy {
	case HTTPPolicyDisabled:
		return fmt.Errorf("%w: external HTTP is disabled for personal apps", ErrPersonalHTTPHost)
	case HTTPPolicyAllowlistOnly:
		if !slices.Contains(p.HTTPHostAllowlist, h) {
			return fmt.Errorf("%w: host %q is not in http_host_allowlist", ErrPersonalHTTPHost, h)
		}
		return nil
	default:
		return nil
	}
}

// ValidatePersonalDeclarativeManifest 校验成员个人声明式应用清单。
// 在标准声明式校验基础上追加个人应用安全边界：
//   - ID 必须是 user.<ownerMailboxID>.<slug>，publisher 必须是 "user"
//   - 清单 ≤ 128 KiB，HTTP 数据源 ≤ 3
//   - 禁止 reminders、events_published、notification_sources
//   - 集合仅允许 visibility: ["owner"] 且配额 ≤ 2000
func ValidatePersonalDeclarativeManifest(raw []byte, ownerMailboxID int64) (Manifest, []DeclarativeIssue) {
	if ownerMailboxID <= 0 {
		return Manifest{}, []DeclarativeIssue{{Path: "id", Code: IssueInvalidID, Message: "owner mailbox is required"}}
	}
	if len(raw) > MaxPersonalManifestBytes {
		return Manifest{}, []DeclarativeIssue{{
			Path:    "",
			Code:    IssueLimitExceeded,
			Message: fmt.Sprintf("personal manifest is %d bytes, max %d", len(raw), MaxPersonalManifestBytes),
		}}
	}

	// 先读取原始 id / publisher，把合法的 user.<owner>.<slug> 临时映射成 local.<slug> 复用主校验器，再还原并施加个人边界。
	var obj map[string]any
	if err := json.Unmarshal(raw, &obj); err != nil || obj == nil {
		return Manifest{}, []DeclarativeIssue{{Path: "", Code: IssueInvalidJSON, Message: "manifest must be a JSON object"}}
	}

	var preIssues []DeclarativeIssue
	origID, _ := obj["id"].(string)
	owner, slug, okID := ParsePersonalAppID(origID)
	if !okID || owner != ownerMailboxID {
		preIssues = append(preIssues, DeclarativeIssue{
			Path:    "id",
			Code:    IssueInvalidID,
			Message: fmt.Sprintf("personal app id must match user.%d.<slug>", ownerMailboxID),
		})
	}
	origPub, _ := obj["publisher"].(string)
	if origPub != PersonalPublisher {
		preIssues = append(preIssues, DeclarativeIssue{
			Path:    "publisher",
			Code:    IssueInvalidValue,
			Message: fmt.Sprintf("personal app publisher must be %q", PersonalPublisher),
		})
	}
	if len(preIssues) > 0 {
		return Manifest{}, preIssues
	}

	// 复用完整声明式校验器（DSL、集合、操作、表单、导航、小组件、权限推导）。
	clone := make(map[string]any, len(obj))
	for k, v := range obj {
		clone[k] = v
	}
	clone["id"] = LocalAppIDPrefix + slug
	clone["publisher"] = LocalPublisher
	rewritten, err := json.Marshal(clone)
	if err != nil {
		return Manifest{}, []DeclarativeIssue{{Path: "", Code: IssueInvalidJSON, Message: "failed to encode manifest"}}
	}
	m, issues := ValidateDeclarativeManifest(rewritten)
	m.ID = origID
	m.Publisher = PersonalPublisher

	// 个人应用收紧规则。
	if len(m.Reminders) > 0 {
		issues = append(issues, DeclarativeIssue{Path: "reminders", Code: IssueForbiddenField, Message: "personal declarative apps cannot declare reminders"})
	}
	if len(m.EventsPublished) > 0 {
		issues = append(issues, DeclarativeIssue{Path: "events_published", Code: IssueForbiddenField, Message: "personal declarative apps cannot publish events"})
	}
	if len(m.NotificationSources) > 0 {
		issues = append(issues, DeclarativeIssue{Path: "notification_sources", Code: IssueForbiddenField, Message: "personal declarative apps cannot declare notification sources"})
	}
	httpCount := 0
	for _, view := range m.Views {
		httpCount += DSLHTTPSourceCount(view.DSL)
	}
	if httpCount > MaxPersonalHTTPSources {
		issues = append(issues, DeclarativeIssue{
			Path:    "views",
			Code:    IssueLimitExceeded,
			Message: fmt.Sprintf("personal app declares %d http sources, max %d", httpCount, MaxPersonalHTTPSources),
		})
	}
	for i, c := range m.Collections {
		for _, vis := range c.Visibility {
			if vis != "owner" {
				issues = append(issues, DeclarativeIssue{
					Path:    fmt.Sprintf("collections[%d].visibility", i),
					Code:    IssueForbiddenField,
					Message: "personal app collections may only use visibility [\"owner\"]",
				})
			}
		}
		// 个人应用必须显式声明配额：缺省或 0 会在运行时落到 DefaultMaxRecords
		// （100000），等于绕过个人应用的记录上限。
		if c.Quota == nil || c.Quota.MaxRecords <= 0 {
			issues = append(issues, DeclarativeIssue{
				Path:    fmt.Sprintf("collections[%d].quota.max_records", i),
				Code:    IssueForbiddenField,
				Message: "personal app collections must declare an explicit quota.max_records > 0",
			})
		} else if c.Quota.MaxRecords > MaxPersonalCollectionRecords {
			issues = append(issues, DeclarativeIssue{
				Path:    fmt.Sprintf("collections[%d].quota.max_records", i),
				Code:    IssueLimitExceeded,
				Message: fmt.Sprintf("personal collection max_records is %d, limit is %d", c.Quota.MaxRecords, MaxPersonalCollectionRecords),
			})
		}
	}
	return m, issues
}

// DeclarativePolicyStore 提供声明式治理策略与个人应用的持久化读写（*PGStore 实现）。
type DeclarativePolicyStore interface {
	GetDeclarativePolicy(ctx context.Context) (DeclarativePolicy, error)
	SetDeclarativePolicy(ctx context.Context, p DeclarativePolicy) (DeclarativePolicy, error)
	SetPluginOwnerMailbox(ctx context.Context, pluginID string, ownerMailboxID int64) error
	ListPersonalDeclarativePlugins(ctx context.Context, ownerMailboxID int64) ([]PluginRecord, error)
	CountPersonalDeclarativePlugins(ctx context.Context, ownerMailboxID int64) (int, error)
	DeletePersonalDeclarativePlugin(ctx context.Context, pluginID string) error
}

// GetDeclarativePolicy 读取实例级声明式策略；若表尚未初始化则返回默认策略。
func (s *PGStore) GetDeclarativePolicy(ctx context.Context) (DeclarativePolicy, error) {
	if err := s.checkPool(); err != nil {
		return DefaultDeclarativePolicy(), err
	}
	var p DeclarativePolicy
	err := s.pool.QueryRow(ctx,
		`SELECT personal_enabled, personal_http_policy, COALESCE(http_host_allowlist, '{}'), updated_at
		 FROM integration.declarative_policy
		 WHERE id = 1`,
	).Scan(&p.PersonalEnabled, &p.PersonalHTTPPolicy, &p.HTTPHostAllowlist, &p.UpdatedAt)
	if errors.Is(err, pgx.ErrNoRows) {
		return DefaultDeclarativePolicy(), nil
	}
	if err != nil {
		return DefaultDeclarativePolicy(), err
	}
	if p.HTTPHostAllowlist == nil {
		p.HTTPHostAllowlist = []string{}
	}
	return p, nil
}

// SetDeclarativePolicy 更新实例级声明式策略。
func (s *PGStore) SetDeclarativePolicy(ctx context.Context, p DeclarativePolicy) (DeclarativePolicy, error) {
	if err := s.checkPool(); err != nil {
		return p, err
	}
	norm, err := p.NormalizeAndValidate()
	if err != nil {
		return p, err
	}
	err = s.pool.QueryRow(ctx,
		`INSERT INTO integration.declarative_policy (id, personal_enabled, personal_http_policy, http_host_allowlist, updated_at)
		 VALUES (1, $1, $2, $3, NOW())
		 ON CONFLICT (id) DO UPDATE
		 SET personal_enabled = EXCLUDED.personal_enabled,
		     personal_http_policy = EXCLUDED.personal_http_policy,
		     http_host_allowlist = EXCLUDED.http_host_allowlist,
		     updated_at = NOW()
		 RETURNING personal_enabled, personal_http_policy, COALESCE(http_host_allowlist, '{}'), updated_at`,
		norm.PersonalEnabled, norm.PersonalHTTPPolicy, norm.HTTPHostAllowlist,
	).Scan(&norm.PersonalEnabled, &norm.PersonalHTTPPolicy, &norm.HTTPHostAllowlist, &norm.UpdatedAt)
	return norm, err
}

// SetPluginOwnerMailbox 绑定个人声明式应用的归属邮箱。
func (s *PGStore) SetPluginOwnerMailbox(ctx context.Context, pluginID string, ownerMailboxID int64) error {
	if err := s.checkPool(); err != nil {
		return err
	}
	_, err := s.pool.Exec(ctx,
		`UPDATE integration.plugins SET owner_mailbox_id = $2, updated_at = NOW() WHERE id = $1`,
		pluginID, ownerMailboxID,
	)
	return err
}

// ListPersonalDeclarativePlugins 列出个人声明式应用；ownerMailboxID > 0 时按归属过滤，0 时返回全量（供控制台监管）。
func (s *PGStore) ListPersonalDeclarativePlugins(ctx context.Context, ownerMailboxID int64) ([]PluginRecord, error) {
	if err := s.checkPool(); err != nil {
		return nil, err
	}
	var (
		rows pgx.Rows
		err  error
	)
	if ownerMailboxID > 0 {
		rows, err = s.pool.Query(ctx,
			`SELECT `+pluginSelectColumns+`
			 FROM integration.plugins
			 WHERE owner_mailbox_id = $1
			 ORDER BY updated_at DESC, id ASC`,
			ownerMailboxID,
		)
	} else {
		rows, err = s.pool.Query(ctx,
			`SELECT `+pluginSelectColumns+`
			 FROM integration.plugins
			 WHERE owner_mailbox_id IS NOT NULL
			 ORDER BY updated_at DESC, id ASC`,
		)
	}
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []PluginRecord{}
	for rows.Next() {
		rec, serr := scanPluginRecord(rows)
		if serr != nil {
			continue
		}
		out = append(out, rec)
	}
	return out, rows.Err()
}

// CountPersonalDeclarativePlugins 统计某成员当前已创建的个人声明式应用数。
func (s *PGStore) CountPersonalDeclarativePlugins(ctx context.Context, ownerMailboxID int64) (int, error) {
	if err := s.checkPool(); err != nil {
		return 0, err
	}
	var n int
	err := s.pool.QueryRow(ctx,
		`SELECT COUNT(*) FROM integration.plugins WHERE owner_mailbox_id = $1`,
		ownerMailboxID,
	).Scan(&n)
	return n, err
}

// DeletePersonalDeclarativePlugin 删除个人声明式应用记录。
func (s *PGStore) DeletePersonalDeclarativePlugin(ctx context.Context, pluginID string) error {
	if err := s.checkPool(); err != nil {
		return err
	}
	_, err := s.pool.Exec(ctx, `DELETE FROM integration.plugins WHERE id = $1 AND owner_mailbox_id IS NOT NULL`, pluginID)
	return err
}

// CheckDeclarativeHTTPHost 实现 declarative.HTTPPolicyChecker：仅对个人应用（user.*）施加个人外网策略。
func (s *PGStore) CheckDeclarativeHTTPHost(ctx context.Context, appID, host string) error {
	if !IsPersonalAppID(appID) {
		return nil
	}
	p, err := s.GetDeclarativePolicy(ctx)
	if err != nil {
		return err
	}
	if !p.PersonalEnabled {
		return ErrPersonalAppsDisabled
	}
	return p.CheckPersonalHTTPHost(host)
}

func (s *Service) policyStore() DeclarativePolicyStore {
	if ps, ok := s.store.(DeclarativePolicyStore); ok {
		return ps
	}
	return nil
}

// GetDeclarativePolicy 返回实例级声明式治理策略。
func (s *Service) GetDeclarativePolicy(ctx context.Context) (DeclarativePolicy, error) {
	if ps := s.policyStore(); ps != nil {
		return ps.GetDeclarativePolicy(ctx)
	}
	return DefaultDeclarativePolicy(), nil
}

// SetDeclarativePolicy 更新实例级声明式治理策略。
func (s *Service) SetDeclarativePolicy(ctx context.Context, p DeclarativePolicy) (DeclarativePolicy, error) {
	ps := s.policyStore()
	if ps == nil {
		return p, errPolicyStoreRequired
	}
	return ps.SetDeclarativePolicy(ctx, p)
}

// PreviewPersonalDeclarative 干跑校验一份成员个人声明式清单（含当前实例外网策略检查）。
func (s *Service) PreviewPersonalDeclarative(ctx context.Context, ownerMailboxID int64, raw []byte) (DeclarativePreview, error) {
	policy, err := s.GetDeclarativePolicy(ctx)
	if err != nil {
		return DeclarativePreview{}, err
	}
	m, issues := ValidatePersonalDeclarativeManifest(raw, ownerMailboxID)
	if !policy.PersonalEnabled {
		issues = append(issues, DeclarativeIssue{Path: "", Code: "PERSONAL_APPS_DISABLED", Message: "personal declarative apps are disabled by administrator policy"})
	} else {
		for _, host := range m.AllowedHosts {
			if herr := policy.CheckPersonalHTTPHost(host); herr != nil {
				issues = append(issues, DeclarativeIssue{
					Path:    "views",
					Code:    "HTTP_HOST_NOT_ALLOWED",
					Message: herr.Error(),
				})
			}
		}
	}
	digest, _ := DeclarativeDigest(raw)
	if issues == nil {
		issues = []DeclarativeIssue{}
	}
	return DeclarativePreview{
		Valid:       len(issues) == 0,
		AppID:       m.ID,
		Name:        m.Name,
		Version:     m.Version,
		Digest:      digest,
		Unsigned:    true,
		Compatible:  true,
		Issues:      issues,
		Permissions: m.PermissionSnapshot(),
		Summary:     summarize(m, len(raw)),
	}, nil
}

// SavePersonalDeclarative 创建或更新成员个人声明式应用，校验通过后免审批立即启用。
func (s *Service) SavePersonalDeclarative(ctx context.Context, ownerMailboxID int64, raw []byte) (PluginRecord, error) {
	vs, err := s.v2()
	if err != nil {
		return PluginRecord{}, err
	}
	ps := s.policyStore()
	if ps == nil {
		return PluginRecord{}, errPolicyStoreRequired
	}
	policy, err := ps.GetDeclarativePolicy(ctx)
	if err != nil {
		return PluginRecord{}, err
	}
	if !policy.PersonalEnabled {
		return PluginRecord{}, ErrPersonalAppsDisabled
	}

	m, issues := ValidatePersonalDeclarativeManifest(raw, ownerMailboxID)
	if len(issues) > 0 {
		return PluginRecord{}, &DeclarativeValidationError{Issues: issues}
	}
	for _, host := range m.AllowedHosts {
		if herr := policy.CheckPersonalHTTPHost(host); herr != nil {
			return PluginRecord{}, herr
		}
	}
	digest, err := DeclarativeDigest(raw)
	if err != nil {
		return PluginRecord{}, err
	}

	// 检查是否存在以及是否超配额。
	existing, gerr := vs.GetPluginV2(ctx, m.ID)
	isUpdate := gerr == nil
	if gerr != nil && !errors.Is(gerr, ErrPluginNotFound) {
		return PluginRecord{}, gerr
	}
	if isUpdate && existing.OwnerMailboxID != ownerMailboxID {
		return PluginRecord{}, ErrPersonalAppForbidden
	}
	if !isUpdate {
		count, cerr := ps.CountPersonalDeclarativePlugins(ctx, ownerMailboxID)
		if cerr != nil {
			return PluginRecord{}, cerr
		}
		if count >= MaxPersonalAppsPerMailbox {
			return PluginRecord{}, fmt.Errorf("%w: max %d personal apps per mailbox", ErrPersonalAppQuota, MaxPersonalAppsPerMailbox)
		}
	}

	// 保存包与主记录，绑定归属邮箱并免审批直接启用。
	if _, serr := vs.SavePackage(ctx, PackageRecord{
		PluginID:      m.ID,
		Version:       m.Version,
		Digest:        digest,
		PackageBytes:  slices.Clone(raw),
		Publisher:     PersonalPublisher,
		Manifest:      m,
		InstallSource: InstallSourcePersonalDeclarative,
	}); serr != nil {
		return PluginRecord{}, serr
	}
	if oerr := ps.SetPluginOwnerMailbox(ctx, m.ID, ownerMailboxID); oerr != nil {
		return PluginRecord{}, oerr
	}
	rec, rerr := s.restorePluginPinned(ctx, m.ID, m.Version, true, m.Scopes, m.AllowedHosts, m.HostCapabilities, s.CoreContractsCtx(ctx))
	if rerr != nil {
		return PluginRecord{}, rerr
	}
	rec.OwnerMailboxID = ownerMailboxID
	return rec, nil
}

// ListPersonalDeclarative 列出指定成员的个人声明式应用。
func (s *Service) ListPersonalDeclarative(ctx context.Context, ownerMailboxID int64) ([]PluginRecord, error) {
	ps := s.policyStore()
	if ps == nil {
		return nil, errPolicyStoreRequired
	}
	return ps.ListPersonalDeclarativePlugins(ctx, ownerMailboxID)
}

// DeletePersonalDeclarative 删除成员自己的个人声明式应用。
func (s *Service) DeletePersonalDeclarative(ctx context.Context, ownerMailboxID int64, appID string) error {
	owner, _, ok := ParsePersonalAppID(appID)
	if !ok || owner != ownerMailboxID {
		return ErrPersonalAppForbidden
	}
	ps := s.policyStore()
	if ps == nil {
		return errPolicyStoreRequired
	}
	return ps.DeletePersonalDeclarativePlugin(ctx, appID)
}

// AdminListPersonalDeclarative 列出全实例所有成员的个人声明式应用（控制台监管）。
func (s *Service) AdminListPersonalDeclarative(ctx context.Context) ([]PluginRecord, error) {
	ps := s.policyStore()
	if ps == nil {
		return nil, errPolicyStoreRequired
	}
	return ps.ListPersonalDeclarativePlugins(ctx, 0)
}

// AdminDeletePersonalDeclarative 管理员删除违规个人声明式应用。
func (s *Service) AdminDeletePersonalDeclarative(ctx context.Context, appID string) error {
	if !IsValidPersonalAppID(appID) {
		return fmt.Errorf("%w: %q", ErrNotDeclarative, appID)
	}
	ps := s.policyStore()
	if ps == nil {
		return errPolicyStoreRequired
	}
	return ps.DeletePersonalDeclarativePlugin(ctx, appID)
}
