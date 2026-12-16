package handlers

import (
	"context"
	"database/sql"
	"errors"
	"net/http"
	"slices"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/db/isolation"
	"github.com/bushixiucai/urmail/internal/domain/panelpassword"
	"github.com/bushixiucai/urmail/internal/domain/passwordwork"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
)

// Account model: a console administrator and its mailbox are ONE account.
// public.mailboxes.password_hash is the only credential that is ever verified.
// public.users.password_hash is a derived copy that is refreshed from the
// verified plaintext (on every login that finds it stale and on every password
// change) so that console sessions, which are bound to the users row, stay
// consistent. An administrator without an active mailbox cannot authenticate.

// linkedMailbox is the active mailbox that carries an administrator's credential.
type linkedMailbox struct {
	ID           int64
	TenantID     int64
	Address      string
	PasswordHash string
}

func (h *AuthHandler) accountLinkEnabled() bool {
	return h != nil && h.PlatformPool != nil && h.PlatformPool.Pool != nil
}

func platformScoped(ctx context.Context) context.Context {
	return isolation.WithScope(ctx, isolation.ScopeContext{Scope: isolation.ScopePlatform})
}

// resolveLinkedMailbox returns the active mailbox explicitly bound to the
// administrator through identity.admin_profiles.mailbox_id. An address match
// alone is never proof of ownership: auto-binding an unbound administrator to
// a same-address mailbox lets whoever can create that mailbox take over the
// administrator's console account.
func resolveLinkedMailbox(ctx context.Context, pool *db.Pool, userID int64, _ string) (linkedMailbox, bool, error) {
	if pool == nil || pool.Pool == nil || userID <= 0 {
		return linkedMailbox{}, false, nil
	}
	ctx = platformScoped(ctx)
	var mb linkedMailbox
	err := pool.QueryRow(ctx, `
		SELECT m.id, m.tenant_id, m.address, m.password_hash
		FROM public.mailboxes m
		JOIN identity.admin_profiles ap ON ap.user_id = $1 AND ap.mailbox_id = m.id
		WHERE m.status = 'active'
		ORDER BY m.id ASC
		LIMIT 1`, userID).Scan(&mb.ID, &mb.TenantID, &mb.Address, &mb.PasswordHash)
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, sql.ErrNoRows) {
		// A mailbox whose system-managed owner (mailboxes.user_id) is this user
		// is an explicit ownership link: the column is only set by the platform
		// (mailbox provisioning or the hardened BindMailbox, which requires the
		// caller to own the identity) and can never be claimed by registering a
		// colliding address, unlike the removed email auto-link.
		err = pool.QueryRow(ctx, `
			SELECT m.id, m.tenant_id, m.address, m.password_hash
			FROM public.mailboxes m
			WHERE m.user_id = $1 AND m.status = 'active'
			ORDER BY m.id ASC
			LIMIT 1`, userID).Scan(&mb.ID, &mb.TenantID, &mb.Address, &mb.PasswordHash)
	}
	if errors.Is(err, pgx.ErrNoRows) || errors.Is(err, sql.ErrNoRows) {
		return linkedMailbox{}, false, nil
	}
	if err != nil {
		return linkedMailbox{}, false, err
	}
	return mb, true, nil
}

// mailboxPasswordMatches verifies a plaintext against a mailbox credential hash
// (SHA512-CRYPT or argon2id). The second result is false when a response has
// already been written.
func mailboxPasswordMatches(c *gin.Context, password, hash string) (matches, available bool) {
	return panelPasswordMatches(c, password, hash)
}

