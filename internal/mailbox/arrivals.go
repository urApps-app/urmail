package mailbox

import (
	"context"
	"fmt"
)

// Arrivals counts messages, not conversation heads or consecutive UID numbers.
// SELECT and the bounded search share a generation. Newer arrivals wait for
// the next poll, so advancing the returned watermark cannot lose a message.
func (c *imapConn) Arrivals(ctx context.Context, folder string, validity, from uint32) (uint32, int, error) {
	actual, err := c.FolderUIDValidity(ctx, folder)
	if err != nil {
		return 0, 0, err
	}
	next := c.selectedUIDNext
	if actual != validity || from == 0 || next < from {
		return 0, 0, ErrSelectionGeneration
	}
	if next == from {
		return next, 0, nil
	}
	ids, err := c.uidSearch(ctx, fmt.Sprintf("UNDELETED UID %d:%d", from, next-1))
	if err != nil {
		return 0, 0, err
	}
	for _, uid := range ids {
		if uid < from || uid >= next {
			return 0, 0, ErrSelectionGeneration
		}
	}
	return next, len(ids), nil
}
