// Загрузка истории из HTML-экспорта Telegram Desktop.
// Запуск: node src/import.js <папка с messages*.html>
import fs from 'node:fs';
import path from 'node:path';
import { openDb, ingest, setMeta } from './db.js';

const dec = (s) => s.replace(/<br\s*\/?>/g, '\n').replace(/<[^>]+>/g, '')
  .replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;|&#39;/g, "'")
  .replace(/&laquo;/g, '«').replace(/&raquo;/g, '»').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').trim();

export function readExport(dir) {
  const files = fs.readdirSync(dir).filter((f) => /^messages\d*\.html$/.test(f))
    .sort((a, b) => (parseInt(a.slice(8)) || 1) - (parseInt(b.slice(8)) || 1));
  const out = [];
  let from = '';
  for (const f of files) {
    const html = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const part of html.split('<div class="message ').slice(1)) {
      if (part.startsWith('service')) continue;
      const id = Number((part.match(/id="message(\d+)"/) || [])[1]);
      const t = part.match(/title="(\d\d)\.(\d\d)\.(\d{4}) (\d\d:\d\d)/);
      const fm = part.match(/<div class="from_name">([\s\S]*?)<\/div>/);
      if (fm) from = dec(fm[1]).replace(/\s+via\s+@\S+$/, '');
      const tx = part.match(/<div class="text">([\s\S]*?)<\/div>/);
      if (!id || !t || !tx) continue;
      out.push({ id, at: `${t[3]}-${t[2]}-${t[1]} ${t[4]}`, author: from, text: dec(tx[1]) });
    }
  }
  return out.sort((a, b) => a.id - b.id);
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  const dir = process.argv[2];
  if (!dir) { console.error('Укажите папку: node src/import.js startup'); process.exit(1); }
  const msgs = readExport(dir);
  const db = openDb();
  const stat = {};
  db.exec('BEGIN');
  for (const m of msgs) {
    const r = ingest(db, m);
    const k = r ? r.type : 'skip';
    stat[k] = (stat[k] || 0) + 1;
  }
  db.exec('COMMIT');
  setMeta(db, 'imported_until_msg', msgs.at(-1)?.id ?? 0);
  console.log(`Сообщений: ${msgs.length}`, stat);
}
