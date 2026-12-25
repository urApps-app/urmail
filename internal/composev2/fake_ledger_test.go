package composev2

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"errors"
	"fmt"
	"io"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
)

const fakeBackupLedgerDriverName = "urmail_fake_backup_ledger"

var (
	fakeBackupLedgerRegisterOnce sync.Once
	fakeBackupLedgerSeq          atomic.Int64
	fakeBackupLedgers            sync.Map // dsn -> *fakeBackupLedger
	fakeBackupInsertRe           = regexp.MustCompile(`(?is)^INSERT\s+INTO\s+backup_runs\s*\(([^)]+)\)\s*VALUES\s*\(([^)]+)\)$`)
)

type fakeBackupRunRow struct {
	id           int64
	runUID       string
	state        *string
	offsiteState *string
}

func strPtr(s string) *string { return &s }

type fakeBackupLedger struct {
	mu   sync.RWMutex
	rows map[int64]fakeBackupRunRow
}

func openFakeBackupLedger(t *testing.T, seed ...fakeBackupRunRow) *sql.DB {
	t.Helper()
	fakeBackupLedgerRegisterOnce.Do(func() {
		sql.Register(fakeBackupLedgerDriverName, fakeBackupLedgerDriver{})
	})
	ledger := &fakeBackupLedger{rows: make(map[int64]fakeBackupRunRow, len(seed))}
	for _, r := range seed {
		ledger.rows[r.id] = r
	}
	dsn := fmt.Sprintf("backup-ledger-%d", fakeBackupLedgerSeq.Add(1))
	fakeBackupLedgers.Store(dsn, ledger)
	db, err := sql.Open(fakeBackupLedgerDriverName, dsn)
	if err != nil {
		fakeBackupLedgers.Delete(dsn)
		t.Fatalf("open fake backup ledger: %v", err)
	}
	t.Cleanup(func() {
		_ = db.Close()
		fakeBackupLedgers.Delete(dsn)
	})
	return db
}

type fakeBackupLedgerDriver struct{}

func (fakeBackupLedgerDriver) Open(name string) (driver.Conn, error) {
	v, ok := fakeBackupLedgers.Load(name)
	if !ok {
		return nil, fmt.Errorf("fake backup ledger %q not found", name)
	}
	return &fakeBackupLedgerConn{ledger: v.(*fakeBackupLedger)}, nil
}

type fakeBackupLedgerConn struct {
	ledger *fakeBackupLedger
}

func (c *fakeBackupLedgerConn) Prepare(query string) (driver.Stmt, error) {
	return &fakeBackupLedgerStmt{conn: c, query: query}, nil
}

func (c *fakeBackupLedgerConn) Close() error { return nil }

func (c *fakeBackupLedgerConn) Begin() (driver.Tx, error) {
	return nil, errors.New("transactions unsupported in fake backup ledger")
}

func (c *fakeBackupLedgerConn) QueryContext(_ context.Context, query string, args []driver.NamedValue) (driver.Rows, error) {
	norm := normalizeFakeSQL(query)
	switch norm {
	case "SELECT state, offsite_state FROM backup_runs WHERE id=$1",
		"SELECT state, offsite_state FROM backup_runs WHERE id = $1":
		if len(args) != 1 {
			return nil, fmt.Errorf("fake backup ledger: expected 1 arg, got %d", len(args))
		}
		id, err := fakeArgInt64(args[0].Value)
		if err != nil {
			return nil, err
		}
		c.ledger.mu.RLock()
		row, ok := c.ledger.rows[id]
		c.ledger.mu.RUnlock()
		if !ok {
			return &fakeBackupLedgerRows{cols: []string{"state", "offsite_state"}}, nil
		}
		return &fakeBackupLedgerRows{
			cols: []string{"state", "offsite_state"},
			data: [][]driver.Value{{nullableDriverString(row.state), nullableDriverString(row.offsiteState)}},
		}, nil
	case "SELECT COUNT(*) FROM backup_runs":
		c.ledger.mu.RLock()
		count := int64(len(c.ledger.rows))
		c.ledger.mu.RUnlock()
		return &fakeBackupLedgerRows{
			cols: []string{"count"},
			data: [][]driver.Value{{count}},
		}, nil
	default:
		return nil, fmt.Errorf("fake backup ledger: unsupported query %q", query)
	}
}

