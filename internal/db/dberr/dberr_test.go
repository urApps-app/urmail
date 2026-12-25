package dberr

import (
	"context"
	"fmt"
	"testing"

	"github.com/jackc/pgx/v5/pgconn"
)

func TestClassifyPostgresCodes(t *testing.T) {
	cases := map[string]Class{
		"23505": Constraint,
		"23514": Constraint,
		"23502": Constraint,
		"23P01": Constraint,
		"23503": ForeignKey,
		"42501": Forbidden,
		"57014": Unavailable,
		"08006": Unavailable,
		"53300": Unavailable,
		"XX000": Unknown,
	}
	for code, want := range cases {
		got := Classify(&pgconn.PgError{Code: code})
		if got != want {
			t.Fatalf("code %s classified %v, want %v", code, got, want)
		}
	}
}

func TestClassifySentinelsAndContext(t *testing.T) {
	cases := []struct {
		err  error
		want Class
	}{
		{fmt.Errorf("wrap: %w", ErrConstraint), Constraint},
		{fmt.Errorf("wrap: %w", ErrForeignKey), ForeignKey},
		{fmt.Errorf("wrap: %w", ErrForbidden), Forbidden},
		{fmt.Errorf("wrap: %w", ErrUnavailable), Unavailable},
		{context.DeadlineExceeded, Unavailable},
		{fmt.Errorf("boom"), Unknown},
		{nil, Unknown},
	}
	for _, tc := range cases {
		if got := Classify(tc.err); got != tc.want {
			t.Fatalf("%v classified %v, want %v", tc.err, got, tc.want)
		}
	}
}
