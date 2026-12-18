package handlers

import (
	"context"
	"errors"
	"net/http"
	"strconv"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

// OnboardingStore is the tenant-scoped read contract for onboarding status.
type OnboardingStore interface {
	GetDomainOnboardingSnapshot(context.Context, store.GetDomainOnboardingSnapshotParams) (store.GetDomainOnboardingSnapshotRow, error)
	ListOnboardingTasksByDomain(context.Context, store.ListOnboardingTasksByDomainParams) ([]store.OnboardingTasks, error)
	ListOnboardingTasksByTenant(ctx context.Context, tenantID int64) ([]store.OnboardingTasks, error)
}

// OnboardingHandler exposes safe, tenant-scoped provisioning progress.
type OnboardingHandler struct{ Store OnboardingStore }

// OnboardingTaskResponse is the safe public shape of provisioning progress.
type OnboardingTaskResponse struct {
	ID                 int64  `json:"id"`
	DomainID           *int64 `json:"domain_id"`
	OrderID            *int64 `json:"order_id"`
	Status             string `json:"status"`
	Step               string `json:"step"`
	Attempts           int32  `json:"attempts"`
	MaxAttempts        int32  `json:"max_attempts"`
	CreatedAt          any    `json:"created_at"`
	UpdatedAt          any    `json:"updated_at"`
	CompletedAt        any    `json:"completed_at"`
	NextAttemptAt      any    `json:"next_attempt_at"`
	ErrorCode          string `json:"error_code,omitempty"`
	Superseded         bool   `json:"superseded,omitempty"`
	SupersededByTaskID *int64 `json:"superseded_by_task_id,omitempty"`
	PreviousErrorCode  string `json:"previous_error_code,omitempty"`
	DesiredGeneration  string `json:"desired_generation,omitempty"`
}

// List returns this tenant's bounded asynchronous provisioning task history.
func (h *OnboardingHandler) List(c *gin.Context) {
	tenantID, ok := middleware.GetTenantID(c)
	if !ok {
		c.JSON(http.StatusUnauthorized, gin.H{"error": gin.H{"code": "NO_TENANT_CONTEXT", "message": "auth.no_tenant"}})
		return
	}
	q := requestStore(c, h.Store)
	ctx := c.Request.Context()
	var tasks []store.OnboardingTasks
	var err error
	result := gin.H{}
	if raw, present := c.GetQuery("domain_id"); present {
		domainID, parseErr := strconv.ParseInt(raw, 10, 64)
		if parseErr != nil || domainID <= 0 {
			authError(c, http.StatusBadRequest, "INVALID_PARAMS")
			return
		}
		if !requireDomainInScope(c, domainID) {
			return
		}
		// Read the token first. A concurrent update can only make it stale.
		var snapshot store.GetDomainOnboardingSnapshotRow
		snapshot, err = q.GetDomainOnboardingSnapshot(ctx, store.GetDomainOnboardingSnapshotParams{TenantID: tenantID, ID: domainID})
		if errors.Is(err, pgx.ErrNoRows) {
			authError(c, http.StatusNotFound, "NOT_FOUND")
			return
		}
		if err == nil {
			result["domain"] = snapshot
			tasks, err = q.ListOnboardingTasksByDomain(ctx, store.ListOnboardingTasksByDomainParams{TenantID: tenantID, DomainID: domainID})
		}
	} else {
		tasks, err = q.ListOnboardingTasksByTenant(ctx, tenantID)
	}
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": gin.H{"code": "ONBOARDING_LIST_FAILED", "message": "onboarding.list_failed"}})
		return
	}
	response := make([]OnboardingTaskResponse, 0, len(tasks))
	for _, task := range tasks {
		if task.DomainID.Valid && !domainAllowed(c, task.DomainID.Int64) {
			continue
		}
		item := OnboardingTaskResponse{ID: task.ID, Status: task.Status, Step: task.Step, Attempts: task.Attempts, MaxAttempts: task.MaxAttempts, NextAttemptAt: timeutil.FromMicro(task.NextAttemptAt), ErrorCode: task.LastErrorCode.String, DesiredGeneration: task.DesiredGeneration.String}
		if task.Status == "failed" && task.LastErrorCode.String == "SUPERSEDED_BY_EXPLICIT_RETRY" {
			item.Superseded = true
			item.PreviousErrorCode = task.PreviousErrorCode.String
			if task.SupersededByTaskID.Valid {
				item.SupersededByTaskID = &task.SupersededByTaskID.Int64
			}
		}
		if task.DomainID.Valid {
			value := task.DomainID.Int64
			item.DomainID = &value
		}
		if task.OrderID.Valid {
			value := task.OrderID.Int64
			item.OrderID = &value
		}
		if task.CreatedAt != 0 {
			item.CreatedAt = timeutil.FromMicro(task.CreatedAt)
		}
		if task.UpdatedAt != 0 {
			item.UpdatedAt = timeutil.FromMicro(task.UpdatedAt)
		}
		if task.CompletedAt != 0 {
			item.CompletedAt = timeutil.FromMicro(task.CompletedAt)
		}
		response = append(response, item)
	}
	result["tasks"] = response
	c.JSON(http.StatusOK, result)
}