func (c *fakeBackupLedgerConn) ExecContext(_ context.Context, query string, args []driver.NamedValue) (driver.Result, error) {
	norm := normalizeFakeSQL(query)
	m := fakeBackupInsertRe.FindStringSubmatch(norm)
	if m == nil {
		return nil, fmt.Errorf("fake backup ledger: unsupported exec %q", query)
	}
	cols := splitFakeCSV(m[1])
	vals := splitFakeCSV(m[2])
	if len(cols) != len(vals) {
		return nil, fmt.Errorf("fake backup ledger: column count %d != value count %d", len(cols), len(vals))
	}
	var (
		row   fakeBackupRunRow
		hasID bool
	)
	for i := range cols {
		col := strings.ToLower(strings.TrimSpace(cols[i]))
		parsed, err := parseFakeValue(vals[i], args)
		if err != nil {
			return nil, fmt.Errorf("fake backup ledger: column %s: %w", col, err)
		}
		v := parsed.val
		if parsed.isNull {
			v = nil
		}
		switch col {
		case "id":
			id, err := fakeArgInt64(v)
			if err != nil {
				return nil, err
			}
			row.id = id
			hasID = true
		case "run_uid":
			if s := fakeArgStringPtr(v); s != nil {
				row.runUID = *s
			}
		case "state":
			row.state = fakeArgStringPtr(v)
		case "offsite_state":
			row.offsiteState = fakeArgStringPtr(v)
		default:
			return nil, fmt.Errorf("fake backup ledger: unknown column %q", col)
		}
	}
	if !hasID {
		return nil, errors.New("fake backup ledger: INSERT missing id")
	}
	c.ledger.mu.Lock()
	defer c.ledger.mu.Unlock()
	if _, exists := c.ledger.rows[row.id]; exists {
		return nil, fmt.Errorf("fake backup ledger: duplicate backup_runs id %d", row.id)
	}
	c.ledger.rows[row.id] = row
	return driver.RowsAffected(1), nil
}

type fakeBackupLedgerStmt struct {
	conn  *fakeBackupLedgerConn
	query string
}

func (s *fakeBackupLedgerStmt) Close() error  { return nil }
func (s *fakeBackupLedgerStmt) NumInput() int { return -1 }

func (s *fakeBackupLedgerStmt) Exec(args []driver.Value) (driver.Result, error) {
	return s.conn.ExecContext(context.Background(), s.query, valuesToNamed(args))
}

func (s *fakeBackupLedgerStmt) Query(args []driver.Value) (driver.Rows, error) {
	return s.conn.QueryContext(context.Background(), s.query, valuesToNamed(args))
}

type fakeBackupLedgerRows struct {
	cols []string
	data [][]driver.Value
	idx  int
}

func (r *fakeBackupLedgerRows) Columns() []string { return r.cols }
func (r *fakeBackupLedgerRows) Close() error      { return nil }

func (r *fakeBackupLedgerRows) Next(dest []driver.Value) error {
	if r.idx >= len(r.data) {
		return io.EOF
	}
	copy(dest, r.data[r.idx])
	r.idx++
	return nil
}

func normalizeFakeSQL(query string) string {
	trimmed := strings.TrimSuffix(strings.TrimSpace(query), ";")
	return strings.Join(strings.Fields(trimmed), " ")
}

func splitFakeCSV(s string) []string {
	parts := strings.Split(s, ",")
	for i := range parts {
		parts[i] = strings.TrimSpace(parts[i])
	}
	return parts
}

type fakeParsedValue struct {
	val    any
	isNull bool
}

func parseFakeValue(token string, args []driver.NamedValue) (fakeParsedValue, error) {
	tok := strings.TrimSpace(token)
	if strings.EqualFold(tok, "NULL") {
		return fakeParsedValue{isNull: true}, nil
	}
	if strings.HasPrefix(tok, "$") {
		idx, err := strconv.Atoi(tok[1:])
		if err != nil || idx < 1 || idx > len(args) {
			return fakeParsedValue{}, fmt.Errorf("placeholder %s out of range (args=%d)", tok, len(args))
		}
		if args[idx-1].Value == nil {
			return fakeParsedValue{isNull: true}, nil
		}
		return fakeParsedValue{val: args[idx-1].Value}, nil
	}
	if len(tok) >= 2 && tok[0] == '\'' && tok[len(tok)-1] == '\'' {
		return fakeParsedValue{val: strings.ReplaceAll(tok[1:len(tok)-1], "''", "'")}, nil
	}
	if n, err := strconv.ParseInt(tok, 10, 64); err == nil {
		return fakeParsedValue{val: n}, nil
	}
	return fakeParsedValue{}, fmt.Errorf("unsupported literal %q", tok)
}

func fakeArgInt64(v any) (int64, error) {
	switch n := v.(type) {
	case int64:
		return n, nil
	case int:
		return int64(n), nil
	default:
		return 0, fmt.Errorf("expected int64 value, got %T", v)
	}
}

func fakeArgStringPtr(v any) *string {
	if v == nil {
		return nil
	}
	switch s := v.(type) {
	case string:
		return &s
	case []byte:
		str := string(s)
		return &str
	default:
		str := fmt.Sprint(s)
		return &str
	}
}

func nullableDriverString(s *string) driver.Value {
	if s == nil {
		return nil
	}
	return *s
}

func valuesToNamed(args []driver.Value) []driver.NamedValue {
	named := make([]driver.NamedValue, len(args))
	for i, v := range args {
		named[i] = driver.NamedValue{Ordinal: i + 1, Value: v}
	}
	return named
}
