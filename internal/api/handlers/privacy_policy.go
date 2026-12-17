package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"html"
	"net"
	"net/http"
	"net/mail"
	"regexp"
	"strings"
	"time"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/services/integration/theme"
	"github.com/bushixiucai/urmail/internal/store"
)

const (
	privacyPolicySettingKey   = "privacy_policy"
	privacyPolicyMaxBytes     = 64 * 1024
	privacyPolicyMaxEmailLen  = 254
	privacyPolicyDefaultDate  = "2026-12-15"
	privacyPolicyCSPHeaderVal = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'"
)

// PrivacyPolicyConfig is persisted under settings(scope='platform', scope_id=0, key='privacy_policy').
type PrivacyPolicyConfig struct {
	ContactEmail   string `json:"contact_email"`
	CustomMarkdown string `json:"custom_markdown"`
	UpdatedAt      string `json:"updated_at,omitempty"`
}

// PrivacyPolicyStore abstracts the platform settings read/write queries.
type PrivacyPolicyStore interface {
	PlatformGetSetting(ctx context.Context, key string) (store.PlatformGetSettingRow, error)
	PlatformUpsertSetting(ctx context.Context, arg store.PlatformUpsertSettingParams) error
}

// PrivacyPolicyHandler serves the public SSR /privacy page and the console
// configuration API under /api/v1/system/privacy-policy.
type PrivacyPolicyHandler struct {
	Store           PrivacyPolicyStore
	PlatformPool    *db.Pool
	AppearanceStore theme.AppearanceStore
	AppName         string
	PrimaryDomain   string
	MyHostname      string
}

func (h *PrivacyPolicyHandler) appearanceStore() theme.AppearanceStore {
	if h == nil {
		return nil
	}
	if h.AppearanceStore != nil {
		return h.AppearanceStore
	}
	if h.PlatformPool != nil && h.PlatformPool.Pool != nil {
		return theme.NewPGStore(h.PlatformPool.Pool)
	}
	return nil
}

func (h *PrivacyPolicyHandler) readStore(c *gin.Context) PrivacyPolicyStore {
	if c != nil {
		if q := requestStore[*store.Queries](c, nil); q != nil {
			return q
		}
	}
	if h != nil && h.Store != nil {
		return h.Store
	}
	if h != nil && h.PlatformPool != nil {
		return db.Queries(h.PlatformPool)
	}
	return nil
}

func (h *PrivacyPolicyHandler) loadConfig(ctx context.Context, st PrivacyPolicyStore) (PrivacyPolicyConfig, error) {
	if st == nil {
		return PrivacyPolicyConfig{}, nil
	}
	row, err := st.PlatformGetSetting(ctx, privacyPolicySettingKey)
	if err != nil {
		if errors.Is(err, pgx.ErrNoRows) {
			return PrivacyPolicyConfig{}, nil
		}
		return PrivacyPolicyConfig{}, err
	}
	var cfg PrivacyPolicyConfig
	if len(row.Value) > 0 {
		if err := json.Unmarshal(row.Value, &cfg); err != nil {
			return PrivacyPolicyConfig{}, nil
		}
	}
	if cfg.UpdatedAt == "" && row.UpdatedAt > 0 {
		cfg.UpdatedAt = time.Unix(row.UpdatedAt, 0).UTC().Format("2006-01-02")
	}
	return cfg, nil
}

