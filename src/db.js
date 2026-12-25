// Хранилище: SQLite (встроено в Node.js), файл data/bot.db
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';
import { parseMessage, categoryOf } from './parse.js';

export function openDb(file = process.env.DB_PATH || path.resolve('data', 'bot.db')) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS orders (
      num INTEGER PRIMARY KEY,
      msg_id INTEGER, at TEXT, author TEXT,
      date_from TEXT, date_to TEXT, time TEXT,
      items TEXT, size REAL, kind TEXT, chairs INTEGER,
      address TEXT, phone TEXT, price INTEGER, prepay INTEGER,
      notes TEXT, canceled INTEGER DEFAULT 0, raw TEXT
    );
    CREATE INDEX IF NOT EXISTS orders_date ON orders(date_from);
    CREATE TABLE IF NOT EXISTS payments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id INTEGER, at TEXT, author TEXT, num INTEGER, amount INTEGER, note TEXT
    );
    CREATE INDEX IF NOT EXISTS payments_num ON payments(num);
    CREATE TABLE IF NOT EXISTS money (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      msg_id INTEGER, at TEXT, author TEXT, sign INTEGER, amount INTEGER, text TEXT, category TEXT
    );
    CREATE TABLE IF NOT EXISTS snapshots (
      id INTEGER PRIMARY KEY AUTOINCREMENT, msg_id INTEGER, at TEXT, amount INTEGER
    );
    CREATE TABLE IF NOT EXISTS cancels (msg_id INTEGER, num INTEGER);
    CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);
  `);
  db.function('ulower', (s) => (s == null ? null : String(s).toLowerCase()));
  return db;
}

export function getMeta(db, key) {
  return db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null;
}
export function setMeta(db, key, value) {
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value));
}

// Один раз пересчитать даты старых заказов по исходному тексту после исправления разбора дат
export function repairDates(db) {
  if (getMeta(db, 'dates_v2')) return 0;
  const upd = db.prepare('UPDATE orders SET date_from=?, date_to=? WHERE num=?');
  let n = 0;
  db.exec('BEGIN');
  try {
    for (const o of db.prepare('SELECT num, at, raw, date_from, date_to FROM orders').all()) {
      const p = o.raw && parseMessage(o.raw, o.at);
      if (p?.type !== 'order' || ((p.dateFrom ?? null) === o.date_from && (p.dateTo ?? null) === o.date_to)) continue;
      upd.run(p.dateFrom ?? null, p.dateTo ?? null, o.num);
      n++;
    }
    setMeta(db, 'dates_v2', 1);
    db.exec('COMMIT');
  } catch (e) { db.exec('ROLLBACK'); throw e; }
  return n;
}

// Удалить всё, что было записано из сообщения (для правок и /delete)
export function forgetMessage(db, msgId) {
  let n = 0;
  for (const t of ['payments', 'money', 'snapshots']) n += db.prepare(`DELETE FROM ${t} WHERE msg_id=?`).run(msgId).changes;
  for (const c of db.prepare('SELECT num FROM cancels WHERE msg_id=?').all(msgId)) {
    db.prepare('UPDATE orders SET canceled=0 WHERE num=?').run(c.num);
  }
  n += db.prepare('DELETE FROM cancels WHERE msg_id=?').run(msgId).changes;
  n += db.prepare('DELETE FROM orders WHERE msg_id=?').run(msgId).changes;
  return n;
}

export function nextOrderNum(db) {
  return (db.prepare('SELECT MAX(num) AS m FROM orders').get().m || 0) + 1;
}

/**
 * Записать сообщение в базу. Возвращает описание результата для ответа в чат.
 * msg = { id, at: 'YYYY-MM-DD HH:MM', author, text }
 */
export function ingest(db, msg) {
  const p = parseMessage(msg.text, msg.at);
  const oldNum = db.prepare('SELECT num FROM orders WHERE msg_id=?').get(msg.id)?.num;
  forgetMessage(db, msg.id);
  if (!p) return null;

  if (p.type === 'order') {
    const autoNum = p.num == null;
    const num = autoNum ? (oldNum ?? nextOrderNum(db)) : p.num;
    const prev = db.prepare('SELECT msg_id FROM orders WHERE num=?').get(num);
    db.prepare(`INSERT OR REPLACE INTO orders
      (num,msg_id,at,author,date_from,date_to,time,items,size,kind,chairs,address,phone,price,prepay,notes,canceled,raw)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      num, msg.id, msg.at, msg.author, p.dateFrom, p.dateTo, p.time, p.items, p.size, p.kind, p.chairs,
      p.address, p.phone, p.price, p.prepay, p.notes, p.canceled ? 1 : 0, msg.text);
    const warnings = [];
    if (!p.dateFrom) warnings.push('нет даты');
    if (!p.phone) warnings.push('нет телефона');
    if (!p.items) warnings.push('не понял, какой стол');
    return { type: 'order', num, autoNum, warnings, replaced: prev && prev.msg_id !== msg.id, order: p };
  }

  if (p.type === 'payment') {
    db.prepare('INSERT INTO payments(msg_id,at,author,num,amount,note) VALUES(?,?,?,?,?,?)').run(msg.id, msg.at, msg.author, p.num, p.amount, p.note || null);
    saveMoney(db, msg, p.extra.items, p.extra.snapshot);
    const order = db.prepare('SELECT * FROM orders WHERE num=?').get(p.num);
    const warnings = [];
    if (!order) warnings.push(`заказа #${p.num} нет в базе`);
    else if (order.canceled) warnings.push(`заказ #${p.num} был отменён`);
    return { type: 'payment', num: p.num, amount: p.amount, warnings };
  }

  if (p.type === 'cancel') {
    const r = db.prepare('UPDATE orders SET canceled=1 WHERE num=?').run(p.num);
    db.prepare('INSERT INTO cancels(msg_id,num) VALUES(?,?)').run(msg.id, p.num);
    return { type: 'cancel', num: p.num, warnings: r.changes ? [] : [`заказа #${p.num} нет в базе`] };
  }

  if (p.type === 'money') {
    saveMoney(db, msg, p.items, p.snapshot);
    return { type: 'money', items: p.items, snapshot: p.snapshot, warnings: [] };
  }
  return null;
}

// Крупная трата (по умолчанию от 30 000) считается вложением
function expenseCategory(it) {
  const cat = categoryOf(it.text);
  const big = Number(process.env.BIG_EXPENSE ?? 30000);
  if (it.amount >= big && !['Зарплата', 'Долги', 'Депозит'].includes(cat)) return 'Вложения';
  return cat;
}

function saveMoney(db, msg, items, snapshot) {
  const ins = db.prepare('INSERT INTO money(msg_id,at,author,sign,amount,text,category) VALUES(?,?,?,?,?,?,?)');
  for (const it of items) ins.run(msg.id, msg.at, msg.author, it.sign, it.amount, it.text, it.sign < 0 ? expenseCategory(it) : 'Доход прочий');
  if (snapshot != null) db.prepare('INSERT INTO snapshots(msg_id,at,amount) VALUES(?,?,?)').run(msg.id, msg.at, snapshot);
}
