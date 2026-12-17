package mailboxschedule

import (
	"encoding/base64"
	"strconv"
	"strings"
)

// DelegatedPrefix scopes an application key to its originating account link.
// A dot cannot occur in a native idempotency key. The durable row preserves
// the exact authorization boundary even after its credential has been erased.
func DelegatedPrefix(plugin string, linkID int64) string {
	return "app." + base64.RawURLEncoding.EncodeToString([]byte(plugin)) + "." + strconv.FormatInt(linkID, 10) + "."
}

func delegatedBinding(key string) (string, int64, bool) {
	parts := strings.Split(key, ".")
	if len(parts) != 4 || parts[0] != "app" || parts[3] == "" {
		return "", 0, false
	}
	id, err := strconv.ParseInt(parts[2], 10, 64)
	if err != nil || id <= 0 {
		return "", 0, false
	}
	b, err := base64.RawURLEncoding.DecodeString(parts[1])
	return string(b), id, err == nil && len(b) > 0
}