func (h *PrivacyPolicyHandler) resolveSiteIdentity(c *gin.Context, cfg PrivacyPolicyConfig) (siteName, host, contactEmail string) {
	siteName = strings.TrimSpace(h.AppName)
	if aStore := h.appearanceStore(); aStore != nil && c != nil {
		if identity, _, _ := resolveAppearanceConfig(c.Request.Context(), aStore, 0); strings.TrimSpace(identity.SiteName) != "" {
			siteName = strings.TrimSpace(identity.SiteName)
		}
	}
	if siteName == "" {
		siteName = "urMail"
	}

	reqHost := ""
	if c != nil && c.Request != nil {
		reqHost = stripHostPort(c.Request.Host)
	}
	primaryDomain := strings.TrimSpace(h.PrimaryDomain)
	myHost := stripHostPort(h.MyHostname)

	host = reqHost
	if host == "" {
		host = myHost
	}
	if host == "" {
		host = primaryDomain
	}
	if host == "" {
		host = "localhost"
	}

	contactEmail = strings.TrimSpace(cfg.ContactEmail)
	if contactEmail == "" {
		domainForContact := primaryDomain
		if domainForContact == "" {
			domainForContact = host
		}
		contactEmail = "postmaster@" + domainForContact
	}
	return siteName, host, contactEmail
}

func stripHostPort(raw string) string {
	s := strings.TrimSpace(raw)
	if s == "" {
		return ""
	}
	if h, _, err := net.SplitHostPort(s); err == nil {
		s = h
	}
	s = strings.Trim(s, "[]")
	if strings.ContainsAny(s, " \t\r\n/\\<>\"'") {
		return ""
	}
	return s
}

func resolvePrivacyLang(c *gin.Context) string {
	if c == nil || c.Request == nil {
		return "en"
	}
	q := strings.ToLower(strings.TrimSpace(c.Query("lang")))
	switch {
	case strings.HasPrefix(q, "zh"):
		return "zh-CN"
	case strings.HasPrefix(q, "en"):
		return "en"
	}
	al := strings.ToLower(c.GetHeader("Accept-Language"))
	if strings.Contains(al, "zh") {
		return "zh-CN"
	}
	return "en"
}

func validatePrivacyPolicyInput(in PrivacyPolicyConfig) (PrivacyPolicyConfig, string) {
	contact := strings.TrimSpace(in.ContactEmail)
	if contact != "" {
		if len(contact) > privacyPolicyMaxEmailLen || strings.ContainsAny(contact, "\r\n<>\"' ") {
			return PrivacyPolicyConfig{}, "INVALID_CONTACT_EMAIL"
		}
		addr, err := mail.ParseAddress(contact)
		if err != nil || addr == nil || addr.Address != contact || !strings.Contains(contact, "@") {
			return PrivacyPolicyConfig{}, "INVALID_CONTACT_EMAIL"
		}
	}
	md := strings.ReplaceAll(in.CustomMarkdown, "\r\n", "\n")
	md = strings.ReplaceAll(md, "\r", "\n")
	md = strings.TrimSpace(md)
	if len(md) > privacyPolicyMaxBytes {
		return PrivacyPolicyConfig{}, "PRIVACY_POLICY_TOO_LARGE"
	}
	return PrivacyPolicyConfig{
		ContactEmail:   contact,
		CustomMarkdown: md,
		UpdatedAt:      time.Now().UTC().Format("2006-01-02"),
	}, ""
}

// Get returns the current privacy policy settings for /console/system.
func (h *PrivacyPolicyHandler) Get(c *gin.Context) {
	st := h.readStore(c)
	cfg, err := h.loadConfig(c.Request.Context(), st)
	if err != nil {
		authError(c, http.StatusInternalServerError, "DB_ERROR")
		return
	}
	siteName, _, effectiveContact := h.resolveSiteIdentity(c, cfg)
	c.JSON(http.StatusOK, gin.H{
		"contact_email":           cfg.ContactEmail,
		"custom_markdown":         cfg.CustomMarkdown,
		"effective_contact_email": effectiveContact,
		"effective_site_name":     siteName,
		"public_url":              "/privacy",
		"updated_at":              cfg.UpdatedAt,
	})
}

