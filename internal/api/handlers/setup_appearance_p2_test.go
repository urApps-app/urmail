package handlers

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	domainMail "github.com/bushixiucai/urmail/internal/domain/mail"
	"github.com/bushixiucai/urmail/internal/domain/panelpassword"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
)

// F-671964d0a3: the migration-report listing must enforce the same platform
// appearance access as the dismiss endpoint.
func TestListMigrationReportsRejectsDomainScopedAdmins(t *testing.T) {
	gin.SetMode(gin.TestMode)
	h := &AppearanceHandler{}
	selected := &middleware.AdminAccess{UserID: 3, IsSuperAdmin: false, DomainScope: rbac.DomainScopeSelected, AllowedDomainIDs: []int64{9}}
	r := gin.New()
	r.Use(func(c *gin.Context) {
		c.Set(middleware.ContextAdminAccess, selected)
		c.Next()
	})
	r.GET("/migration-reports", h.ListMigrationReports)

	rec := httptest.NewRecorder()
	r.ServeHTTP(rec, httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/migration-reports", nil))
	if rec.Code != http.StatusForbidden {
		t.Fatalf("domain-scoped admin listed migration reports: %d want 403", rec.Code)
	}
}

// F-05c4eba570: concurrent cold-start bootstraps must not create two super
// admin accounts; the second request fails with ErrSetupAlreadyInitialized.
func TestSetupBootstrapConcurrentRunsAreSerialized(t *testing.T) {
	platform, _ := authIntegrationDatabase(t)
	store := &PGSetupBootstrapStore{Pool: platform}
	ctx := context.Background()
	mbHash, hashErr := domainMail.HashPassword("correct horse battery staple 1A!")
	if hashErr != nil {
		t.Fatal(hashErr)
	}
	panelHash, hashErr := panelpassword.Hash("correct horse battery staple 1A!")
	if hashErr != nil {
		t.Fatal(hashErr)
	}

	run := func() error {
		_, err := store.Bootstrap(ctx, SetupBootstrapInput{
			Email: "root@sieve.example.test", Domain: "sieve.example.test", BrandName: "P2",
			MailboxHash: mbHash, PanelHash: panelHash,
		})
		return err
	}

	errCh := make(chan error, 4)
	for i := 0; i < 4; i++ {
		go func() { errCh <- run() }()
	}
	succeeded, rejected := 0, 0
	for i := 0; i < 4; i++ {
		err := <-errCh
		switch {
		case err == nil:
			succeeded++
		case errors.Is(err, ErrSetupAlreadyInitialized):
			rejected++
		default:
			t.Fatalf("unexpected bootstrap error: %v", err)
		}
	}
	if succeeded != 1 || rejected != 3 {
		t.Fatalf("concurrent bootstrap: succeeded=%d rejected=%d", succeeded, rejected)
	}
}
