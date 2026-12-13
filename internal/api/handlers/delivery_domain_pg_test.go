package handlers

// F19（v2.7.4）：配送健康度按域名范围的统计必须用真实 PostgreSQL 证明。
// TenantDeliveryOutcomeCountsForDomains 在同一个租户内匹配 sender_domain 或
// recipient_domain；跨租户的行、未被授权的域名、以及显式空数组 / NULL 传参都不能计入。

import (
	"context"
	"reflect"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgtype"

	"github.com/bushixiucai/urmail/internal/db"
	"github.com/bushixiucai/urmail/internal/store"
	"github.com/bushixiucai/urmail/internal/timeutil"
)

func deliveryDomainCounts(t *testing.T, q *store.Queries, tenantID int64, start, end time.Time, domains []string) map[string]int64 {
	t.Helper()
	rows, err := q.TenantDeliveryOutcomeCountsForDomains(context.Background(), store.TenantDeliveryOutcomeCountsForDomainsParams{
		TenantID:    pgtype.Int8{Int64: tenantID, Valid: true},
		OccurredAt:  timeutil.Micro(start),
		WindowEnd:   timeutil.Micro(end),
		DomainFqdns: domains,
	})
	if err != nil {
		t.Fatalf("domain counts: %v", err)
	}
	out := make(map[string]int64, len(rows))
	for _, row := range rows {
		out[row.Status] = row.Count
	}
	return out
}

func assertDeliveryDomainCounts(t *testing.T, label string, got, want map[string]int64) {
	t.Helper()
	if len(got) == 0 && len(want) == 0 {
		return
	}
	if !reflect.DeepEqual(got, want) {
		t.Fatalf("%s = %v, want %v", label, got, want)
	}
}

func TestTenantDeliveryOutcomeCountsForDomainsPG(t *testing.T) {
	platform, app := authIntegrationDatabase(t)
	ctx := context.Background()
	var brandID int64
	if err := platform.QueryRow(ctx, "INSERT INTO brands(slug,name) VALUES('delivery-domains','Delivery') RETURNING id").Scan(&brandID); err != nil {
		t.Fatal(err)
	}
	tenantA, tenantB := int64(0), int64(0)
	for i, dest := range []*int64{&tenantA, &tenantB} {
		if err := platform.QueryRow(ctx, "INSERT INTO tenants(brand_id,name,slug,status) VALUES($1,$2,$3,'active') RETURNING id",
			brandID, string(rune('A'+i)), string(rune('a'+i))).Scan(dest); err != nil {
			t.Fatal(err)
		}
	}

	end := time.Now().UTC()
	start := end.Add(-2 * time.Hour)
	occurred := end.Add(-time.Hour)
	insert := func(tenantID int64, queueID, senderDomain, recipient, recipientDomain, status string, at time.Time) {
		t.Helper()
		if _, err := platform.Exec(ctx, `INSERT INTO delivery_events(tenant_id,instance,queue_id,sender,sender_domain,recipient,recipient_domain,status,occurred_at)
			VALUES($1,'postfix',$2,$3,$4,$5,$6,$7,$8)`,
			tenantID, queueID, "sender@"+senderDomain, senderDomain, recipient, recipientDomain, status, at); err != nil {
			t.Fatalf("insert %s: %v", queueID, err)
		}
	}
	// 租户 A：发件域命中、收件域命中、无关域、第二个授权域。
	insert(tenantA, "Q1", "a.example", "bob@dest.test", "dest.test", "sent", occurred)
	insert(tenantA, "Q2", "other.example", "carl@a.example", "a.example", "bounced", occurred.Add(time.Second))
	insert(tenantA, "Q3", "unrelated.example", "dan@else.test", "else.test", "deferred", occurred.Add(2*time.Second))
	insert(tenantA, "Q4", "a2.example", "erin@x.test", "x.test", "sent", occurred.Add(3*time.Second))
	// 租户 B：同一个域名 a.example，跨租户绝不能被租户 A 的统计吃掉。
	insert(tenantB, "Q5", "a.example", "frank@dest.test", "dest.test", "sent", occurred)

	q := db.Queries(platform)

	// 发件域命中（Q1）与收件域命中（Q2）都计入；Q3 的无关域不计入。
	assertDeliveryDomainCounts(t, "tenant A a.example",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{"a.example"}),
		map[string]int64{"sent": 1, "bounced": 1})
	// 只授权第二个域。
	assertDeliveryDomainCounts(t, "tenant A a2.example",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{"a2.example"}),
		map[string]int64{"sent": 1})
	// 多个授权域合并计数。
	assertDeliveryDomainCounts(t, "tenant A two domains",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{"a.example", "a2.example"}),
		map[string]int64{"sent": 2, "bounced": 1})
	// 收件域本身也可作为过滤域。
	assertDeliveryDomainCounts(t, "tenant A recipient domain",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{"dest.test"}),
		map[string]int64{"sent": 1})
	// 同一个域名在租户 B 里只剩自己的那一行（跨租户不命中）。
	assertDeliveryDomainCounts(t, "tenant B a.example",
		deliveryDomainCounts(t, q, tenantB, start, end, []string{"a.example"}),
		map[string]int64{"sent": 1})
	// 未授权的域名返回 0。
	assertDeliveryDomainCounts(t, "tenant A unrelated",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{"nobody.test"}),
		map[string]int64{})
	// 显式空数组：unnest 空集合，EXISTS 恒假，返回 0。
	assertDeliveryDomainCounts(t, "tenant A empty slice",
		deliveryDomainCounts(t, q, tenantA, start, end, []string{}),
		map[string]int64{})
	// nil / NULL 传参：同样不能退化成“不过滤”。
	assertDeliveryDomainCounts(t, "tenant A nil slice",
		deliveryDomainCounts(t, q, tenantA, start, end, nil),
		map[string]int64{})

	// 生产路径：请求内是租户事务（SET LOCAL urmail.tenant_id + RLS），结果必须一致。
	tx, err := app.TenantTx(ctx, tenantA)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	assertDeliveryDomainCounts(t, "tenant A via tenant tx",
		deliveryDomainCounts(t, store.New(tx), tenantA, start, end, []string{"a.example"}),
		map[string]int64{"sent": 1, "bounced": 1})
	// 租户事务里查别人：RLS + tenant_id 谓词双保险，仍然是空。
	assertDeliveryDomainCounts(t, "tenant B via tenant A tx",
		deliveryDomainCounts(t, store.New(tx), tenantB, start, end, []string{"a.example"}),
		map[string]int64{})
}