// Put updates the platform privacy policy settings from /console/system.
func (h *PrivacyPolicyHandler) Put(c *gin.Context) {
	// Platform-wide policy must not be writable by a domain-scoped admin.
	if !requireAllDomainsScope(c) {
		return
	}
	var in PrivacyPolicyConfig
	if err := c.ShouldBindJSON(&in); err != nil {
		authError(c, http.StatusBadRequest, "INVALID_PARAMS")
		return
	}
	clean, code := validatePrivacyPolicyInput(in)
	if code != "" {
		authError(c, http.StatusBadRequest, code)
		return
	}
	raw, err := json.Marshal(clean)
	if err != nil {
		authError(c, http.StatusInternalServerError, "INTERNAL_ERROR")
		return
	}
	st := h.readStore(c)
	if st == nil {
		authError(c, http.StatusServiceUnavailable, "DB_ERROR")
		return
	}
	if err := st.PlatformUpsertSetting(c.Request.Context(), store.PlatformUpsertSettingParams{
		Key:   privacyPolicySettingKey,
		Value: raw,
	}); err != nil {
		authError(c, http.StatusInternalServerError, "DB_ERROR")
		return
	}
	siteName, _, effectiveContact := h.resolveSiteIdentity(c, clean)
	c.JSON(http.StatusOK, gin.H{
		"contact_email":           clean.ContactEmail,
		"custom_markdown":         clean.CustomMarkdown,
		"effective_contact_email": effectiveContact,
		"effective_site_name":     siteName,
		"public_url":              "/privacy",
		"updated_at":              clean.UpdatedAt,
	})
}

// PublicPage renders GET /privacy as a self-contained, crawler-friendly HTML5 page.
func (h *PrivacyPolicyHandler) PublicPage(c *gin.Context) {
	st := h.readStore(c)
	cfg, _ := h.loadConfig(c.Request.Context(), st)
	lang := resolvePrivacyLang(c)
	siteName, host, contactEmail := h.resolveSiteIdentity(c, cfg)
	updatedAt := strings.TrimSpace(cfg.UpdatedAt)
	if updatedAt == "" {
		updatedAt = privacyPolicyDefaultDate
	}

	var bodyHTML string
	switch {
	case strings.TrimSpace(cfg.CustomMarkdown) != "":
		bodyHTML = renderSafePrivacyMarkdown(cfg.CustomMarkdown)
	case lang == "zh-CN":
		bodyHTML = renderDefaultPrivacyZH(siteName, host, contactEmail)
	default:
		bodyHTML = renderDefaultPrivacyEN(siteName, host, contactEmail)
	}

	pageHTML := renderPrivacyDocument(lang, siteName, host, contactEmail, updatedAt, bodyHTML)

	c.Header("Content-Type", "text/html; charset=utf-8")
	c.Header("Cache-Control", "no-cache")
	c.Header("X-Content-Type-Options", "nosniff")
	c.Header("Content-Security-Policy", privacyPolicyCSPHeaderVal)
	c.String(http.StatusOK, pageHTML)
}

