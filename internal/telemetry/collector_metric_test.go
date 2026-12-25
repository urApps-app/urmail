package telemetry

import (
	"testing"

	"github.com/prometheus/client_golang/prometheus"

	domainMail "github.com/bushixiucai/urmail/internal/domain/mail"
)

func TestShouldCountDeliveryMetric(t *testing.T) {
	if shouldCountDeliveryMetric(nil, "") {
		t.Fatal("nil event must not be counted")
	}
	cases := []struct {
		name   string
		line   string
		sender string
		want   bool
	}{
		{
			name:   "smtp bounced counted",
			line:   "Dec 25 09:14:47 box postfix/smtp[850309]: 2A094C48594: to=<admin@example.test>, relay=mx.example.test[192.0.2.1]:25, delay=6.4, dsn=5.5.2, status=bounced (500 5.5.2 Syntax error)",
			sender: "alice@example.test",
			want:   true,
		},
		{
			name: "bounce daemon sender non-delivery notification skipped",
			line: "Dec 25 09:14:47 box postfix/bounce[850310]: 2A094C48594: sender non-delivery notification: 69A65C485A2",
			want: false,
		},
		{
			name: "multi-instance bounce daemon notification skipped",
			line: "Oct 23 14:00:03 mail postfix-out/bounce[1234]: 4S123456789: sender non-delivery notification: 5A1B2C3D4E",
			want: false,
		},
		{
			name: "bounce daemon delivery status report skipped",
			line: "Oct 23 14:00:03 mail postfix/bounce[1234]: 4S123456789: delivery status report: 5.1.1 User not found",
			want: false,
		},
		{
			name: "local lmtp null-sender DSN delivery skipped",
			line: "Dec 25 09:14:48 box postfix/lmtp[850311]: 69A65C485A2: to=<alice@example.test>, relay=box.example.test[private/dovecot-lmtp], delay=0.1, dsn=2.0.0, status=sent (250 2.0.0 Saved)",
			want: false,
		},
		{
			name:   "local lmtp normal inbound delivery counted",
			line:   "Dec 25 09:14:48 box postfix/lmtp[850311]: 69A65C485A2: to=<alice@example.test>, relay=box.example.test[private/dovecot-lmtp], delay=0.1, dsn=2.0.0, status=sent (250 2.0.0 Saved)",
			sender: "bob@remote.example",
			want:   true,
		},
		{
			name: "smtpd client bookkeeping skipped",
			line: "Dec 25 09:14:45 box postfix/submission/smtpd[850300]: 2A094C48594: client=localhost[127.0.0.1], sasl_method=PLAIN, sasl_username=alice@example.test",
			want: false,
		},
		{
			name: "cleanup message-id bookkeeping skipped",
			line: "Dec 25 09:14:46 box postfix/cleanup[850301]: 2A094C48594: message-id=<msg-1@example.test>",
			want: false,
		},
		{
			name: "noqueue smtpd reject bookkeeping skipped",
			line: "Dec 25 09:14:46 box postfix/smtpd[850302]: NOQUEUE: reject: RCPT from remote[192.0.2.1]: 550 5.1.1 User unknown; from=<a@remote.example> to=<bad@example.test>",
			want: false,
		},
		{
			name: "explicit unknown status word still counted",
			line: "Oct 23 14:00:07 mail postfix/smtp[2345]: 4S123456789: to=<user@remote.example.com>, relay=mx[1.2.3.4]:25, delay=1.4, dsn=2.0.0, status=warning (250 Ok)",
			want: true,
		},
		{
			name: "error daemon with recipient bounced counted",
			line: "Oct 23 14:00:04 mail postfix/error[1234]: 4S123456789: to=<nosuchuser@example.org>, relay=none, delay=0.2, dsn=5.1.1, status=bounced (user unknown)",
			want: true,
		},
		{
			name: "error daemon fatal delivery error counted",
			line: "Oct 23 14:00:04 mail postfix/error[1234]: 4S123456789: fatal: delivery error: bounced to nosuchuser@example.org",
			want: true,
		},
		{
			name: "qmgr queued counted",
			line: "Oct 23 14:00:00 mail postfix/qmgr[1234]: 4S123456789: from=<a@example.test>, size=10, nrcpt=1 (queue active)",
			want: true,
		},
		{
			name: "qmgr expired counted",
			line: "Oct 23 14:00:05 mail postfix/qmgr[1234]: 4S123456789: status=expired, returned to sender",
			want: true,
		},
		{
			name: "smtp sent counted",
			line: "Oct 23 14:00:01 mail postfix/smtp[1234]: 4S123456789: to=<a@example.test>, relay=mx.example.test[192.0.2.1]:25, delay=1.2, dsn=2.0.0, status=sent (250 OK)",
			want: true,
		},
		{
			name: "smtp deferred counted",
			line: "Oct 23 14:00:02 mail postfix/smtp[1234]: 4S123456789: to=<a@example.test>, relay=mx.example.test[192.0.2.1]:25, delay=2.1, dsn=4.0.0, status=deferred (450 try again)",
			want: true,
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			ev, err := domainMail.ParsePostfixLogLine(tc.line)
			if err != nil {
				t.Fatalf("ParsePostfixLogLine failed: %v", err)
			}
			sender := tc.sender
			if sender == "" {
				sender = ev.Sender
			}
			if got := shouldCountDeliveryMetric(ev, sender); got != tc.want {
				t.Fatalf("shouldCountDeliveryMetric(%+v, %q) = %v, want %v", ev, sender, got, tc.want)
			}
		})
	}
}

func TestDeliveryEventsCounterPreInitialized(t *testing.T) {
	families, err := prometheus.DefaultGatherer.Gather()
	if err != nil {
		t.Fatal(err)
	}
	seen := make(map[string]bool)
	for _, fam := range families {
		if fam.GetName() != "urmail_delivery_events_total" {
			continue
		}
		for _, m := range fam.Metric {
			for _, l := range m.Label {
				if l.GetName() == "status" {
					seen[l.GetValue()] = true
				}
			}
		}
	}
	for _, status := range domainMail.AcceptedDeliveryStatuses() {
		if !seen[status] {
			t.Fatalf("urmail_delivery_events_total missing pre-initialized status %q", status)
		}
	}
}
