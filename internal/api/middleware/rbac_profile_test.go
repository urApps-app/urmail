package middleware

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/domain/rbac"
)

func TestRequireAdminProfile(t *testing.T) {
	gin.SetMode(gin.TestMode)

	cases := []struct {
		name   string
		access *AdminAccess
		want   int
	}{
		{
			name:   "missing admin access rejected",
			access: nil,
			want:   http.StatusForbidden,
		},
		{
			name: "legacy user_tenant_roles fallback rejected",
			access: &AdminAccess{
				UserID:         10,
				RolePreset:     rbac.PresetMailAdmin,
				Permissions:    tenantRoleFallbackPermissions(),
				DomainScope:    rbac.DomainScopeAll,
				TenantFallback: true,
			},
			want: http.StatusForbidden,
		},
		{
			name: "non-super-admin RBAC profile allowed",
			access: &AdminAccess{
				UserID:       11,
				RolePreset:   rbac.PresetOpsAdmin,
				IsSuperAdmin: false,
				Permissions:  rbac.PresetPermissions(rbac.PresetOpsAdmin),
				DomainScope:  rbac.DomainScopeAll,
			},
			want: http.StatusOK,
		},
		{
			name: "super admin profile allowed",
			access: &AdminAccess{
				UserID:       12,
				RolePreset:   rbac.PresetSuperAdmin,
				IsSuperAdmin: true,
				Permissions:  rbac.AllPermissions(),
				DomainScope:  rbac.DomainScopeAll,
			},
			want: http.StatusOK,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			r := gin.New()
			r.GET("/probe", func(c *gin.Context) {
				if tc.access != nil {
					c.Set(ContextAdminAccess, tc.access)
				}
				c.Next()
			}, RequireAdminProfile(), func(c *gin.Context) {
				c.Status(http.StatusOK)
			})

			w := httptest.NewRecorder()
			req := httptest.NewRequestWithContext(context.Background(), http.MethodGet, "/probe", nil)
			r.ServeHTTP(w, req)
			if w.Code != tc.want {
				t.Fatalf("got status %d, want %d body=%s", w.Code, tc.want, w.Body.String())
			}
		})
	}
}