func renderPrivacyDocument(lang, siteName, host, contactEmail, updatedAt, bodyHTML string) string {
	escSite := html.EscapeString(siteName)
	escHost := html.EscapeString(host)
	escEmail := html.EscapeString(contactEmail)
	escDate := html.EscapeString(updatedAt)

	title := escSite + " — Privacy Policy"
	heading := "Privacy Policy"
	metaLine := fmt.Sprintf("Service: %s (%s) · Last updated: %s", escSite, escHost, escDate)
	backLabel := "Sign in"
	contactLabel := "Contact"
	zhClass, enClass := "", " active"
	if lang == "zh-CN" {
		title = escSite + " — 隐私政策"
		heading = "隐私政策"
		metaLine = fmt.Sprintf("服务实例：%s（%s）· 更新日期：%s", escSite, escHost, escDate)
		backLabel = "返回登录"
		contactLabel = "联系管理员"
		zhClass, enClass = " active", ""
	}

	return fmt.Sprintf(`<!doctype html>
<html lang="%s">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>%s</title>
  <style>
    :root {
      color-scheme: light dark;
      --bg: #f8f6f2;
      --surface: #ffffff;
      --ink: #1c1917;
      --muted: #57534e;
      --border: #e7e3dc;
      --accent: #1d4ed8;
      --code-bg: #f3f0ea;
    }
    @media (prefers-color-scheme: dark) {
      :root {
        --bg: #141210;
        --surface: #1c1a17;
        --ink: #f5f2ec;
        --muted: #a8a29e;
        --border: #2e2a25;
        --accent: #60a5fa;
        --code-bg: #26231f;
      }
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 32px 16px 64px;
      background: var(--bg);
      color: var(--ink);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Noto Sans SC", Roboto, sans-serif;
      font-size: 15px;
      line-height: 1.7;
    }
    .wrap {
      max-width: 780px;
      margin: 0 auto;
    }
    .topbar {
      display: flex;
      justify-content: space-between;
      align-items: center;
      gap: 12px;
      flex-wrap: wrap;
      margin-bottom: 18px;
      font-size: 13px;
      color: var(--muted);
    }
    .topbar a {
      color: var(--muted);
      text-decoration: none;
    }
    .topbar a:hover {
      color: var(--ink);
      text-decoration: underline;
    }
    .lang-switch {
      display: inline-flex;
      gap: 8px;
      align-items: center;
    }
    .lang-switch a.active {
      color: var(--ink);
      font-weight: 600;
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 32px 36px;
    }
    h1 {
      margin: 0 0 6px;
      font-size: 26px;
      line-height: 1.3;
      letter-spacing: -0.02em;
    }
    .meta {
      margin: 0 0 24px;
      font-size: 13px;
      color: var(--muted);
      padding-bottom: 16px;
      border-bottom: 1px solid var(--border);
    }
    h2 {
      margin: 26px 0 10px;
      font-size: 17px;
      line-height: 1.4;
    }
    h3 {
      margin: 18px 0 8px;
      font-size: 15px;
    }
    p { margin: 0 0 12px; }
    ul, ol {
      margin: 0 0 14px;
      padding-left: 22px;
    }
    li { margin-bottom: 6px; }
    code {
      font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      font-size: 0.9em;
      background: var(--code-bg);
      padding: 1px 5px;
      border-radius: 4px;
    }
    a { color: var(--accent); }
    .footer {
      margin-top: 28px;
      padding-top: 16px;
      border-top: 1px solid var(--border);
      font-size: 13px;
      color: var(--muted);
      display: flex;
      justify-content: space-between;
      flex-wrap: wrap;
      gap: 8px;
    }
    @media (max-width: 640px) {
      body { padding: 18px 12px 40px; }
      .card { padding: 22px 18px; }
    }
  </style>
</head>
<body>
  <div class="wrap">
    <nav class="topbar" aria-label="Navigation">
      <a href="/login">&larr; %s</a>
      <div class="lang-switch">
        <a href="/privacy?lang=zh-CN" class="%s">中文</a>
        <span>/</span>
        <a href="/privacy?lang=en" class="%s">English</a>
      </div>
    </nav>
    <main class="card">
      <h1>%s</h1>
      <p class="meta">%s</p>
      <article>%s</article>
      <footer class="footer">
        <span>%s: <a href="mailto:%s">%s</a></span>
        <span>%s</span>
      </footer>
    </main>
  </div>
</body>
</html>
`, html.EscapeString(lang), title, backLabel, zhClass, enClass, heading, metaLine, bodyHTML, contactLabel, escEmail, escEmail, escHost)
}

