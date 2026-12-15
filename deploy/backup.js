// Ежедневная копия базы: data/backups/bot-ГГГГ-ММ-ДД.db, хранятся последние 14.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const dir = path.join(root, 'data', 'backups');
fs.mkdirSync(dir, { recursive: true });
const file = path.join(dir, `bot-${new Date().toISOString().slice(0, 10)}.db`);
fs.rmSync(file + '.tmp', { force: true });
const db = new DatabaseSync(path.join(root, 'data', 'bot.db'));
db.prepare('VACUUM INTO ?').run(file + '.tmp');
db.close();
fs.renameSync(file + '.tmp', file);
const old = fs.readdirSync(dir).filter((f) => /^bot-\d{4}-\d\d-\d\d\.db$/.test(f)).sort().slice(0, -14);
for (const f of old) fs.rmSync(path.join(dir, f));
console.log('Копия базы:', file);
