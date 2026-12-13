package trash_test

// F12（v2.7.4）：回收站后端搜索。这些用例跑真实 PostgreSQL：ListSearch 的 SQL 用
// strpos(lower(...), lower(q)) 在标题、集合名与外部来源名上做大小写不敏感的包含匹配，
// 并证明 q 里的 % / _ 是字面量（不是 LIKE 通配符）、跨邮箱不可见、q 与键集游标可以组合。

import (
	"errors"
	"testing"

	"github.com/bushixiucai/urmail/internal/services/workspace/trash"
)

// seedTrashedEvent 插入一条事件、改标题并软删除（走墓碑触发器打标）。
func (e *env) seedTrashedEvent(box, cal int64, uid, summary string) int64 {
	e.t.Helper()
	id := e.event(box, cal, uid)
	e.exec(`UPDATE mailbox_events SET summary=$2 WHERE id=$1`, id, summary)
	e.softDeleteEvent(id)
	return id
}

func (e *env) seedTrashedContact(box, book int64, name string) int64 {
	e.t.Helper()
	id := e.contact(box, book, name)
	e.softDeleteContact(id)
	return id
}

func trashIDs(page trash.ListPage) []int64 {
	out := make([]int64, len(page.Items))
	for i, it := range page.Items {
		out[i] = it.ID
	}
	return out
}

func assertTrashIDs(t *testing.T, got []int64, want ...int64) {
	t.Helper()
	if len(got) != len(want) {
		t.Fatalf("ids = %v, want %v", got, want)
	}
	set := make(map[int64]int, len(got))
	for _, id := range got {
		set[id]++
	}
	for _, id := range want {
		if set[id] != 1 {
			t.Fatalf("ids = %v, want %v", got, want)
		}
	}
}

// TestListSearchMatchesTitleCollectionAndSource 覆盖三个命中维度、大小写不敏感，以及联系人类型。
func TestListSearchMatchesTitleCollectionAndSource(t *testing.T) {
	e := newEnv(t)
	ctx := e.ctx
	svc := e.svc()

	// 标题命中。
	titleHit := e.seedTrashedEvent(e.boxA, e.calA, "dentist", "Dentist Appointment")
	// 集合名命中：另一个日历叫 Offsite Planning，标题不含搜索词。
	var offsiteCal int64
	e.scan(&offsiteCal, `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,$3) RETURNING id`, e.tenant, e.boxA, "Offsite Planning")
	collectionHit := e.seedTrashedEvent(e.boxA, offsiteCal, "offsite", "Quarterly review")
	// 来源名命中：独立日历绑定一个叫 Corporate DAV 的外部来源，标题与集合名都不含搜索词。
	// 注意：绑定 pull 链路后该集合对外部来源只读（数据库守卫），所以先造条目再绑定。
	var sourceCal int64
	e.scan(&sourceCal, `INSERT INTO mailbox_calendars(tenant_id,mailbox_id,name) VALUES($1,$2,$3) RETURNING id`, e.tenant, e.boxA, "Shared Feed")
	sourceHit := e.seedTrashedEvent(e.boxA, sourceCal, "source", "Weekly sync")
	sourceLink := e.link("calendar", e.boxA, sourceCal, "pull")
	e.exec(`UPDATE workspace.dav_sources SET name=$2 WHERE id=$1`, sourceLink, "Corporate DAV")
	// 联系人：地址簿名与联系人来源名同样可命中。
	var clientsBook int64
	e.scan(&clientsBook, `INSERT INTO mailbox_addressbooks(tenant_id,mailbox_id,name) VALUES($1,$2,$3) RETURNING id`, e.tenant, e.boxA, "Clients 2026")
	bookHit := e.seedTrashedContact(e.boxA, clientsBook, "Grace Hopper")
	sourceBookLink := e.link("contacts", e.boxA, clientsBook, "pull")
	e.exec(`UPDATE workspace.dav_sources SET name=$2 WHERE id=$1`, sourceBookLink, "Clients DAV")
	contactTitleHit := e.seedTrashedContact(e.boxA, e.bookA, "Ada Lovelace")

	// 不相关的条目在任何搜索里都不应出现。
	noise := e.seedTrashedEvent(e.boxA, e.calA, "noise", "Lunch")

	cases := []struct {
		name string
		kind trash.Kind
		q    string
		want []int64
	}{
		{name: "title", kind: trash.KindEvent, q: "dentist", want: []int64{titleHit}},
		{name: "title case-insensitive", kind: trash.KindEvent, q: "DENTIST apPOINTMENT", want: []int64{titleHit}},
		{name: "collection name", kind: trash.KindEvent, q: "offsite", want: []int64{collectionHit}},
		{name: "collection name case-insensitive", kind: trash.KindEvent, q: "OFFSITE planning", want: []int64{collectionHit}},
		{name: "source name", kind: trash.KindEvent, q: "corporate", want: []int64{sourceHit}},
		{name: "source name case-insensitive", kind: trash.KindEvent, q: "CoRpOrAtE dAv", want: []int64{sourceHit}},
		{name: "contact title", kind: trash.KindContact, q: "lovelace", want: []int64{contactTitleHit}},
		{name: "contact addressbook", kind: trash.KindContact, q: "clients 2026", want: []int64{bookHit}},
		{name: "contact source", kind: trash.KindContact, q: "clients dav", want: []int64{bookHit}},
		{name: "no match", kind: trash.KindEvent, q: "quarterly review x", want: nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			page, err := svc.ListSearch(ctx, e.ownerA(), tc.kind, "", tc.q, 50)
			if err != nil {
				t.Fatal(err)
			}
			assertTrashIDs(t, trashIDs(page), tc.want...)
		})
	}

	// 空搜索词退回原 List 语义：不过滤（noise 也可见）。
	all, err := svc.ListSearch(ctx, e.ownerA(), trash.KindEvent, "", "   ", 50)
	if err != nil {
		t.Fatal(err)
	}
	if len(all.Items) != 4 {
		t.Fatalf("blank q should not filter, got %v", trashIDs(all))
	}
	for _, id := range trashIDs(all) {
		if id == noise {
			continue
		}
		if id != titleHit && id != collectionHit && id != sourceHit {
			t.Fatalf("unexpected id %d in %v", id, trashIDs(all))
		}
	}

	// 保留的 List 签名与 ListSearch(q="") 一致。
	legacy, err := svc.List(ctx, e.ownerA(), trash.KindEvent, "", 50)
	if err != nil {
		t.Fatal(err)
	}
	assertTrashIDs(t, trashIDs(legacy), trashIDs(all)...)
}

