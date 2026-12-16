package middleware

import (
	"net/http"
	"net/url"
	"strings"

	"github.com/gin-gonic/gin"
)

// RequireSameOrigin rejects cross-site browser POSTs to unauthenticated
// login endpoints. SameSite=Lax does not stop a cross-site top-level form
// POST from receiving a Set-Cookie, so the Origin (or Sec-Fetch-Site
// metadata) is checked instead. Non-browser clients that send neither
// header are not affected.
func RequireSameOrigin() gin.HandlerFunc {
	return func(c *gin.Context) {
		if c.Request.Method != http.MethodPost {
			c.Next()
			return
		}
		switch strings.TrimSpace(c.GetHeader("Sec-Fetch-Site")) {
		case "", "same-origin", "none":
		default:
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"code": "CSRF_INVALID"}})
			return
		}
		origin := strings.TrimSpace(c.GetHeader("Origin"))
		if origin == "" {
			c.Next()
			return
		}
		same := false
		if u, err := url.Parse(origin); err == nil && u.Host != "" {
			same = u.Host == c.Request.Host
		}
		if !same {
			c.AbortWithStatusJSON(http.StatusForbidden, gin.H{"error": gin.H{"code": "CSRF_INVALID"}})
			return
		}
		c.Next()
	}
}
