package workspace

import (
	"testing"
	"time"
)

func TestTaskDateBoundary(t *testing.T) {
	for _, tc := range []struct{ day, zone, want string }{
		{"2026-12-18", "Asia/Shanghai", "2026-12-18T15:59:59Z"},
		{"2026-12-18", "UTC", "2026-12-18T23:59:59Z"},
		{"2026-03-08", "America/New_York", "2026-03-09T03:59:59Z"},
		{"2026-11-01", "America/New_York", "2026-11-02T04:59:59Z"},
		{"2011-12-30", "Pacific/Apia", ""},
		{"2026-02-30", "UTC", ""},
		{"2026-01-01", "Local", ""},
		{"2026-01-01", "Invalid/Zone", ""},
	} {
		var task Task
		err := task.setDeadline(nil, &tc.day, &tc.zone, false)
		if tc.want == "" {
			if err == nil {
				t.Fatalf("accepted %+v", tc)
			}
			continue
		}
		if err != nil || task.DueAt.UTC().Format(time.RFC3339) != tc.want {
			t.Fatalf("%+v %+v %v", tc, task, err)
		}
		if task.setDeadline(task.DueAt, nil, nil, false) != nil || task.DueDate != tc.day {
			t.Fatal("unchanged instant lost original date")
		}
		if task.setDeadline(task.DueAt, &tc.day, &tc.zone, false) == nil || task.setDeadline(nil, &tc.day, nil, false) == nil || task.setDeadline(nil, &tc.day, &tc.zone, true) == nil {
			t.Fatal("ambiguous deadline accepted")
		}
		if task.setDeadline(nil, nil, nil, true) != nil || task.DueAt != nil || task.DueDate != "" || task.DueTimezone != "" {
			t.Fatal("incomplete clear")
		}
	}
}