// TestListSearchSpecialCharactersAreLiteral 证明 % 与 _ 不会被当成 LIKE 通配符，单引号也不会破坏 SQL。
func TestListSearchSpecialCharactersAreLiteral(t *testing.T) {
	e := newEnv(t)
	svc := e.svc()
	special := e.seedTrashedEvent(e.boxA, e.calA, "special", "50% off_deal's invitation")
	// 对照组：标题与集合名都不含 % / _ / 单引号，任何一条被命中都说明通配符被注入了。
	e.seedTrashedEvent(e.boxA, e.calA, "plain", "Plain invite")

	for _, q := range []string{"%", "_", "off_", "'", "off_deal's", "%off%", "_off_"} {
		page, err := svc.ListSearch(e.ctx, e.ownerA(), trash.KindEvent, "", q, 50)
		if err != nil {
			t.Fatalf("q=%q: %v", q, err)
		}
		switch q {
		case "%", "_", "off_", "'", "off_deal's":
			assertTrashIDs(t, trashIDs(page), special)
		default:
			// LIKE 语义会把这些当成通配符（%off% / _off_）；strpos 必须当作字面量，一条都不匹配。
			if len(page.Items) != 0 {
				t.Fatalf("q=%q must be literal, got %v", q, trashIDs(page))
			}
		}
	}
}

// TestListSearchIsMailboxScoped：同名条目只在本邮箱可见。
func TestListSearchIsMailboxScoped(t *testing.T) {
	e := newEnv(t)
	svc := e.svc()
	mine := e.seedTrashedEvent(e.boxA, e.calA, "mine", "Secret Standup")
	theirs := e.seedTrashedEvent(e.boxB, e.calB, "theirs", "Secret Standup")

	pageA, err := svc.ListSearch(e.ctx, e.ownerA(), trash.KindEvent, "", "secret", 50)
	if err != nil {
		t.Fatal(err)
	}
	assertTrashIDs(t, trashIDs(pageA), mine)
	pageB, err := svc.ListSearch(e.ctx, e.ownerB(), trash.KindEvent, "", "secret", 50)
	if err != nil {
		t.Fatal(err)
	}
	assertTrashIDs(t, trashIDs(pageB), theirs)

	// 另一个邮箱的标题在 A 的搜索结果里根本不存在。
	if page, err := svc.ListSearch(e.ctx, e.ownerA(), trash.KindEvent, "", "theirs", 50); err != nil || len(page.Items) != 0 {
		t.Fatalf("cross-mailbox search = %v err=%v", trashIDs(page), err)
	}
}

// TestListSearchWithCursorPaginatesMatches 覆盖 q 与键集游标组合：只翻匹配项、不重不漏。
func TestListSearchWithCursorPaginatesMatches(t *testing.T) {
	e := newEnv(t)
	svc := e.svc()
	want := map[int64]bool{}
	for i := 0; i < 5; i++ {
		id := e.seedTrashedContact(e.boxA, e.bookA, "Search Target "+string(rune('1'+i)))
		want[id] = true
	}
	for i := 0; i < 2; i++ {
		e.seedTrashedContact(e.boxA, e.bookA, "Unrelated "+string(rune('1'+i)))
	}

	seen := map[int64]bool{}
	cursor := ""
	pages := 0
	for {
		page, err := svc.ListSearch(e.ctx, e.ownerA(), trash.KindContact, cursor, "search target", 2)
		if err != nil {
			t.Fatal(err)
		}
		pages++
		for _, it := range page.Items {
			if !want[it.ID] {
				t.Fatalf("page %d returned non-matching id %d", pages, it.ID)
			}
			if seen[it.ID] {
				t.Fatalf("duplicate id %d across pages", it.ID)
			}
			seen[it.ID] = true
		}
		if page.NextCursor == "" {
			break
		}
		if pages > 10 {
			t.Fatal("cursor did not terminate")
		}
		cursor = page.NextCursor
	}
	if len(seen) != len(want) {
		t.Fatalf("saw %d of %d matching items", len(seen), len(want))
	}
	for id := range want {
		if !seen[id] {
			t.Fatalf("id %d missing from paginated search", id)
		}
	}
	if pages < 2 {
		t.Fatalf("expected pagination, got %d page(s)", pages)
	}

	// 坏游标仍然报 ErrInvalid，与是否带 q 无关。
	if _, err := svc.ListSearch(e.ctx, e.ownerA(), trash.KindContact, "!!not-a-cursor", "search", 2); !errors.Is(err, trash.ErrInvalid) {
		t.Fatalf("bad cursor error = %v", err)
	}
}
