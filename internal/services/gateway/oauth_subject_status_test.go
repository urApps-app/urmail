package gateway

import (
	"context"

	"github.com/bushixiucai/urmail/internal/services/identity/oauth"
)

// ResolveMailboxSubjectStatus keeps the in-memory OAuth test store's mailbox
// subjects active. oauth.NewService auto-wires this resolver and fails closed
// for mailbox tokens without one; tests that need a disabled subject exercise
// the live checks with PostgreSQL fixtures or dedicated stubs.
func (s *v2TestOAuthStore) ResolveMailboxSubjectStatus(context.Context, int64, int64, int64) (bool, error) {
	return true, nil
}

var _ oauth.SubjectStatusResolver = (*v2TestOAuthStore)(nil)