func renderDefaultPrivacyZH(siteName, host, contactEmail string) string {
	escSite := html.EscapeString(siteName)
	escHost := html.EscapeString(host)
	escEmail := html.EscapeString(contactEmail)
	return fmt.Sprintf(`
<h2>1. 自托管架构与数据控制者</h2>
<p><strong>%s</strong>（部署域名：<code>%s</code>）是由本组织或实例管理员自主托管运行的开源企业邮箱与团队工作台（基于 urMail）。您在本实例中产生或同步的所有数据均仅存储于本实例管理员控制的服务器与数据库中，不会上传至 urMail 上游项目方或无关第三方。</p>

<h2>2. 我们收集与处理的数据</h2>
<ul>
  <li><strong>账号与认证数据</strong>：邮箱地址、密码哈希、多因素认证（MFA/TOTP）凭据、登录会话记录及安全审计日志。</li>
  <li><strong>工作台业务数据</strong>：您的邮件正文与附件、日历日程、通讯录联系人、任务与笔记内容。</li>
  <li><strong>可选外部邮箱与插件数据</strong>：当您主动绑定外部邮箱（如 Gmail、Outlook / Microsoft 365 或 IMAP/SMTP）或启用可选插件时，系统会加密保存授权令牌（OAuth Access/Refresh Token）或服务器凭据，并在本地缓存同步后的邮件与文件夹索引以提供统一收件箱与检索体验。</li>
</ul>

<h2>3. Google API 用户数据政策声明（Limited Use）</h2>
<p>当您主动连接 Gmail 账号时，本实例使用与传输来自 Google API 的任何信息均严格遵守 <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer">Google API Services User Data Policy</a>，包括其中的 <strong>Limited Use（受限使用）</strong> 要求：</p>
<ul>
  <li>所请求的权限（<code>https://mail.google.com/</code>、<code>openid</code>、<code>email</code>、<code>profile</code>）仅用于在本自托管工作台内为您同步、阅读、搜索、整理与发送邮件。</li>
  <li>我们<strong>绝不会</strong>将您的 Google 用户数据用于广告投放、向第三方出售或转让，也<strong>不会</strong>用于训练通用人工智能或机器学习模型。</li>
  <li>除非得到您的明确同意、为提供您主动触发的邮件同步功能所必需，或基于适用法律法规的强制要求，我们不会允许人工查阅您的邮件内容。</li>
</ul>

<h2>4. 数据存储、安全与留存</h2>
<ul>
  <li>所有 Web 访问、OAuth 回调与邮件传输均通过 HTTPS / TLS 加密。</li>
  <li>OAuth 令牌、外部邮箱密码及插件密钥在数据库中以加密形式静态存储，控制台管理操作遵循细粒度 RBAC 权限控制并写入不可篡改审计日志。</li>
  <li>回收站中的已删除项目按系统策略定期清理（默认 30 天）；完整数据保留期与备份策略由本实例管理员依据组织规范执行。</li>
</ul>

<h2>5. 您的权利与撤销授权</h2>
<ul>
  <li><strong>解除外部邮箱绑定</strong>：您可随时在工作台「外部邮箱账号」页面移除已绑定的 Gmail / Outlook / IMAP 账号，移除后本实例会立即删除对应的本地 OAuth 令牌与同步缓存（不会删除您在原邮箱服务商处的远程邮件）。</li>
  <li><strong>撤销 Google 授权</strong>：您也可随时前往 <a href="https://myaccount.google.com/permissions" rel="noopener noreferrer">Google 账号安全与第三方访问权限页面</a> 撤销本应用的访问权限。</li>
  <li><strong>数据导出与账号删除</strong>：如需导出或彻底删除您在本实例中的邮箱账号及相关数据，请联系本实例管理员。</li>
</ul>

<h2>6. 联系方式</h2>
<p>如对本隐私政策或您在本实例中的数据处理有任何疑问，请联系实例管理员：<a href="mailto:%s">%s</a>。</p>
`, escSite, escHost, escEmail, escEmail)
}

