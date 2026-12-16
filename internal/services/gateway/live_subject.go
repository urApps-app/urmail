package gateway

import (
	"context"
	"strings"

	"github.com/jackc/pgx/v5/pgxpool"
)

// loadLiveAdminScope re-reads an API-key owner's current admin profile on every
// authentication: the live super-admin flag, domain scope, allowed domain ids
// and current permission list. A missing profile or suspended user is an error
// so callers fail closed instead of trusting creation-time authority.
func loadLiveAdminScope(ctx context.Context, pool *pgxpool.Pool, userID int64) (isSuperAdmin bool, domainScope string, allowedIDs []int64, permissions []string, err error) {
	if pool == nil || userID <= 0 {
		return false, "", nil, nil, nil
	}
	err = pool.QueryRow(ctx, `
		SELECT ap.is_super_admin, ap.domain_scope, ap.permissions
		FROM identity.admin_profiles ap
		JOIN public.users u ON u.id = ap.user_id
		WHERE ap.user_id = $1 AND u.status = 'active'
	`, userID).Scan(&isSuperAdmin, &domainScope, &permissions)
	if err != nil {
		return false, "", nil, nil, err
	}
	if strings.EqualFold(domainScope, "selected") {
		rows, queryErr := pool.Query(ctx, `
			SELECT domain_id
			FROM identity.admin_domain_scopes
			WHERE user_id = $1
			ORDER BY domain_id ASC
		`, userID)
		if queryErr != nil {
			return false, "", nil, nil, queryErr
		}
		defer rows.Close()
		for rows.Next() {
			var id int64
			if scanErr := rows.Scan(&id); scanErr != nil {
				return false, "", nil, nil, scanErr
			}
			allowedIDs = append(allowedIDs, id)
		}
		if rowsErr := rows.Err(); rowsErr != nil {
			return false, "", nil, nil, rowsErr
		}
	}
	return isSuperAdmin, domainScope, allowedIDs, permissions, nil
}

// loadPATSubjectActive checks that the mailbox owning a PAT still exists in
// its tenant with status=active and that its recorded user is still active.
// PAT verification alone only checks revocation/expiry, so this live-subject
// lookup is what stops a disabled or soft-deleted mailbox from retaining
// Open API access through an unexpired token.
func loadPATSubjectActive(ctx context.Context, pool *pgxpool.Pool, tenantID, mailboxID, userID int64) (bool, error) {
	if pool == nil || tenantID <= 0 || mailboxID <= 0 {
		return false, nil
	}
	var active bool
	// The mailbox must be active in its tenant. A disabled user recorded on the
	// PAT, or bound to the mailbox (mailboxes.user_id), also invalidates access;
	// a missing user row is not treated as disabled so legacy/fallback creators
	// do not break mailbox PATs.
	err := pool.QueryRow(ctx, `
		SELECT EXISTS (
			SELECT 1
			FROM public.mailboxes m
			WHERE m.id = $1
			  AND m.tenant_id = $2
			  AND m.status = 'active'
		)
		AND NOT EXISTS (
			SELECT 1 FROM public.users u
			WHERE u.id = $3 AND u.status <> 'active'
		)
		AND NOT EXISTS (
			SELECT 1
			FROM public.mailboxes m
			JOIN public.users u ON u.id = m.user_id
			WHERE m.id = $1
			  AND m.tenant_id = $2
			  AND u.status <> 'active'
		)
	`, mailboxID, tenantID, userID).Scan(&active)
	if err != nil {
		return false, err
	}
	return active, nil
}
