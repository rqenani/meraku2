import express from 'express';
import cors from 'cors';
import morgan from 'morgan';
import path from 'path';
import { fileURLToPath } from 'url';
import fs from 'fs';
import fetch from 'node-fetch';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// ---- Config ----
const PORT = Number(process.env.PORT || 8080);
const ADMIN_TOKEN = process.env.ADMIN_TOKEN || 'admin-secret';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN || '*';
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const DB_FILE = process.env.DB_FILE || path.join(DATA_DIR, 'bibloteka.sqlite');

fs.mkdirSync(DATA_DIR, { recursive: true });

// ---- DB Loader (better-sqlite3 -> sql.js fallback) ----
let DB_MODE = 'better-sqlite3';
let db = null;
let better = null;
try {
  const mod = await import('better-sqlite3');
  better = mod.default || mod;
  db = new better(DB_FILE);
  db.pragma('journal_mode = WAL');
  console.log('[DB] better-sqlite3 OK ->', DB_FILE);
} catch (e) {
  console.warn('[DB] better-sqlite3 failed, falling back to sql.js (WASM).', e?.message || e);
  DB_MODE = 'sqljs';
  const initSqlJs = (await import('sql.js')).default;
  const SQL = await initSqlJs({
    locateFile: f => path.join(__dirname, 'node_modules/sql.js/dist', f),
  });
  let fileBuf = null;
  try { fileBuf = fs.readFileSync(DB_FILE); } catch {}
  db = new SQL.Database(fileBuf);
  // persist every N seconds
  setInterval(() => {
    try {
      const data = db.export();
      fs.writeFileSync(DB_FILE, Buffer.from(data));
    } catch {}
  }, 5000);
  console.log('[DB] sql.js OK ->', DB_FILE);
}

// Helpers for unified exec/prepare depending on mode
function run(sql, params = []) {
  if (DB_MODE === 'better-sqlite3') {
    return db.prepare(sql).run(...params);
  } else {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    stmt.step();
    stmt.free();
    return { changes: 1, lastInsertRowid: db.exec('SELECT last_insert_rowid() AS id')[0]?.values?.[0]?.[0] || 0 };
  }
}
function all(sql, params = []) {
  if (DB_MODE === 'better-sqlite3') {
    return db.prepare(sql).all(...params);
  } else {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }
}
function get(sql, params = []) {
  if (DB_MODE === 'better-sqlite3') {
    return db.prepare(sql).get(...params);
  } else {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const row = stmt.step() ? stmt.getAsObject() : undefined;
    stmt.free();
    return row;
  }
}

// ---- Migrations ----
function migrate() {
  run(`CREATE TABLE IF NOT EXISTS books (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    external_source TEXT,
    external_id TEXT,
    title TEXT NOT NULL,
    author TEXT,
    cover_url TEXT,
    isbn TEXT,
    created_at TEXT DEFAULT (datetime('now'))
  )`);

  run(`CREATE TABLE IF NOT EXISTS listings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL,            -- sell|rent|digital|buy
    book_id INTEGER NOT NULL,
    price REAL,
    quantity INTEGER DEFAULT 1,
    condition TEXT DEFAULT 'good', -- new|good|used
    contact_name TEXT,
    contact_phone TEXT,
    contact_email TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_listings_book ON listings(book_id)`);

  run(`CREATE TABLE IF NOT EXISTS inventory (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    price REAL,
    condition TEXT DEFAULT 'good',
    owner_name TEXT,
    owner_phone TEXT,
    owner_email TEXT,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_inventory_book ON inventory(book_id)`);

  run(`CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    book_id INTEGER NOT NULL,
    user_name TEXT NOT NULL,
    body TEXT NOT NULL,
    flagged_count INTEGER DEFAULT 0,
    hidden INTEGER DEFAULT 0,
    created_at TEXT DEFAULT (datetime('now')),
    FOREIGN KEY(book_id) REFERENCES books(id) ON DELETE CASCADE
  )`);
  run(`CREATE INDEX IF NOT EXISTS idx_comments_book ON comments(book_id, created_at)`);

  run(`CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message TEXT NOT NULL,
    created_at TEXT DEFAULT (datetime('now'))
  )`);
}
migrate();

