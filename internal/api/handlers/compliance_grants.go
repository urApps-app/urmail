package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"
	"strings"
	"time"

	"github.com/bushixiucai/urmail/internal/timeutil"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/services/compliance/grants"
	"github.com/bushixiucai/urmail/internal/store"
)

// ComplianceGrantStore preserves owner-issued content authorization records.
type ComplianceGrantStore interface {
	ListComplianceGrantsByTenant(context.Context, int64) ([]store.ComplianceGrants, error)
	ListComplianceGrantRecipients(context.Context, int64) ([]store.ListComplianceGrantRecipientsRow, error)
	CreateComplianceGrant(context.Context, store.CreateComplianceGrantParams) (store.ComplianceGrants, error)
	RevokeComplianceGrant(context.Context, store.RevokeComplianceGrantParams) (store.ComplianceGrants, error)
}

// ComplianceGrantHandler manages explicit owner authorizations, never IMAP credentials.
type ComplianceGrantHandler struct {
	Store ComplianceGrantStore
	// MailboxReadGrants exposes the enforced compliance.mailbox_read_grants
	// rows (created through the OpenAPI compliance path). When wired, the
	// listing shows them and Revoke also revokes them; without it those
	// grants could never be revoked.
	MailboxReadGrants     *grants.Service
	MailboxReadGrantStore interface {
		ListGrants(ctx context.Context, tenantID int64, limit int) ([]grants.Grant, error)
	}
}

func requireContentOwner(c *gin.Context) bool {
	if middleware.GetRole(c) != "owner" {
		authError(c, http.StatusForbidden, "FORBIDDEN_ROLE")
		return false
	}
	return true
}

// List includes historical grants so owners can review unconfirmed records.
func (h *ComplianceGrantHandler) List(c *gin.Context) {
	if !requireContentOwner(c) {
		return
	}
	tid, _ := middleware.GetTenantID(c)
	q := requestStore(c, h.Store)
	grants, err := q.ListComplianceGrantsByTenant(c.Request.Context(), tid)
	if err != nil {
		authError(c, 500, "DB_ERROR")
		return
	}
	recipients, err := q.ListComplianceGrantRecipients(c.Request.Context(), tid)
	if err != nil {
		authError(c, 500, "DB_ERROR")
		return
	}
	out := make([]gin.H, 0, len(grants))
	for _, g := range grants {
		out = append(out, complianceGrantDTO(g))
	}
	if recipients == nil {
		recipients = []store.ListComplianceGrantRecipientsRow{}
	}
	// Surface the enforced mailbox-read grants alongside the legacy records
	// so owners can review (and revoke) what actually gates access.
	if h.MailboxReadGrantStore != nil {
		if enforced, enErr := h.MailboxReadGrantStore.ListGrants(c.Request.Context(), tid, 200); enErr == nil {
			for _, g := range enforced {
				out = append(out, mailboxReadGrantDTO(g))
			}
		}
	}
	c.JSON(200, gin.H{"grants": out, "recipients": recipients})
}

// Create requires a reason and finite future expiry; the database rechecks owner authority.
func (h *ComplianceGrantHandler) Create(c *gin.Context) {
	if !requireContentOwner(c) {
		return
	}
	var input struct {
		UserID    int64     `json:"user_id"`
		Scope     string    `json:"scope"`
		Reason    string    `json:"reason"`
		ExpiresAt time.Time `json:"expires_at"`
	}
	if c.ShouldBindJSON(&input) != nil || input.UserID <= 0 || (input.Scope != "full_content" && input.Scope != "export" && input.Scope != "retention_manage") || strings.TrimSpace(input.Reason) == "" || len(input.Reason) > 2000 || !input.ExpiresAt.After(time.Now()) || input.ExpiresAt.After(time.Now().Add(maxComplianceGrantTTL)) {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	tid, _ := middleware.GetTenantID(c)
	actor, _ := middleware.GetUserID(c)
	row, err := requestStore(c, h.Store).CreateComplianceGrant(c.Request.Context(), store.CreateComplianceGrantParams{TenantID: tid, UserID: input.UserID, Scope: input.Scope, Reason: strings.TrimSpace(input.Reason), ExpiresAt: timeutil.Micro(input.ExpiresAt.UTC()), GrantedBy: pgtype.Int8{Int64: actor, Valid: true}})
	if err != nil {
		if !respondConstraintError(c, err) {
			authError(c, 409, "INVALID_PARAMS")
		}
		return
	}
	c.JSON(201, gin.H{"grant": complianceGrantDTO(row)})
}

// Revoke preserves the original grant and issuer; already revoked grants are idempotent.
func (h *ComplianceGrantHandler) Revoke(c *gin.Context) {
	if !requireContentOwner(c) {
		return
	}
	id, err := strconv.ParseInt(c.Param("id"), 10, 64)
	if err != nil || id <= 0 {
		authError(c, 400, "INVALID_PARAMS")
		return
	}
	tid, _ := middleware.GetTenantID(c)
	actor, _ := middleware.GetUserID(c)
	row, err := requestStore(c, h.Store).RevokeComplianceGrant(c.Request.Context(), store.RevokeComplianceGrantParams{TenantID: tid, ID: id, RevokedBy: pgtype.Int8{Int64: actor, Valid: true}})
	notFound := err != nil
	// Also revoke the enforced mailbox-read grant with the same id when one
	// exists; ErrGrantNotFound means this id only exists in the legacy table.
	if h.MailboxReadGrants != nil {
		if revokeErr := h.MailboxReadGrants.Revoke(c.Request.Context(), tid, id, actor, "owner revoke"); revokeErr == nil {
			notFound = false
		} else if !errors.Is(revokeErr, grants.ErrGrantNotFound) {
			authError(c, 503, "DB_ERROR")
			return
		}
	}
	if notFound {
		authError(c, 404, "NOT_FOUND")
		return
	}
	c.JSON(200, gin.H{"grant": complianceGrantDTO(row)})
}

// maxComplianceGrantTTL caps how far into the future a grant may run.
const maxComplianceGrantTTL = 30 * 24 * time.Hour

// mailboxReadGrantDTO renders an enforced compliance.mailbox_read_grants row
// in the same shape as the legacy grant records.
func mailboxReadGrantDTO(g grants.Grant) gin.H {
	return gin.H{"id": g.ID, "tenant_id": g.TenantID, "user_id": g.GrantedToUserID, "target_mailbox_id": g.TargetMailboxID, "scope": "full_content", "expires_at": g.ExpiresAt.UTC().Format(time.RFC3339), "revoked": g.RevokedAt != nil, "reason": g.Reason, "granted_by": pgtype.Int8{Int64: g.ApprovedByUserID, Valid: true}, "revoked_by": pgtype.Int8{}, "revoked_at": g.RevokedAt, "created_at": g.CreatedAt.UTC().Format(time.RFC3339), "updated_at": g.CreatedAt.UTC().Format(time.RFC3339), "owner_confirmed_at": nil, "source": "mailbox_read_grants"}
}

func complianceGrantDTO(g store.ComplianceGrants) gin.H {
	return gin.H{"id": g.ID, "tenant_id": g.TenantID, "user_id": g.UserID, "scope": g.Scope, "expires_at": microTime(g.ExpiresAt), "revoked": g.Revoked, "reason": g.Reason, "granted_by": g.GrantedBy, "revoked_by": g.RevokedBy, "revoked_at": microTimePtr(g.RevokedAt), "created_at": microTime(g.CreatedAt), "updated_at": microTime(g.UpdatedAt), "owner_confirmed_at": microTimePtr(g.OwnerConfirmedAt)}
}
