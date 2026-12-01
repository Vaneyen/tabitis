// The small database interface store-core.js uses, over SQLite's own
// JavaScript API ("oo1"). Used by the background's worker on the phone and by
// the Node tests (in-memory database).
export function adapt(oo1db) {
  const rows = (sql, args) => oo1db.exec({ sql, bind: args && args.length ? args : undefined, rowMode: "object", returnValue: "resultRows" });
  let depth = 0;
  const a = {
    exec(sql) { oo1db.exec(sql); },
    all: (sql, args) => rows(sql, args),
    get: (sql, args) => rows(sql, args)[0],
    run(sql, args) {
      oo1db.exec({ sql, bind: args && args.length ? args : undefined });
      return { changes: oo1db.changes(), lastId: Number(oo1db.selectValue("SELECT last_insert_rowid()")) };
    },
    // Nested calls join the outer transaction.
    tx(fn) {
      if (depth > 0) { depth++; try { return fn(); } finally { depth--; } }
      depth = 1;
      oo1db.exec("BEGIN IMMEDIATE");
      try { const r = fn(); oo1db.exec("COMMIT"); return r; }
      catch (e) { try { oo1db.exec("ROLLBACK"); } catch (_) { /* already rolled back */ } throw e; }
      finally { depth = 0; }
    },
    bytes: () => Number(oo1db.selectValue("PRAGMA page_count")) * Number(oo1db.selectValue("PRAGMA page_size")),
  };
  a.exec("PRAGMA foreign_keys = ON");
  return a;
}
