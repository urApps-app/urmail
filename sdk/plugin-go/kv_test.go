package plugingo

import (
	"encoding/json"
	"testing"
)

func TestConditionalWriteRejectedByLegacyDecoder(t *testing.T) {
	raw, err := json.Marshal(KVConditionalPutRequest{ConditionalKey: "index", ValueB64: "eA==", IfDigest: KVDigest(nil, false)})
	var old KVPutRequest
	if err != nil || json.Unmarshal(raw, &old) != nil || old.Key != "" {
		t.Fatalf("legacy host could write: %s", raw)
	}
	if KVDigest(nil, true) == KVDigest(nil, false) {
		t.Fatal("missing value and empty value are distinct")
	}
}
func TestKVPageRequiresNegotiation(t *testing.T) {
	for _, p := range []KVListResponse{{}, {Paged: true, NextCursor: "b"}, {Paged: true, Keys: []string{"k"}, NextCursor: "a"}, {Paged: true, Error: "storage error"}} {
		if CheckKVPage(p, "a") == nil {
			t.Errorf("invalid page accepted: %+v", p)
		}
	}
	if err := CheckKVPage(KVListResponse{Paged: true}, "a"); err != nil {
		t.Fatal(err)
	}
}
