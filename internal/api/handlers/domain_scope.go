package handlers

import (
	"net/http"

	"github.com/gin-gonic/gin"

	"github.com/bushixiucai/urmail/internal/api/middleware"
	"github.com/bushixiucai/urmail/internal/domain/rbac"
)

func domainAllowed(c *gin.Context, domainID int64) bool {
	return middleware.DomainAllowed(c, domainID)
}

func requireDomainInScope(c *gin.Context, domainID int64) bool {
	if domainAllowed(c, domainID) {
		return true
	}
	authError(c, http.StatusForbidden, "DOMAIN_OUT_OF_SCOPE")
	return false
}

// RequireAllDomainsScope is the middleware form of requireAllDomainsScope:
// platform-global routes mount it so selected-domain admins are rejected.
func RequireAllDomainsScope() gin.HandlerFunc {
	return func(c *gin.Context) {
		if !requireAllDomainsScope(c) {
			c.Abort()
		}
	}
}

func requireAllDomainsScope(c *gin.Context) bool {
	access := middleware.GetAdminAccess(c)
	if access == nil || access.IsSuperAdmin || access.DomainScope != rbac.DomainScopeSelected {
		return true
	}
	authError(c, http.StatusForbidden, "DOMAIN_OUT_OF_SCOPE")
	return false
}