func renderDefaultPrivacyEN(siteName, host, contactEmail string) string {
	escSite := html.EscapeString(siteName)
	escHost := html.EscapeString(host)
	escEmail := html.EscapeString(contactEmail)
	return fmt.Sprintf(`
<h2>1. Self-Hosted Architecture &amp; Data Controller</h2>
<p><strong>%s</strong> (hosted at <code>%s</code>) is a self-hosted email and team workspace instance powered by urMail and operated by your organization or instance administrator. All data created in or synced to this workspace is stored exclusively on infrastructure controlled by the instance operator and is never sent to urMail upstream maintainers.</p>

<h2>2. Data We Collect &amp; Process</h2>
<ul>
  <li><strong>Account &amp; Authentication Data</strong>: mailbox address, password hashes, MFA/TOTP credentials, active session metadata, and security audit logs.</li>
  <li><strong>Workspace Content</strong>: emails, attachments, calendar events, contacts, tasks, and notes stored in your mailbox and workspace.</li>
  <li><strong>Optional External Mail &amp; Plugin Data</strong>: when you explicitly connect an external account (such as Gmail, Outlook / Microsoft 365, or IMAP/SMTP), the instance stores encrypted OAuth tokens or server credentials and caches synced messages locally to provide unified inbox and search functionality.</li>
</ul>

<h2>3. Google API Services User Data Policy (Limited Use Disclosure)</h2>
<p>This application&rsquo;s use and transfer to any other app of information received from Google APIs strictly adheres to the <a href="https://developers.google.com/terms/api-services-user-data-policy" rel="noopener noreferrer">Google API Services User Data Policy</a>, including the <strong>Limited Use</strong> requirements:</p>
<ul>
  <li>Requested scopes (<code>https://mail.google.com/</code>, <code>openid</code>, <code>email</code>, <code>profile</code>) are used solely to synchronize, read, search, organize, and send emails within your self-hosted workspace at your direction.</li>
  <li>Google user data is <strong>never</strong> sold, used for advertising, or used to train generalized AI or machine-learning models.</li>
  <li>Human access to your email data is prohibited except with your explicit consent, when necessary for security/abuse investigation, or as required by applicable law.</li>
</ul>

<h2>4. Data Storage, Security &amp; Retention</h2>
<ul>
  <li>Web traffic, OAuth callbacks, and mail transport are protected with HTTPS / TLS encryption in transit.</li>
  <li>OAuth tokens, external account credentials, and secrets are encrypted at rest; administrative actions are governed by role-based access control (RBAC) and recorded in tamper-evident audit logs.</li>
  <li>Deleted items in Trash are purged according to retention policy (30 days by default); backup retention is managed by your instance administrator.</li>
</ul>

<h2>5. Your Rights, Disconnecting &amp; Revocation</h2>
<ul>
  <li><strong>Disconnect External Accounts</strong>: you can remove any linked Gmail, Outlook, or IMAP account at any time from the External Mail Accounts page in your workspace. Removing an account immediately deletes stored OAuth tokens and local sync caches without deleting messages on the remote provider.</li>
  <li><strong>Revoke Google Access</strong>: you may also revoke this application&rsquo;s access at any time from your <a href="https://myaccount.google.com/permissions" rel="noopener noreferrer">Google Account Permissions</a> page.</li>
  <li><strong>Export &amp; Deletion</strong>: contact your instance administrator to request account export or permanent deletion of your mailbox data.</li>
</ul>

<h2>6. Contact Information</h2>
<p>If you have questions about this Privacy Policy or how data is handled on this instance, please contact the instance administrator at <a href="mailto:%s">%s</a>.</p>
`, escSite, escHost, escEmail, escEmail)
}

var (
	mdInlineLinkRe = regexp.MustCompile(`\[([^\]]+)\]\(([^)\s]+)\)`)
	mdInlineCodeRe = regexp.MustCompile("`([^`]+)`")
	mdInlineBoldRe = regexp.MustCompile(`\*\*([^*]+)\*\*`)
	mdOrderedRe    = regexp.MustCompile(`^\d+\.\s+(.*)$`)
)