// ---- SSE Bus ----
const clients = new Set();
function pushNotification(message) {
  try {
    run(`INSERT INTO notifications(message) VALUES (?)`, [message]);
  } catch {}
  for (const res of clients) {
    res.write(`event: tick\n`);
    res.write(`data: ${JSON.stringify({ message })}\n\n`);
  }
}

// ---- Express ----
const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(cors({
  origin: ALLOWED_ORIGIN === '*' ? true : ALLOWED_ORIGIN,
  credentials: true
}));
app.use(morgan('dev'));

// Health
app.get('/api/health', (req,res)=> res.json({ status:'ok', db: DB_MODE }));

// ---- Books ----
app.get('/api/books', (req,res)=>{
  const q = (req.query.search || '').trim();
  const withInv = String(req.query.withInventory || '0') === '1';
  const onlyInStock = String(req.query.onlyInStock || '0') === '1';
  let rows = [];
  if (onlyInStock) {
    if (q) {
      rows = all(`
        SELECT b.* FROM books b
        JOIN (SELECT book_id, SUM(quantity) AS qty FROM inventory GROUP BY book_id HAVING qty > 0) inv
          ON inv.book_id = b.id
        WHERE b.title LIKE ? OR b.author LIKE ?
        ORDER BY b.id DESC LIMIT 200
      `, [ `%${q}%`, `%${q}%` ]);
    } else {
      rows = all(`
        SELECT b.* FROM books b
        JOIN (SELECT book_id, SUM(quantity) AS qty FROM inventory GROUP BY book_id HAVING qty > 0) inv
          ON inv.book_id = b.id
        ORDER BY b.id DESC LIMIT 200
      `, []);
    }
  } else {
    if (q) {
      rows = all(`SELECT * FROM books WHERE title LIKE ? OR author LIKE ? ORDER BY id DESC LIMIT 100`, [`%${q}%`,`%${q}%`]);
    } else {
      rows = all(`SELECT * FROM books ORDER BY id DESC LIMIT 100`);
    }
  }
  if (withInv) {
    for (const r of rows) {
      const agg = get(`SELECT COALESCE(SUM(quantity),0) as total_quantity, MIN(price) as min_price FROM inventory WHERE book_id=?`, [r.id]) || {total_quantity:0,min_price:null};
      r.total_quantity = agg.total_quantity || 0;
      r.min_price = agg.min_price;
    }
  }
  res.json(rows);
});

app.post('/api/books', (req,res)=>{
  const { external_source, external_id, title, author, cover_url, isbn } = req.body || {};
  if (!title) return res.status(400).json({ error:'title required' });
  const r = run(`INSERT INTO books(external_source, external_id, title, author, cover_url, isbn) VALUES (?,?,?,?,?,?)`,
    [external_source||null, external_id||null, title, author||null, cover_url||null, isbn||null]);
  res.status(201).json(get(`SELECT * FROM books WHERE id=?`, [r.lastInsertRowid]));
});

// ---- Listings ----
app.get('/api/listings', (req,res)=>{
  const bookId = Number(req.query.book_id||0);
  if (!bookId) return res.json([]);
  const rows = all(`SELECT * FROM listings WHERE book_id=? ORDER BY id DESC`, [bookId]);
  res.json(rows);
});

