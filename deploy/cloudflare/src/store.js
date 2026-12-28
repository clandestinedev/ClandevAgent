import {empty, fail, field, json, now, uuid} from './common.js';

// Each user has a distinct SQLite-backed Durable Object. 'parent' groups chat messages,
// project files and events without ever loading other users' rows.
export class Store {
  constructor(ctx) {
    this.ctx = ctx;
    this.sql = ctx.storage.sql;
    this.sql.exec("CREATE TABLE IF NOT EXISTS records(kind TEXT,id TEXT,parent TEXT,updated TEXT,data TEXT,PRIMARY KEY(kind,id));" +
      "CREATE INDEX IF NOT EXISTS by_parent ON records(kind,parent,updated);" +
      "CREATE TABLE IF NOT EXISTS chunks(id TEXT,part INTEGER,data BLOB,PRIMARY KEY(id,part))");
  }
  get(kind, id, required = true) {
    const row = this.sql.exec('SELECT data FROM records WHERE kind=? AND id=?',kind,id).toArray()[0];
    if (!row && required) fail(404,kind + '_not_found');
    return row ? JSON.parse(row.data) : null;
  }
  list(kind, parent='', limit=500, chronological=false) {
    const order = chronological ? 'rowid ASC' : 'updated DESC,rowid DESC';
    const rows = this.sql.exec('SELECT data FROM records WHERE kind=? AND parent=? ORDER BY '+order+' LIMIT ?',kind,parent,limit);
    return Array.from(rows, row=>JSON.parse(row.data));
  }
  put(kind, data, parent='') {
    const value = {id:uuid(),created_at:now(),...data,updated_at:now()};
    this.sql.exec('INSERT INTO records VALUES(?,?,?,?,?) ON CONFLICT(kind,id) DO UPDATE SET updated=excluded.updated,data=excluded.data',
      kind,value.id,parent,value.updated_at,JSON.stringify(value));
    return value;
  }
  del(kind,id) { this.sql.exec('DELETE FROM records WHERE kind=? AND id=?',kind,id); }
  clear(kind,parent) { this.sql.exec('DELETE FROM records WHERE kind=? AND parent=?',kind,parent); }
  atomic(fn) { return this.ctx.storage.transactionSync(fn); }
}

export function memories(store,method,id,input) {
  if (!id && method==='GET') return json(store.list('memory'));
  const old = id && store.get('memory',id);
  if (old && method==='DELETE') {
    store.del('memory',id);
    return empty();
  }
  if ((!id && method==='POST') || (old && method==='PATCH')) {
    return json(store.put('memory',{...old,content:field(input.content,2000)}),old?200:201);
  }
  fail(404,'not_found');
}
