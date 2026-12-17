package handlers

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"slices"
	"strings"
	"testing"

	"github.com/gin-gonic/gin"
)

func TestRecipientFieldsAllOrNothing(t *testing.T) {
	w := httptest.NewRecorder()
	c, _ := gin.CreateTestContext(w)
	to, cc, bcc, ok := parseRecipientFields(c, []string{"Alice <alice@example.test>", "bob@example.test", "ALICE@example.test"}, []string{"张三 <zhang@example.test>"}, []string{`"Doe, John" <john@example.test>`})
	if !ok || !slices.Equal(to, []string{"alice@example.test", "bob@example.test"}) || !slices.Equal(cc, []string{"zhang@example.test"}) || !slices.Equal(bcc, []string{"john@example.test"}) {
		t.Fatal("recipient lost")
	}
	to, cc, bcc, ok = parseRecipientFields(c, to, cc, append(bcc, "broken\r\nBcc: eve@example.test"))
	if ok || len(to)+len(cc)+len(bcc) != 0 || w.Code != 400 || !strings.Contains(w.Body.String(), `"field":"bcc"`) || strings.Contains(w.Body.String(), "eve@") {
		t.Fatalf("partial send or address leaked %s", w.Body.String())
	}
}

type selectionFilter struct{}

func (selectionFilter) AttachmentCandidates(context.Context, string, string) (uint32, []uint32, error) {
	panic("unexpected rescan")
}
func (selectionFilter) AttachmentMatches(_ context.Context, _ string, _ uint32, _ string, uids []uint32) ([]uint32, error) {
	var out []uint32
	for _, uid := range uids {
		if uid%5000 == 0 {
			out = append(out, uid)
		}
	}
	return out, nil
}
func TestSelectionScanCannotApplyUntilComplete(t *testing.T) {
	h := &mailboxSelections{entries: map[string]*selectionSnapshot{}}
	uids := make([]uint32, 25000)
	for i := range uids {
		uids[i] = uint32(i + 1)
	}
	s := &selectionSnapshot{scan: &selectionScan{total: len(uids)}, allocated: len(uids), groups: []selectionGroup{{folder: "INBOX", validity: 1, uids: uids}}}
	for step := 1; step <= 5; step++ {
		w := httptest.NewRecorder()
		c, _ := gin.CreateTestContext(w)
		c.Request = httptest.NewRequestWithContext(t.Context(), "POST", "/", nil)
		h.advanceSelection(c, selectionFilter{}, s, "Trash")
		var result struct {
			Continue string `json:"continue_scan"`
			Token    string
			Count    int
			Checked  int
		}
		if err := json.Unmarshal(w.Body.Bytes(), &result); err != nil {
			t.Fatal(err)
		}
		if step < 5 {
			if w.Code != 202 || result.Token != "" || result.Checked != step*5000 || h.entries[result.Continue] != s || s.scan == nil {
				t.Fatalf("premature snapshot %s", w.Body.String())
			}
			delete(h.entries, result.Continue)
		} else if w.Code != 200 || result.Count != 5 || result.Token == "" || s.scan != nil || !slices.Equal(s.groups[0].uids, []uint32{5000, 10000, 15000, 20000, 25000}) {
			t.Fatalf("invalid snapshot %s", w.Body.String())
		}
	}
}