// syncAdminPasswordHash refreshes the derived users.password_hash from a
// plaintext that was just verified against the mailbox credential. It reports
// whether the stored copy had diverged and was rewritten. A rewrite is a real
// credential change for the console: older console sessions are revoked by the
// credential_version trigger.
func syncAdminPasswordHash(ctx context.Context, pool *db.Pool, userID int64, usersHash, password string) (bool, error) {
	if pool == nil || pool.Pool == nil || userID <= 0 {
		return false, nil
	}
	same, err := panelpassword.VerifyContext(ctx, password, usersHash)
	if err != nil {
		return false, err
	}
	if same {
		return false, nil
	}
	newHash, err := panelpassword.HashContext(ctx, password)
	if err != nil {
		return false, err
	}
	pctx := platformScoped(ctx)
	tx, err := pool.PlatformTx(pctx)
	if err != nil {
		return false, err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	tag, err := tx.Exec(ctx,
		`UPDATE public.users SET password_hash = $2, password_changed_at = now() WHERE id = $1 AND password_hash = $3`,
		userID, newHash, usersHash)
	if err != nil {
		return false, err
	}
	if tag.RowsAffected() == 0 {
		return false, nil
	}
	if err = tx.Commit(ctx); err != nil {
		return false, err
	}
	return true, nil
}

// verifyAdminPassword is the single password check for console administrators.
// It authenticates against the administrator's mailbox credential and then keeps
// the derived users copy in step. An administrator with no active mailbox never
// matches. healed reports that users.password_hash was rewritten, so callers
// holding a users row must re-read it. When no platform pool is configured
// (unit tests with fake stores) it falls back to the users hash.
func (h *AuthHandler) verifyAdminPassword(c *gin.Context, userID int64, email, usersHash, password string) (matches, available, healed bool) {
	if !h.accountLinkEnabled() {
		m, a := panelPasswordMatches(c, password, usersHash)
		return m, a, false
	}
	ctx := c.Request.Context()
	mb, found, err := resolveLinkedMailbox(ctx, h.PlatformPool, userID, email)
	if err != nil {
		authError(c, http.StatusServiceUnavailable, "DB_ERROR")
		return false, false, false
	}
	if !found {
		// Same cost as a real verification so a missing mailbox is not observable.
		if _, ok := mailboxPasswordMatches(c, password, dummyMailboxPasswordHash); !ok {
			return false, false, false
		}
		return false, true, false
	}
	m, ok := mailboxPasswordMatches(c, password, mb.PasswordHash)
	if !ok {
		return false, false, false
	}
	if !m {
		return false, true, false
	}
	healed, err = syncAdminPasswordHash(ctx, h.PlatformPool, userID, usersHash, password)
	if err != nil {
		if errors.Is(err, passwordwork.ErrBusy) {
			authError(c, http.StatusTooManyRequests, "AUTH_RATE_LIMITED")
		} else {
			authError(c, http.StatusServiceUnavailable, "DB_ERROR")
		}
		return false, false, false
	}
	return true, true, healed
}

// setLinkedMailboxPassword writes a new mailbox credential for an administrator
// and revokes the mailbox sessions that were bound to the previous one.
func setLinkedMailboxPassword(ctx context.Context, pool *db.Pool, mailboxID int64, mailboxHash string) error {
	if pool == nil || pool.Pool == nil || mailboxID <= 0 || mailboxHash == "" {
		return nil
	}
	tx, err := pool.PlatformTx(platformScoped(ctx))
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx,
		`UPDATE public.mailboxes SET password_hash = $2, credential_version = credential_version + 1, updated_at = now() WHERE id = $1`,
		mailboxID, mailboxHash); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx,
		`UPDATE public.mailbox_sessions SET revoked_at = COALESCE(revoked_at, now()) WHERE mailbox_id = $1 AND revoked_at IS NULL`,
		mailboxID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// mirrorMailboxPasswordToAdmins refreshes users.password_hash for every
// administrator bound to the mailbox after the mailbox password was changed
// from the mailbox side. Console sessions of those administrators are revoked
// through the credential_version trigger, because the account password changed.
func mirrorMailboxPasswordToAdmins(ctx context.Context, pool *db.Pool, mailboxID int64, newPassword string) error {
	if pool == nil || pool.Pool == nil || mailboxID <= 0 || newPassword == "" {
		return nil
	}
	hash, err := panelpassword.HashContext(ctx, newPassword)
	if err != nil {
		return err
	}
	tx, err := pool.PlatformTx(platformScoped(ctx))
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx,
		`UPDATE public.users u
		 SET password_hash = $2, password_changed_at = now()
		 WHERE u.id IN (
		     SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = $1
		     UNION
		     SELECT m.user_id FROM public.mailboxes m WHERE m.id = $1 AND m.user_id > 0
		 )`,
		mailboxID, hash); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// boundAdminPrivilege is the RBAC profile of an administrator explicitly bound
// to a mailbox. Mailbox-side credential or lifecycle changes must not be able
// to take over (or lock out) an administrator that outranks the caller.
type boundAdminPrivilege struct {
	UserID           int64
	IsSuperAdmin     bool
	Permissions      []string
	DomainScope      string
	AllowedDomainIDs []int64
}

func boundAdminsForMailbox(ctx context.Context, pool *db.Pool, mailboxID int64) ([]boundAdminPrivilege, error) {
	if pool == nil || pool.Pool == nil || mailboxID <= 0 {
		return nil, nil
	}
	ctx = platformScoped(ctx)
	rows, err := pool.Query(ctx, `
		SELECT user_id, is_super_admin, permissions, domain_scope
		FROM identity.admin_profiles
		WHERE mailbox_id = $1
		   OR user_id IN (
		       SELECT m.user_id FROM public.mailboxes m WHERE m.id = $1 AND m.user_id > 0
		   )
		ORDER BY user_id ASC`, mailboxID)
	if err != nil {
		return nil, err
	}
	var bound []boundAdminPrivilege
	for rows.Next() {
		var item boundAdminPrivilege
		if scanErr := rows.Scan(&item.UserID, &item.IsSuperAdmin, &item.Permissions, &item.DomainScope); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		bound = append(bound, item)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	for i := range bound {
		if bound[i].IsSuperAdmin || bound[i].DomainScope != rbac.DomainScopeSelected {
			continue
		}
		scopeRows, qErr := pool.Query(ctx,
			`SELECT domain_id FROM identity.admin_domain_scopes WHERE user_id = $1 ORDER BY domain_id ASC`,
			bound[i].UserID)
		if qErr != nil {
			return nil, qErr
		}
		for scopeRows.Next() {
			var did int64
			if scanErr := scopeRows.Scan(&did); scanErr != nil {
				scopeRows.Close()
				return nil, scanErr
			}
			bound[i].AllowedDomainIDs = append(bound[i].AllowedDomainIDs, did)
		}
		scopeRows.Close()
		if err := scopeRows.Err(); err != nil {
			return nil, err
		}
	}
	return bound, nil
}

func callerOutranksBoundAdmins(c *gin.Context, bound []boundAdminPrivilege) bool {
	if len(bound) == 0 {
		return true
	}
	access := middleware.GetAdminAccess(c)
	if access == nil {
		return false
	}
	for _, target := range bound {
		if !callerOutranksAdmin(access, target) {
			return false
		}
	}
	return true
}

func callerOutranksAdmin(access *middleware.AdminAccess, target boundAdminPrivilege) bool {
	if access == nil {
		return false
	}
	// Resetting your own bound mailbox is not a takeover of another principal.
	if access.UserID > 0 && access.UserID == target.UserID {
		return true
	}
	if access.IsSuperAdmin {
		return true
	}
	if target.IsSuperAdmin {
		return false
	}
	callerPerms := rbac.EffectivePermissions(access.IsSuperAdmin, access.Permissions)
	targetPerms := rbac.EffectivePermissions(target.IsSuperAdmin, target.Permissions)
	for _, perm := range targetPerms {
		if !slices.Contains(callerPerms, perm) {
			return false
		}
	}
	if !domainScopeSubset(access, target.DomainScope, target.AllowedDomainIDs) {
		return false
	}
	// A peer with identical permissions and domain scope must not be able to
	// reset the other administrator's account password; the caller must be
	// strictly stronger in permissions or domain coverage.
	return len(callerPerms) > len(targetPerms) || domainScopeStrictlyWider(access, target)
}

func domainScopeStrictlyWider(access *middleware.AdminAccess, target boundAdminPrivilege) bool {
	if access == nil {
		return false
	}
	if access.IsSuperAdmin {
		return true
	}
	if access.DomainScope != rbac.DomainScopeSelected {
		return target.DomainScope == rbac.DomainScopeSelected
	}
	if target.DomainScope != rbac.DomainScopeSelected {
		return false
	}
	return countUniqueDomainIDs(access.AllowedDomainIDs) > countUniqueDomainIDs(target.AllowedDomainIDs)
}

func countUniqueDomainIDs(ids []int64) int {
	seen := make(map[int64]struct{}, len(ids))
	for _, id := range ids {
		if id > 0 {
			seen[id] = struct{}{}
		}
	}
	return len(seen)
}

// revokeMailboxBoundAccess revokes every principal credential derived from a
// mailbox that is being disabled or deleted: bound administrators lose their
// panel sessions and API keys, the mailbox loses its PATs, and every mailbox
// session/ticket is invalidated.
func revokeMailboxBoundAccess(ctx context.Context, pool *db.Pool, mailboxID int64) error {
	if pool == nil || pool.Pool == nil || mailboxID <= 0 {
		return nil
	}
	tx, err := pool.PlatformTx(platformScoped(ctx))
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err = tx.Exec(ctx, `
		UPDATE public.users u
		SET credential_version = u.credential_version + 1
		WHERE u.id IN (
			SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = $1
			UNION
			SELECT m.user_id FROM public.mailboxes m WHERE m.id = $1 AND m.user_id > 0
		)`, mailboxID); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `
		DELETE FROM public.sessions
		WHERE user_id IN (
			SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = $1
			UNION
			SELECT m.user_id FROM public.mailboxes m WHERE m.id = $1 AND m.user_id > 0
		)`, mailboxID); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `
		UPDATE identity.api_keys
		SET revoked_at = COALESCE(revoked_at, now())
		WHERE revoked_at IS NULL
		  AND created_by_user_id IN (
			SELECT ap.user_id FROM identity.admin_profiles ap WHERE ap.mailbox_id = $1
			UNION
			SELECT m.user_id FROM public.mailboxes m WHERE m.id = $1 AND m.user_id > 0
		  )`, mailboxID); err != nil {
		return err
	}
	if _, err = tx.Exec(ctx, `
		UPDATE identity.personal_access_tokens
		SET revoked_at = COALESCE(revoked_at, now())
		WHERE mailbox_id = $1 AND revoked_at IS NULL`, mailboxID); err != nil {
		return err
	}
	if err = revokeMailboxOAuthTx(ctx, tx, mailboxID); err != nil {
		return err
	}
	if err = revokeMailboxSessionsTx(ctx, tx, mailboxID); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// revokeMailboxOAuthTx terminates OAuth grants bound to a mailbox (directly or
// through its primary account profile) so tokens cannot become valid again if
// the mailbox is later re-enabled or restored.
func revokeMailboxOAuthTx(ctx context.Context, tx pgx.Tx, mailboxID int64) error {
	if _, err := tx.Exec(ctx, `
		UPDATE identity.oauth_tokens
		SET revoked_at = COALESCE(revoked_at, now())
		WHERE revoked_at IS NULL
		  AND (
		      mailbox_id = $1
		      OR account_profile_id IN (
		          SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = $1
		      )
		  )`, mailboxID); err != nil {
		return err
	}
	if _, err := tx.Exec(ctx, `
		UPDATE identity.oauth_authorization_codes
		SET consumed_at = COALESCE(consumed_at, now())
		WHERE consumed_at IS NULL
		  AND (
		      mailbox_id = $1
		      OR account_profile_id IN (
		          SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = $1
		      )
		  )`, mailboxID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx, `
		UPDATE identity.oauth_device_codes
		SET status = 'expired'
		WHERE status = 'authorized'
		  AND (
		      mailbox_id = $1
		      OR account_profile_id IN (
		          SELECT id FROM mailbox.account_profiles WHERE primary_mailbox_id = $1
		      )
		  )`, mailboxID)
	return err
}

func revokeMailboxSessionsTx(ctx context.Context, tx pgx.Tx, mailboxID int64) error {
	if _, err := tx.Exec(ctx,
		`UPDATE public.mailbox_sessions
		 SET revoked_at = COALESCE(revoked_at, now()), imap_secret = ''
		 WHERE mailbox_id = $1 AND revoked_at IS NULL`, mailboxID); err != nil {
		return err
	}
	_, err := tx.Exec(ctx,
		`UPDATE public.mailbox_operation_tickets
		 SET consumed_at = COALESCE(consumed_at, now())
		 WHERE mailbox_id = $1 AND consumed_at IS NULL`, mailboxID)
	return err
}

func mailboxIDsForAdminTx(ctx context.Context, tx pgx.Tx, userID int64) ([]int64, error) {
	rows, err := tx.Query(ctx, `
		SELECT m.id, m.status
		FROM public.mailboxes m
		WHERE m.user_id = $1
		   OR m.id IN (
		       SELECT ap.mailbox_id FROM identity.admin_profiles ap
		       WHERE ap.user_id = $1 AND ap.mailbox_id IS NOT NULL
		   )
		ORDER BY m.id ASC
		FOR UPDATE`, userID)
	if err != nil {
		return nil, err
	}
	type mailboxState struct {
		id     int64
		status string
	}
	states := make([]mailboxState, 0, 4)
	for rows.Next() {
		var state mailboxState
		if scanErr := rows.Scan(&state.id, &state.status); scanErr != nil {
			rows.Close()
			return nil, scanErr
		}
		states = append(states, state)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	ids := make([]int64, 0, len(states))
	for _, state := range states {
		ids = append(ids, state.id)
		if state.status == "deleted" || state.status == "disabled" {
			continue
		}
		if _, err := tx.Exec(ctx,
			`UPDATE public.mailboxes SET status = 'disabled', updated_at = now() WHERE id = $1`,
			state.id); err != nil {
			return nil, err
		}
	}
	return ids, nil
}

// disableBoundMailboxesForAdminTx disables every mailbox bound to a disabled or
// deleted administrator in the same transaction and revokes its sessions,
// tickets and personal access tokens.
func disableBoundMailboxesForAdminTx(ctx context.Context, tx pgx.Tx, userID int64) error {
	ids, err := mailboxIDsForAdminTx(ctx, tx, userID)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if err := revokeMailboxSessionsTx(ctx, tx, id); err != nil {
			return err
		}
		if _, err := tx.Exec(ctx,
			`UPDATE identity.personal_access_tokens
			 SET revoked_at = COALESCE(revoked_at, now())
			 WHERE mailbox_id = $1 AND revoked_at IS NULL`, id); err != nil {
			return err
		}
		if err := revokeMailboxOAuthTx(ctx, tx, id); err != nil {
			return err
		}
	}
	return nil
}

// restoreBoundMailboxesForAdminTx reactivates mailboxes that were disabled only
// because their bound administrator was disabled and is now being re-enabled.
func restoreBoundMailboxesForAdminTx(ctx context.Context, tx pgx.Tx, userID int64) error {
	_, err := tx.Exec(ctx, `
		UPDATE public.mailboxes m
		SET status = 'active', updated_at = now()
		WHERE m.status = 'disabled'
		  AND (
		      m.user_id = $1
		      OR m.id IN (
		          SELECT ap.mailbox_id FROM identity.admin_profiles ap
		          WHERE ap.user_id = $1 AND ap.mailbox_id IS NOT NULL
		      )
		  )`, userID)
	return err
}

// revokeBoundMailboxSessionsForAdminTx invalidates the mailbox sessions of an
// administrator without disabling the mailbox (used by explicit session revoke).
func revokeBoundMailboxSessionsForAdminTx(ctx context.Context, tx pgx.Tx, userID int64) error {
	rows, err := tx.Query(ctx, `
		SELECT m.id
		FROM public.mailboxes m
		WHERE m.user_id = $1
		   OR m.id IN (
		       SELECT ap.mailbox_id FROM identity.admin_profiles ap
		       WHERE ap.user_id = $1 AND ap.mailbox_id IS NOT NULL
		   )
		ORDER BY m.id ASC`, userID)
	if err != nil {
		return err
	}
	ids := make([]int64, 0, 4)
	for rows.Next() {
		var id int64
		if scanErr := rows.Scan(&id); scanErr != nil {
			rows.Close()
			return scanErr
		}
		ids = append(ids, id)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return err
	}
	for _, id := range ids {
		if err := revokeMailboxSessionsTx(ctx, tx, id); err != nil {
			return err
		}
	}
	return nil
}

func revokeAdminAPIKeysTx(ctx context.Context, tx pgx.Tx, userID int64) error {
	_, err := tx.Exec(ctx, `
		UPDATE identity.api_keys
		SET revoked_at = COALESCE(revoked_at, now())
		WHERE created_by_user_id = $1 AND revoked_at IS NULL`, userID)
	return err
}
