package handlers

import (
	"strings"
	"testing"
	"time"

	"github.com/bushixiucai/urmail/internal/domain/collab"
)

// F-4c6d9de33e: an organizer must not be able to store forged attendee
// PARTSTAT values; only the authenticated mailbox may state its own answer.
func TestRestrictAttendeeStatusToSelf(t *testing.T) {
	event := collab.Event{
		Attendees: []string{"organizer@example.test", "peer@example.test"},
		AttendeeStatus: map[string]string{
			"peer@example.test":      collab.PartStatAccepted, // forged by the organizer
			"organizer@example.test": collab.PartStatAccepted,
		},
	}
	got := restrictAttendeeStatusToSelf(event, "Organizer@Example.test")
	if got.AttendeeStatus["peer@example.test"] != "" {
		t.Fatal("forged peer status survived")
	}
	if got.AttendeeStatus["organizer@example.test"] != collab.PartStatAccepted {
		t.Fatal("own status must be kept")
	}

	none := restrictAttendeeStatusToSelf(collab.Event{Attendees: event.Attendees, AttendeeStatus: map[string]string{"peer@example.test": collab.PartStatDeclined}}, "organizer@example.test")
	if none.AttendeeStatus != nil {
		t.Fatalf("status without self entry must collapse to nil, got %v", none.AttendeeStatus)
	}

	empty := restrictAttendeeStatusToSelf(collab.Event{}, "")
	if empty.AttendeeStatus != nil {
		t.Fatal("empty status must stay nil")
	}
}

// The invitation builder must announce NEEDS-ACTION for every invitee on
// METHOD:REQUEST regardless of any stored PARTSTAT.
func TestInvitationRequestAlwaysNeedsAction(t *testing.T) {
	start := time.Date(2026, 3, 1, 9, 0, 0, 0, time.UTC)
	body, err := collab.InvitationICS(collab.Invitation{
		UID: "uid-p2@urmail", Sequence: 0, Method: collab.MethodRequest,
		Organizer: "organizer@example.test",
		Event: collab.Event{
			Summary: "Standup", StartsAt: start, EndsAt: start.Add(time.Hour),
			Attendees:      []string{"ada@example.test", "bob@example.test"},
			AttendeeStatus: map[string]string{"ada@example.test": collab.PartStatDeclined, "bob@example.test": collab.PartStatAccepted},
		},
	})
	if err != nil {
		t.Fatal(err)
	}
	if strings.Count(body, "PARTSTAT=NEEDS-ACTION") != 2 {
		t.Fatalf("request must emit NEEDS-ACTION for all invitees: %s", body)
	}
	if strings.Contains(body, "PARTSTAT=DECLINED") || strings.Contains(body, "PARTSTAT=ACCEPTED") {
		t.Fatalf("request leaked stored partstat values: %s", body)
	}
}
