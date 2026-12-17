package plugingo

import (
	"crypto/sha256"
	"encoding/hex"
	"errors"
)

// KVConditionalPutRequest intentionally omits the legacy "key" field. Old
// hosts reject it as an empty key instead of performing an unconditional put.
// Only non-secret keys can use content-based preconditions. IfDigest is the
// hex SHA-256 of the previous value, or "absent" for a create-only write.
type KVConditionalPutRequest struct {
	ConditionalKey string `json:"conditional_key"`
	IfDigest       string `json:"if_digest"`
	ValueB64       string `json:"value_b64"`
	TTLSeconds     int64  `json:"ttl_seconds,omitempty"`
	// GuardKey optionally requires an additional, non-secret key to be absent.
	// This fences writes during account removal.
	GuardKey string `json:"guard_key,omitempty"`
}

// KVDigest returns the precondition for the observed value and existence bit.
func KVDigest(value []byte, found bool) string {
	if !found {
		return "absent"
	}
	sum := sha256.Sum256(value)
	return hex.EncodeToString(sum[:])
}

// CheckKVPage rejects unnegotiated and non-advancing pages. A successful
// page with an empty NextCursor is the only positive end-of-list indication.
func CheckKVPage(page KVListResponse, cursor string) error {
	if page.Error != "" {
		return errors.New(page.Error)
	}
	if !page.Paged {
		return errors.New("host does not support paged KV listing")
	}
	if page.NextCursor != "" && (page.NextCursor == cursor || len(page.Keys) == 0) {
		return errors.New("invalid KV page cursor")
	}
	return nil
}