app.post('/api/listings', (req,res)=>{
  const { type, book_id, price, quantity, condition, contact_name, contact_phone, contact_email } = req.body || {};
  if (!type || !book_id) return res.status(400).json({ error:'type, book_id required' });
  run(`INSERT INTO listings(type, book_id, price, quantity, condition, contact_name, contact_phone, contact_email)
       VALUES (?,?,?,?,?,?,?,?)`,
       [type, book_id, price ?? null, quantity ?? 1, condition || 'good', contact_name||null, contact_phone||null, contact_email||null]);
  const book = get(`SELECT title FROM books WHERE id=?`, [book_id]);
  const verb = type==='sell' ? 'shiti' : type==='rent' ? 'dha me qera' : type==='digital' ? 'ofroi' : 'po kërkon';
  pushNotification(`${contact_name || 'Dikush'} ${verb} librin "${book?.title || 'libër'}"`);
  res.status(201).json({ ok:true });
});

// ---- Inventory ----
app.get('/api/inventory/aggregate', (req,res)=>{
  const bookId = Number(req.query.book_id||0);
  if (!bookId) return res.json({ total_quantity:0, min_price:null });
  const agg = get(`SELECT COALESCE(SUM(quantity),0) as total_quantity, MIN(price) as min_price FROM inventory WHERE book_id=?`, [bookId]) || { total_quantity:0, min_price:null };
  res.json({ total_quantity: agg.total_quantity || 0, min_price: agg.min_price });
});

app.post('/api/inventory', (req,res)=>{
  const { book_id, quantity, price, condition, owner_name, owner_phone, owner_email } = req.body || {};
  if (!book_id || !quantity) return res.status(400).json({ error:'book_id, quantity required' });
  run(`INSERT INTO inventory(book_id, quantity, price, condition, owner_name, owner_phone, owner_email)
       VALUES (?,?,?,?,?,?,?)`,
       [book_id, quantity, price ?? null, condition || 'good', owner_name||null, owner_phone||null, owner_email||null]);
  const book = get(`SELECT title FROM books WHERE id=?`, [book_id]);
  pushNotification(`${owner_name || 'Dikush'} shtoi në inventar "${book?.title || 'libër'}" (${quantity} copë)`);
  res.status(201).json({ ok:true });
});

// ---- Comments ----
app.get('/api/comments', (req,res)=>{
  const bookId = Number(req.query.book_id||0);
  if (!bookId) return res.json([]);
  const isAdmin = req.get('X-Admin-Token') === ADMIN_TOKEN;
  const rows = isAdmin ?
    all(`SELECT * FROM comments WHERE book_id=? ORDER BY id DESC LIMIT 200`, [bookId]) :
    all(`SELECT * FROM comments WHERE book_id=? AND hidden=0 ORDER BY id DESC LIMIT 200`, [bookId]);
  res.json(rows);
});

app.post('/api/comments', (req,res)=>{
  const { book_id, user_name, body } = req.body || {};
  if (!book_id || !user_name || !body) return res.status(400).json({ error:'book_id, user_name, body required' });
  run(`INSERT INTO comments(book_id, user_name, body) VALUES (?,?,?)`, [book_id, user_name.trim(), body.trim()]);
  const b = get(`SELECT title FROM books WHERE id=?`, [book_id]);
  pushNotification(`${user_name} komentoi për "${b?.title || 'libër'}"`);
  res.status(201).json({ ok:true });
});

app.post('/api/comments/:id/flag', (req,res)=>{
  const id = Number(req.params.id);
  const row = get(`SELECT flagged_count FROM comments WHERE id=?`, [id]);
  if (!row) return res.status(404).json({ error:'Not found' });
  const threshold = Number(process.env.FLAG_THRESHOLD || 3);
  run(`UPDATE comments SET flagged_count = flagged_count + 1 WHERE id=?`, [id]);
  const updated = get(`SELECT flagged_count FROM comments WHERE id=?`, [id]) || { flagged_count: 0 };
  if ((updated.flagged_count || 0) >= threshold) run(`UPDATE comments SET hidden=1 WHERE id=?`, [id]);
  res.json({ ok:true, flagged_count: updated.flagged_count });
});

