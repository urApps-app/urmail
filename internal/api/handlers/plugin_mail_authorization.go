package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"slices"
	"strings"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/services/integration/plugin"
)

// DelegatedMailAllowed verifies the exact originating account link again
// before claiming a delivery. An active replacement link cannot inherit it.
func DelegatedMailAllowed(ctx context.Context, pool *db.Pool, pluginID string, linkID, mailboxID int64) (bool, error) {
	if pool == nil || pool.Pool == nil || pluginID == "" || linkID <= 0 || mailboxID <= 0 {
		return false, nil
	}
	const tenant = plugin.BuiltinTenantID
	access := plugin.NewPGWorkspaceAccessStore(pool.Pool)
	if ok, err := access.IsEnabled(ctx, plugin.AppPlugin, pluginID, tenant, mailboxID); err != nil || !ok {
		return false, err
	}
	if ok, err := access.HasDelegatedScopes(ctx, tenant, mailboxID, pluginID, []string{"mail:send"}); err != nil || !ok {
		return false, err
	}
	var recovery bool
	if err := pool.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM ops.recovery_mode_state WHERE id=1 AND active)`).Scan(&recovery); err != nil || recovery {
		return false, err
	}
	store := plugin.NewPGStore(pool.Pool)
	app, err := store.GetPlugin(ctx, pluginID)
	if errors.Is(err, plugin.ErrPluginNotFound) {
		return false, nil
	}
	if err != nil || !app.ApprovedByOperator || !slices.Contains(app.ApprovedScopes, "mail:send") {
		return false, err
	}
	link, err := store.GetAccountLink(ctx, tenant, linkID)
	if errors.Is(err, plugin.ErrAccountLinkNotFound) {
		return false, nil
	}
	if err != nil || link.PluginID != pluginID || link.MailboxID != mailboxID || !slices.Contains(link.DelegatedScopes, "mail:send") {
		return false, err
	}
	type policy struct {
		ContentPolicy string `json:"content_policy"`
	}
	var linkPolicy, appPolicy policy
	if len(link.Preferences) > 0 && json.Unmarshal(link.Preferences, &linkPolicy) != nil {
		return false, nil
	}
	if linkPolicy.ContentPolicy != "" && linkPolicy.ContentPolicy != "allow_send" {
		return false, nil
	}
	enc, err := store.GetConfigEncryptedV2(ctx, pluginID)
	if err != nil {
		return false, err
	}
	pepper := strings.TrimSpace(os.Getenv("URMAIL_PLUGIN_CONFIG_PEPPER"))
	if pepper == "" {
		pepper = strings.TrimSpace(os.Getenv("URMAIL_API_KEY_PEPPER"))
	}
	if pepper == "" {
		pepper = strings.TrimSpace(os.Getenv("URMAIL_PRINCIPAL_SECRET"))
	}
	plain, err := plugin.DecryptPluginConfig(pepper, enc)
	if err != nil {
		return false, err
	}
	if err = json.Unmarshal(plain, &appPolicy); err != nil {
		return false, err
	}
	return appPolicy.ContentPolicy == "allow_send", nil
}
