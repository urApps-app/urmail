package main

import (
	"io"
	"strings"
	"testing"
)

func TestRestoreDiagnostic(t *testing.T) {
	for _, tc := range []struct{ input, want string }{
		{"psql:/private/file:41: ERROR:  42P06: schema \"urmail_theme_0220_rollback\" already exists\nDETAIL: password=secret", " SQLSTATE=42P06 schema=urmail_theme_0220_rollback"},
		{"ERROR:  42P06: schema \"private_token\" already exists", " SQLSTATE=42P06"},
		{"FATAL:  28P01: password authentication failed for user \"private\"", " SQLSTATE=28P01"},
		{"COPY credentials secret\n", ""},
	} {
		var d restoreDiagnostic
		_, _ = io.WriteString(&d, strings.Repeat("s", 1<<18)+"\n")
		for _, b := range []byte(tc.input) {
			_, _ = d.Write([]byte{b})
		}
		if got := d.summary(); got != tc.want || len(d.tail) > 16<<10 {
			t.Fatalf("diagnostic %q, want %q", got, tc.want)
		}
	}
}
