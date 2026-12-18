package mailbox

import (
	"errors"
	"strings"
	"testing"
)

func TestMailboxArrivalWindow(t *testing.T) {
	for _, tc := range []struct {
		name           string
		validity, from uint32
		count          int
		invalid        bool
	}{
		{"sparse", 7, 42, 2, false}, {"unchanged", 7, 48, 0, false}, {"rotated", 6, 42, 0, true}, {"reversed", 7, 49, 0, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			c := importWirePeer(t, func(line string, n int) string {
				if n == 0 && strings.Contains(line, " SELECT ") {
					return "* 10000 EXISTS\r\n* OK [UIDVALIDITY 7] UIDs valid\r\n* OK [UIDNEXT 48] Predicted next UID\r\n$TAG OK [READ-WRITE] Select completed\r\n"
				}
				if tc.name == "sparse" && strings.HasSuffix(line, " UID SEARCH UNDELETED UID 42:47") {
					return "* SEARCH 43 47\r\n$TAG OK Search completed\r\n"
				}
				return "$TAG BAD unexpected command\r\n"
			})
			next, count, err := c.Arrivals(t.Context(), "INBOX", tc.validity, tc.from)
			if tc.invalid && !errors.Is(err, ErrSelectionGeneration) || !tc.invalid && (err != nil || next != 48 || count != tc.count) {
				t.Fatalf("next=%d count=%d err=%v", next, count, err)
			}
		})
	}
}
