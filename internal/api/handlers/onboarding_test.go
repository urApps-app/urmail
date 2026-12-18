package handlers

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
	"github.com/bushixiucai/urmail/internal/onboarding"
	"github.com/bushixiucai/urmail/internal/store"
)

type onboardingStoreStub struct {
	gotTenant int64
	tasks     []store.OnboardingTasks
}

func (s *onboardingStoreStub) ListOnboardingTasksByTenant(_ context.Context, tenantID int64) ([]store.OnboardingTasks, error) {
	s.gotTenant = tenantID
	return s.tasks, nil
}

func TestOnboardingListUsesAuthenticatedTenant(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &onboardingStoreStub{tasks: []store.OnboardingTasks{{ID: 7, TenantID: 41, Status: "pending"}}}
	router := gin.New()
	router.GET("/tasks", func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, int64(41))
		(&OnboardingHandler{Store: stub}).List(c)
	})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tasks", nil))
	if w.Code != http.StatusOK || stub.gotTenant != 41 {
		t.Fatalf("status=%d tenant=%d body=%s", w.Code, stub.gotTenant, w.Body.String())
	}
}

func TestOnboardingListRejectsMissingTenant(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &onboardingStoreStub{}
	router := gin.New()
	router.GET("/tasks", (&OnboardingHandler{Store: stub}).List)
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tasks", nil))
	if w.Code != http.StatusUnauthorized || stub.gotTenant != 0 {
		t.Fatalf("status=%d tenant=%d body=%s", w.Code, stub.gotTenant, w.Body.String())
	}
}

func TestOnboardingListFiltersByDomainScope(t *testing.T) {
	gin.SetMode(gin.TestMode)
	stub := &onboardingStoreStub{
		tasks: []store.OnboardingTasks{
			{ID: 1, TenantID: 41, DomainID: pgtype.Int8{Int64: 10, Valid: true}, Status: "pending", Step: "dns"},
			{ID: 2, TenantID: 41, DomainID: pgtype.Int8{Int64: 20, Valid: true}, Status: "pending", Step: "tls"},
		},
	}
	router := gin.New()
	router.GET("/tasks", func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, int64(41))
		c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{
			UserID:           9,
			IsSuperAdmin:     false,
			Permissions:      []string{rbac.PermDomainsRead},
			DomainScope:      rbac.DomainScopeSelected,
			AllowedDomainIDs: []int64{10},
		})
		(&OnboardingHandler{Store: stub}).List(c)
	})
	w := httptest.NewRecorder()
	router.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tasks", nil))
	if w.Code != http.StatusOK {
		t.Fatalf("expected 200, got %d: %s", w.Code, w.Body.String())
	}
	body := w.Body.String()
	if !strings.Contains(body, `"domain_id":10`) || strings.Contains(body, `"domain_id":20`) {
		t.Fatalf("expected only domain_id 10 in onboarding tasks, got: %s", body)
	}
}

func (s *onboardingStoreStub) GetDomainOnboardingSnapshot(_ context.Context, arg store.GetDomainOnboardingSnapshotParams) (store.GetDomainOnboardingSnapshotRow, error) {
	s.gotTenant = arg.TenantID
	if arg.ID != 10 {
		return store.GetDomainOnboardingSnapshotRow{}, pgx.ErrNoRows
	}
	return store.GetDomainOnboardingSnapshotRow{Status: "active", ProvisioningState: "ready", RetryVersion: "version"}, nil
}

func (s *onboardingStoreStub) ListOnboardingTasksByDomain(_ context.Context, arg store.ListOnboardingTasksByDomainParams) ([]store.OnboardingTasks, error) {
	if arg.TenantID != s.gotTenant || arg.DomainID != 10 {
		return nil, pgx.ErrNoRows
	}
	return s.tasks, nil
}

func TestOnboardingDomainHistory(t *testing.T) {
	marker := pgtype.Text{String: "SUPERSEDED_BY_EXPLICIT_RETRY", Valid: true}
	id := pgtype.Int8{Int64: 10, Valid: true}
	stub := &onboardingStoreStub{tasks: []store.OnboardingTasks{
		{ID: 3, DomainID: id, Status: "blocked", LastErrorCode: marker},
		{ID: 2, DomainID: id, Status: "failed", LastErrorCode: marker, PreviousErrorCode: pgtype.Text{String: "DNS_FAILURE", Valid: true}, SupersededByTaskID: pgtype.Int8{Int64: 3, Valid: true}},
		{ID: 1, DomainID: id, Status: "failed", LastErrorCode: marker, LastError: pgtype.Text{String: "private details", Valid: true}},
	}}
	router := gin.New()
	router.GET("/tasks", func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, int64(41))
		c.Set(middleware.ContextAdminAccess, &middleware.AdminAccess{DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{10}})
		(&OnboardingHandler{Store: stub}).List(c)
	})
	for path, status := range map[string]int{"invalid": 400, "20": 403, "10": 200} {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/tasks?domain_id="+path, nil))
		if w.Code != status {
			t.Fatalf("domain=%s status=%d body=%s", path, w.Code, w.Body.String())
		}
		if status != 200 {
			continue
		}
		var response struct {
			Domain store.GetDomainOnboardingSnapshotRow `json:"domain"`
			Tasks  []OnboardingTaskResponse             `json:"tasks"`
		}
		if err := json.Unmarshal(w.Body.Bytes(), &response); err != nil {
			t.Fatal(err)
		}
		if stub.gotTenant != 41 || response.Domain.RetryVersion != "version" || len(response.Tasks) != 3 || strings.Contains(w.Body.String(), "private details") {
			t.Fatalf("wrong scope or leaked error: %s", w.Body.String())
		}
		blocked, replaced, legacy := response.Tasks[0], response.Tasks[1], response.Tasks[2]
		if blocked.Superseded || !replaced.Superseded || replaced.Status != "failed" || replaced.ErrorCode != marker.String || replaced.PreviousErrorCode != "DNS_FAILURE" || replaced.SupersededByTaskID == nil || *replaced.SupersededByTaskID != 3 || !legacy.Superseded || legacy.SupersededByTaskID != nil {
			t.Fatalf("unexpected history: %s", w.Body.String())
		}
	}
}

func TestOnboardingRetryRejectsMissingIntentOrVersion(t *testing.T) {
	router := gin.New()
	router.POST("/domains/:id/retry", func(c *gin.Context) {
		c.Set(middleware.ContextTenantID, int64(41))
		(&DNSPlanHandler{Service: &onboarding.Service{Pool: &db.Pool{}}}).Retry(c)
	})
	for _, body := range []string{`{}`, `{"intent":"retry"}`, `{"intent":"reconfigure","expected_version":""}`, `{"expected_version":"` + strings.Repeat("a", 64) + `"}`} {
		w := httptest.NewRecorder()
		router.ServeHTTP(w, httptest.NewRequestWithContext(context.Background(), http.MethodPost, "/domains/10/retry", strings.NewReader(body)))
		if w.Code != http.StatusBadRequest {
			t.Fatalf("status=%d body=%s", w.Code, w.Body.String())
		}
	}
}