function requireAdmin(req,res,next){
  if (req.get('X-Admin-Token') !== ADMIN_TOKEN) return res.status(401).json({ error:'unauthorized' });
  return next();
}
app.patch('/api/comments/:id/hide', requireAdmin, (req,res)=>{
  const id = Number(req.params.id);
  const val = String(req.query.value || '1') === '1' ? 1 : 0;
  run(`UPDATE comments SET hidden=? WHERE id=?`, [val, id]);
  res.json({ ok:true });
});
app.delete('/api/comments/:id', requireAdmin, (req,res)=>{
  const id = Number(req.params.id);
  run(`DELETE FROM comments WHERE id=?`, [id]);
  res.status(204).end();
});

// ---- External API proxies ----
app.get('/api/ext/openlibrary', async (req,res)=>{
  const q = (req.query.query || '').trim();
  const limit = Number(req.query.limit || 20);
  if (!q) return res.json([]);
  try {
    const r = await fetch(`https://openlibrary.org/search.json?q=${encodeURIComponent(q)}&limit=${limit}&fields=key,title,author_name,cover_i,isbn`);
    const data = await r.json();
    const out = (data.docs || []).map(d => ({
      source: 'openlibrary',
      external_id: d.key,
      title: d.title || 'Pa titull',
      author: (d.author_name || ['I panjohur']).join(', '),
      cover_url: d.cover_i ? `https://covers.openlibrary.org/b/id/${d.cover_i}-M.jpg` : null,
      isbn: d.isbn?.[0] || null
    }));
    res.json(out);
  } catch(e){ res.status(500).json({ error:'openlibrary failed' }); }
});

app.get('/api/ext/google-books', async (req,res)=>{
  const q = (req.query.query || '').trim();
  const max = Number(req.query.max || 20);
  if (!q) return res.json([]);
  const key = process.env.GOOGLE_BOOKS_KEY || '';
  const url = new URL('https://www.googleapis.com/books/v1/volumes');
  url.searchParams.set('q', q);
  url.searchParams.set('maxResults', String(Math.min(40, Math.max(1,max))));
  if (key) url.searchParams.set('key', key);
  try {
    const r = await fetch(url);
    const data = await r.json();
    const out = (data.items || []).map(item => {
      const v = item.volumeInfo || {};
      const isbn = (v.industryIdentifiers || [])[0]?.identifier || null;
      const cover = (v.imageLinks && (v.imageLinks.thumbnail || v.imageLinks.smallThumbnail)) || null;
      return {
        source: 'google',
        external_id: item.id,
        title: v.title || 'Pa titull',
        author: (v.authors || ['I panjohur']).join(', '),
        cover_url: cover,
        isbn
      };
    });
    res.json(out);
  } catch(e){ res.status(500).json({ error:'google-books failed' }); }
});

// ---- Notifications ----
app.get('/api/notifications/stream', (req,res)=>{
  res.setHeader('Content-Type','text/event-stream');
  res.setHeader('Cache-Control','no-cache');
  res.setHeader('Connection','keep-alive');
  res.flushHeaders?.();
  clients.add(res);
  // send last 10
  try {
    const last = all(`SELECT message FROM notifications ORDER BY id DESC LIMIT 10`);
    for (const l of last.reverse()) {
      res.write(`event: tick\n`);
      res.write(`data: ${JSON.stringify({ message: l.message })}\n\n`);
    }
  } catch {}
  req.on('close', ()=> clients.delete(res));
});

app.post('/api/_debug_emit', (req,res)=>{
  if (req.get('X-Admin-Token') !== ADMIN_TOKEN) return res.status(401).json({ error:'unauthorized' });
  const message = (req.body && req.body.message) || 'ping';
  pushNotification(message);
  res.json({ ok:true });
});

// ---- Static ----
app.use('/', express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));

// ---- Start ----
app.listen(PORT, ()=>{
  console.log(`Bibloteka (SQLite:${DB_MODE}) në port ${PORT}`);
});