// renderSafePrivacyMarkdown renders a safe subset of Markdown to HTML.
// All raw input is HTML-escaped before inline formatting, and links are
// restricted to http://, https://, and mailto: schemes.
func renderSafePrivacyMarkdown(src string) string {
	lines := strings.Split(strings.ReplaceAll(src, "\r\n", "\n"), "\n")
	var out strings.Builder
	var para []string
	listMode := "" // "", "ul", "ol"

	flushPara := func() {
		if len(para) == 0 {
			return
		}
		out.WriteString("<p>")
		out.WriteString(renderSafeInline(strings.Join(para, "<br />")))
		out.WriteString("</p>\n")
		para = nil
	}
	closeList := func() {
		if listMode != "" {
			out.WriteString("</")
			out.WriteString(listMode)
			out.WriteString(">\n")
			listMode = ""
		}
	}

	for _, raw := range lines {
		line := strings.TrimSpace(raw)
		if line == "" {
			flushPara()
			closeList()
			continue
		}
		if strings.HasPrefix(line, "### ") {
			flushPara()
			closeList()
			out.WriteString("<h3>")
			out.WriteString(renderSafeInline(strings.TrimSpace(strings.TrimPrefix(line, "### "))))
			out.WriteString("</h3>\n")
			continue
		}
		if strings.HasPrefix(line, "## ") {
			flushPara()
			closeList()
			out.WriteString("<h2>")
			out.WriteString(renderSafeInline(strings.TrimSpace(strings.TrimPrefix(line, "## "))))
			out.WriteString("</h2>\n")
			continue
		}
		if strings.HasPrefix(line, "# ") {
			flushPara()
			closeList()
			out.WriteString("<h2>")
			out.WriteString(renderSafeInline(strings.TrimSpace(strings.TrimPrefix(line, "# "))))
			out.WriteString("</h2>\n")
			continue
		}
		if strings.HasPrefix(line, "- ") || strings.HasPrefix(line, "* ") {
			flushPara()
			if listMode != "ul" {
				closeList()
				out.WriteString("<ul>\n")
				listMode = "ul"
			}
			out.WriteString("<li>")
			out.WriteString(renderSafeInline(strings.TrimSpace(line[2:])))
			out.WriteString("</li>\n")
			continue
		}
		if m := mdOrderedRe.FindStringSubmatch(line); m != nil {
			flushPara()
			if listMode != "ol" {
				closeList()
				out.WriteString("<ol>\n")
				listMode = "ol"
			}
			out.WriteString("<li>")
			out.WriteString(renderSafeInline(strings.TrimSpace(m[1])))
			out.WriteString("</li>\n")
			continue
		}
		closeList()
		para = append(para, line)
	}
	flushPara()
	closeList()
	return out.String()
}

func renderSafeInline(raw string) string {
	// Split on line-break markers inserted by flushPara so each line is escaped safely.
	parts := strings.Split(raw, "<br />")
	for i, part := range parts {
		escaped := html.EscapeString(part)
		escaped = mdInlineCodeRe.ReplaceAllString(escaped, "<code>$1</code>")
		escaped = mdInlineBoldRe.ReplaceAllString(escaped, "<strong>$1</strong>")
		escaped = mdInlineLinkRe.ReplaceAllStringFunc(escaped, func(match string) string {
			sub := mdInlineLinkRe.FindStringSubmatch(match)
			if len(sub) != 3 {
				return match
			}
			label := sub[1]
			href := html.UnescapeString(sub[2])
			lower := strings.ToLower(strings.TrimSpace(href))
			if !strings.HasPrefix(lower, "https://") &&
				!strings.HasPrefix(lower, "http://") &&
				!strings.HasPrefix(lower, "mailto:") {
				return label
			}
			return fmt.Sprintf(`<a href="%s" rel="noopener noreferrer">%s</a>`, html.EscapeString(href), label)
		})
		parts[i] = escaped
	}
	return strings.Join(parts, "<br />")
}
