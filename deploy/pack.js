// Собирает arenda-bot.tar.gz для сервера: код + свежая копия базы. Токен (.env) в архив НЕ попадает.
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
process.chdir(root);
fs.rmSync('build', { recursive: true, force: true });
fs.mkdirSync('build/arenda-bot/data', { recursive: true });
for (const d of ['src', 'deploy']) fs.cpSync(d, `build/arenda-bot/${d}`, { recursive: true });
fs.copyFileSync('package.json', 'build/arenda-bot/package.json');
const db = new DatabaseSync('data/bot.db');
db.prepare('VACUUM INTO ?').run('build/arenda-bot/data/bot.db');
const orders = db.prepare('SELECT COUNT(*) c FROM orders').get().c;
db.close();
execFileSync('tar', ['-czf', 'arenda-bot.tar.gz', '-C', 'build', 'arenda-bot']);
fs.rmSync('build', { recursive: true, force: true });
console.log(`Готово: arenda-bot.tar.gz, ${Math.round(fs.statSync('arenda-bot.tar.gz').size / 1024)} КБ, заказов в базе: ${orders}`);
