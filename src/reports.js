// Отчёты и аналитика. Возвращают текст в HTML-разметке Telegram.
import { ymd, monthFromWord, parseDateLine } from './parse.js';

const TZ_OFFSET_H = Number(process.env.TZ_OFFSET_HOURS ?? 6); // Бишкек UTC+6

export function nowLocal(date = new Date()) {
  const d = new Date(date.getTime() + TZ_OFFSET_H * 3600e3);
  return d.toISOString().slice(0, 16).replace('T', ' ');
}
export const today = () => nowLocal().slice(0, 10);
export function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
export const money = (n) => Math.round(n || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ' ');

const MONTH_NAMES = ['', 'Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь'];
const MONTH_GEN = ['', 'января', 'февраля', 'марта', 'апреля', 'мая', 'июня', 'июля', 'августа', 'сентября', 'октября', 'ноября', 'декабря'];
// Не входят в «Расход» как в ваших отчётах: долги, депозит, крупные покупки
export const NON_OPERATING = ['Долги', 'Депозит', 'Вложения'];
const WEEKDAYS = ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'];

export function humanDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  const wd = WEEKDAYS[new Date(Date.UTC(y, m - 1, day)).getUTCDay()];
  const year = y === Number(today().slice(0, 4)) ? '' : ` ${y}`; // чужой год всегда подписываем
  return `${day} ${MONTH_GEN[m]}${year} (${wd})`;
}
const monthTitle = (ym) => `${MONTH_NAMES[+ym.slice(5, 7)]} ${ym.slice(0, 4)}`;

// Год для поиска по дню: текущий. В ноябре–декабре январь–март — это уже следующий год.
// Другой год можно назвать явно: "13 декабря 2025", "13.12.2025".
const searchYear = (mon, _d, now) => {
  const y = Number(now.slice(0, 4)), cur = Number(now.slice(5, 7));
  return cur >= 11 && mon <= 3 ? y + 1 : y;
};

// "13.12", "13 декабря", "завтра", "" -> YYYY-MM-DD
export function parseDayArg(arg, now = nowLocal()) {
  const a = (arg || '').trim().toLowerCase();
  if (!a || a === 'сегодня') return today();
  if (a === 'завтра') return addDays(today(), 1);
  if (a === 'послезавтра') return addDays(today(), 2);
  if (a === 'вчера') return addDays(today(), -1);
  return parseDateLine(a, now, searchYear)?.from ?? null;
}

// "ноябрь", "11", "11.2026", "прошлый", "" -> YYYY-MM
export function parseMonthArg(arg) {
  const a = (arg || '').trim().toLowerCase();
  const cur = today().slice(0, 7);
  if (!a || a === 'этот' || a === 'текущий') return cur;
  if (a.startsWith('прошл')) { const [y, m] = cur.split('-').map(Number); return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`; }
  let m = a.match(/^(\d{1,2})(?:[./-](\d{2,4}))?$/);
  if (m) { const mon = +m[1]; let y = m[2] ? +m[2] : +cur.slice(0, 4); if (y < 100) y += 2000; if (mon >= 1 && mon <= 12) return `${y}-${String(mon).padStart(2, '0')}`; }
  m = a.match(/^([а-яё]+)\s*(\d{4})?$/);
  if (m) {
    const mon = monthFromWord(m[1]);
    if (mon) {
      let y = m[2] ? +m[2] : +cur.slice(0, 4);
      if (!m[2] && `${y}-${String(mon).padStart(2, '0')}` > cur) y -= 1;
      return `${y}-${String(mon).padStart(2, '0')}`;
    }
  }
  return null;
}

const paidOf = (db, num) => db.prepare('SELECT COALESCE(SUM(amount),0) AS s FROM payments WHERE num=?').get(num).s;

function ordersBetween(db, from, to) {
  return db.prepare(`SELECT * FROM orders WHERE canceled=0 AND date_from IS NOT NULL
    AND date_from <= ? AND COALESCE(date_to, date_from) >= ? ORDER BY date_from, time, num`).all(to, from);
}

function orderLine(db, o, { withDate = false } = {}) {
  const paid = paidOf(db, o.num);
  const status = paid ? `✅ оплачено ${money(paid)}` : o.prepay ? `💵 предоплата ${money(o.prepay)}` : '⏳ не оплачено';
  const parts = [`<b>#${o.num}</b>${withDate && o.date_from ? ' · на ' + humanDate(o.date_from) : ''}${o.date_to ? ' – ' + humanDate(o.date_to) : ''}${o.time ? ' · ' + esc(o.time) : ''}`];
  if (o.items) parts.push('🪑 ' + esc(o.items));
  if (o.address) parts.push('📍 ' + esc(o.address));
  if (o.phone) parts.push('📞 +' + esc(o.phone));
  if (o.price) parts.push('💰 цена ' + money(o.price));
  if (o.notes) parts.push('📝 ' + esc(o.notes));
  parts.push(status);
  return parts.join('\n');
}

// Столы везут накануне: заказ на 15-е доставляем 14-го (днём, вечером или ночью).
// Исключение — заказ, записанный в день мероприятия или позже: его везут в тот же день.
export function deliveryDate(o) {
  return o.at.slice(0, 10) >= o.date_from ? o.date_from : addDays(o.date_from, -1);
}

export function deliveriesBetween(db, from, to) {
  return ordersBetween(db, from, addDays(to, 1))
    .map((o) => ({ ...o, delivery: deliveryDate(o) }))
    .filter((o) => o.delivery >= from && o.delivery <= to)
    .sort((a, b) => a.delivery.localeCompare(b.delivery) || a.num - b.num);
}

export const eventsOn = (db, date) => ordersBetween(db, date, date).filter((o) => o.date_from === date);

const shortLine = (db, o) => `#${o.num} · ${esc(o.items || '—')} · ${esc((o.address || 'без адреса').slice(0, 40))} ${paidOf(db, o.num) ? '✅' : '⏳'}`;

export function dayReport(db, date) {
  const deliver = deliveriesBetween(db, date, date);
  const inDelivery = new Set(deliver.map((o) => o.num));
  const events = eventsOn(db, date).filter((o) => !inDelivery.has(o.num));
  const returns = db.prepare('SELECT * FROM orders WHERE canceled=0 AND date_to=? ORDER BY num').all(date);
  let out = `📅 <b>${humanDate(date)}</b>\n\n🚚 <b>Доставить в этот день: ${deliver.length}</b>\n`;
  for (const o of deliver) out += '\n' + orderLine(db, o, { withDate: true }) + '\n';
  if (events.length) out += `\n🎉 <b>Заказы на ${humanDate(date)}</b> (доставка накануне, ${humanDate(addDays(date, -1))}): ${events.length}\n` + events.map((o) => shortLine(db, o)).join('\n') + '\n';
  if (returns.length) out += `\n🔁 <b>Забрать</b>: ${returns.map((o) => '#' + o.num).join(', ')}`;
  return out;
}

export function weekReport(db, from) {
  const to = addDays(from, 6);
  const list = deliveriesBetween(db, from, to);
  let out = `🗓 <b>Доставки ${humanDate(from)} — ${humanDate(to)}</b>\nВсего: ${list.length}\n`;
  let cur = '';
  for (const o of list) {
    if (o.delivery !== cur) { cur = o.delivery; out += `\n🚚 <b>Везти ${humanDate(cur)}</b>\n`; }
    out += `${shortLine(db, o)} · на ${humanDate(o.date_from)}\n`;
  }
  return out;
}

export function orderCard(db, num) {
  const o = db.prepare('SELECT * FROM orders WHERE num=?').get(num);
  if (!o) return `Заказа #${num} нет в базе.`;
  const pays = db.prepare('SELECT * FROM payments WHERE num=? ORDER BY at').all(num);
  let out = (o.canceled ? '❌ <b>ОТМЕНЁН</b>\n' : '') + orderLine(db, o, { withDate: true });
  if (o.date_from) out += `\n🚚 Доставка: ${humanDate(deliveryDate(o))}`;
  out += `\n\nСоздан: ${esc(o.at)} · ${esc(o.author)}`;
  for (const p of pays) out += `\nОплата ${money(p.amount)} — ${esc(p.at)} · ${esc(p.author)}`;
  if (o.phone) {
    const n = db.prepare('SELECT COUNT(*) c FROM orders WHERE phone=? AND canceled=0').get(o.phone).c;
    if (n > 1) out += `\n⭐ Постоянный клиент: ${n} заказов`;
  }
  return out;
}

export function unpaidReport(db, all = false) {
  const t = today();
  const since = all ? '0000-00-00' : addDays(t, -90);
  const rows = db.prepare(`SELECT o.* FROM orders o WHERE o.canceled=0 AND o.date_from IS NOT NULL
    AND o.date_from < ? AND o.date_from >= ?
    AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.num=o.num) ORDER BY o.date_from`).all(t, since);
  let out = `⏳ <b>Прошедшие заказы без оплаты</b>${all ? ' (за всё время)' : ' (за 90 дней)'}: ${rows.length}\n`;
  for (const o of rows.slice(-40)) out += `\n#${o.num} · ${humanDate(o.date_from)} · ${esc(o.items || '')}${o.prepay ? ' · предоплата ' + money(o.prepay) : ''}${o.phone ? ' · +' + o.phone : ''}`;
  if (rows.length > 40) out += `\n…и ещё ${rows.length - 40}`;
  if (rows.length) out += '\n\nЕсли оплата была — напишите «#номер сумма».\nЕсли заказ отменён — «#номер отмена».';
  return out;
}

function monthTotals(db, ym) {
  const like = ym + '%';
  const income = db.prepare('SELECT COALESCE(SUM(amount),0) s, COUNT(*) c FROM payments WHERE at LIKE ?').get(like);
  const other = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM money WHERE sign=1 AND at LIKE ?').get(like).s;
  const cats = db.prepare('SELECT category, SUM(amount) s FROM money WHERE sign=-1 AND at LIKE ? GROUP BY category ORDER BY s DESC').all(like);
  const expense = cats.reduce((a, c) => a + c.s, 0);
  const capital = cats.filter((c) => NON_OPERATING.includes(c.category)).reduce((a, c) => a + c.s, 0);
  const orders = db.prepare('SELECT COUNT(*) c FROM orders WHERE canceled=0 AND date_from LIKE ?').get(like).c;
  const canceled = db.prepare('SELECT COUNT(*) c FROM orders WHERE canceled=1 AND date_from LIKE ?').get(like).c;
  return { income: income.s + other, rentIncome: income.s, payments: income.c, other, cats, expense, capital, opExpense: expense - capital, orders, canceled };
}

export function monthReport(db, ym) {
  const m = monthTotals(db, ym);
  const profit = m.income - m.opExpense;
  let out = `📊 <b>${monthTitle(ym)}</b>\n\n`;
  out += `💰 Доход: <b>${money(m.income)}</b> сом\n`;
  out += `   аренда: ${money(m.rentIncome)} (${m.payments} оплат)${m.other ? `\n   прочий: ${money(m.other)}` : ''}\n`;
  out += `💸 Расход: <b>${money(m.opExpense)}</b> сом\n`;
  for (const c of m.cats.filter((c) => !NON_OPERATING.includes(c.category))) out += `   ${esc(c.category)}: ${money(c.s)}\n`;
  const sal = m.cats.find((c) => c.category === 'Зарплата')?.s || 0;
  if (sal) out += `📈 Прибыль до зарплаты: ${money(profit + sal)} сом\n`;
  out += `${profit >= 0 ? '📈' : '📉'} Прибыль${sal ? ' после зарплаты' : ''}: <b>${money(profit)}</b> сом\n`;
  if (m.capital) {
    out += `\n🏗 Вложения и долги: ${money(m.capital)} сом\n`;
    for (const c of m.cats.filter((c) => NON_OPERATING.includes(c.category))) out += `   ${esc(c.category)}: ${money(c.s)}\n`;
    out += `Итог по кассе за месяц: ${money(m.income - m.expense)} сом\n`;
  }
  out += '\n';
  out += `📦 Заказов с датой в этом месяце: ${m.orders}${m.canceled ? ` (+${m.canceled} отменено)` : ''}\n`;
  if (m.payments) out += `🧾 Средний чек: ${money(m.rentIncome / m.payments)} сом\n`;
  const top = db.prepare(`SELECT text, amount FROM money WHERE sign=-1 AND at LIKE ? ORDER BY amount DESC LIMIT 5`).all(ym + '%');
  if (top.length) out += `\n<b>Крупные расходы:</b>\n` + top.map((t) => `   -${money(t.amount)} ${esc(t.text)}`).join('\n');
  return out;
}

export function computeCash(db) {
  const snap = db.prepare('SELECT * FROM snapshots ORDER BY at DESC, id DESC LIMIT 1').get();
  const after = snap ? snap.at : '0000';
  const inc = db.prepare('SELECT COALESCE(SUM(amount),0) s FROM payments WHERE at > ?').get(after).s;
  const mv = db.prepare('SELECT COALESCE(SUM(sign*amount),0) s FROM money WHERE at > ?').get(after).s;
  const base = snap ? snap.amount : 0;
  return { snap, inc, mv, base, total: base + inc + mv };
}

export function cashReport(db) {
  const { snap, inc, mv, base } = computeCash(db);
  let out = `🏦 <b>Касса сейчас: ${money(base + inc + mv)} сом</b>\n\n`;
  if (snap) out += `Последний записанный «Счёт»: ${money(snap.amount)} (${esc(snap.at)})\n`;
  out += `+ оплаты после этого: ${money(inc)}\n`;
  out += `${mv >= 0 ? '+' : '−'} расходы/доходы после этого: ${money(Math.abs(mv))}\n`;
  out += `\nЧтобы сверить кассу, напишите «Счёт 350000».`;
  return out;
}

export function salaryReport(db, ym) {
  const m = monthTotals(db, ym);
  const salaryPaid = m.cats.find((c) => c.category === 'Зарплата')?.s || 0;
  const profit = m.income - (m.opExpense - salaryPaid);
  const share = Number(process.env.SALARY_SHARE ?? 0.5);
  const partners = Number(process.env.PARTNERS ?? 2);
  const fund = Math.max(0, profit * share);
  let out = `💼 <b>Зарплата за ${monthTitle(ym)}</b>\n\n`;
  out += `Доход: ${money(m.income)}\nРасход (без зарплаты и вложений): ${money(m.opExpense - salaryPaid)}\nПрибыль: <b>${money(profit)}</b>\n\n`;
  out += `${Math.round(share * 100)}% в кассу: ${money(profit - fund)}\n`;
  out += `${Math.round(share * 100)}% на зарплату: ${money(fund)}\n`;
  if (partners > 1) out += `   по ${money(fund / partners)} каждому (${partners} чел.)\n`;
  if (salaryPaid) out += `\nУже выплачено зарплаты в этом месяце: ${money(salaryPaid)}`;
  return out;
}

export function statsReport(db) {
  const t = today();
  const months = [];
  let ym = t.slice(0, 7);
  for (let i = 0; i < 6; i++) {
    months.unshift(ym);
    const [y, m] = ym.split('-').map(Number);
    ym = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
  }
  let out = '📈 <b>Аналитика</b>\n\n<b>Последние 6 месяцев</b>\n<pre>Месяц    Заказы  Доход   Прибыль\n';
  for (const ym of months) {
    const m = monthTotals(db, ym);
    out += `${MONTH_NAMES[+ym.slice(5)].slice(0, 3)} ${ym.slice(2, 4)}   ${String(m.orders).padStart(4)}  ${String(Math.round(m.income / 1000) + 'к').padStart(6)}  ${String(Math.round((m.income - m.expense) / 1000) + 'к').padStart(6)}\n`;
  }
  out += '</pre>\n';

  const since = addDays(t, -365);
  const sizes = db.prepare(`SELECT size, kind, COUNT(*) c FROM orders WHERE canceled=0 AND date_from >= ? AND size IS NOT NULL
    GROUP BY size, kind ORDER BY c DESC LIMIT 6`).all(since);
  if (sizes.length) out += '<b>Популярные столы (за год)</b>\n' + sizes.map((s) => `   ${String(s.size).replace('.', ',')}м ${s.kind || ''} — ${s.c}`).join('\n') + '\n\n';

  const wd = db.prepare(`SELECT date_from FROM orders WHERE canceled=0 AND date_from >= ?`).all(since);
  const byWd = [0, 0, 0, 0, 0, 0, 0];
  for (const r of wd) byWd[new Date(r.date_from + 'T00:00:00Z').getUTCDay()]++;
  const order = [1, 2, 3, 4, 5, 6, 0];
  const max = Math.max(...byWd, 1);
  out += '<b>По дням недели (за год)</b>\n<pre>' + order.map((i) => `${WEEKDAYS[i]} ${'█'.repeat(Math.round((byWd[i] / max) * 12)).padEnd(12)} ${byWd[i]}`).join('\n') + '</pre>\n';

  const avg = db.prepare('SELECT AVG(amount) a FROM payments WHERE at >= ?').get(since).a;
  if (avg) out += `🧾 Средний чек за год: ${money(avg)} сом\n`;
  const rep = db.prepare(`SELECT COUNT(*) c FROM (SELECT phone FROM orders WHERE canceled=0 AND phone IS NOT NULL GROUP BY phone HAVING COUNT(*) > 1)`).get().c;
  const clients = db.prepare(`SELECT COUNT(DISTINCT phone) c FROM orders WHERE phone IS NOT NULL`).get().c;
  out += `👥 Клиентов: ${clients}, из них постоянных (2+ заказа): ${rep}\n`;
  const top = db.prepare(`SELECT phone, COUNT(*) c FROM orders WHERE canceled=0 AND phone IS NOT NULL GROUP BY phone ORDER BY c DESC LIMIT 5`).all();
  if (top.length && top[0].c > 1) out += '   топ: ' + top.filter((x) => x.c > 1).map((x) => `+${x.phone} (${x.c})`).join(', ') + '\n';

  const upcoming = {};
  for (const o of deliveriesBetween(db, t, addDays(t, 60))) upcoming[o.delivery] = (upcoming[o.delivery] || 0) + 1;
  const days = Object.entries(upcoming).slice(0, 10);
  if (days.length) out += '\n<b>Ближайшие доставки</b>\n' + days.map(([d, c]) => `   ${humanDate(d)}: ${c}`).join('\n');
  return out;
}

// Ищет за текущий год и на будущее; прошлые годы — по слову «все»: "найти Дачная все"
export function findReport(db, query, now = nowLocal()) {
  const all = /(?:^|\s)(?:все|всё|all)$/i.test(query.trim());
  const q = query.trim().replace(/(?:^|\s+)(?:все|всё|all)$/i, '').trim();
  if (!q) return 'Пример: /find Дачная';
  const day = parseDateLine(q, now, searchYear);
  if (day && !day.rest) return dayReport(db, day.from);

  const digits = q.replace(/\D/g, '');
  const byPhone = digits.length >= 4 && !/[а-яёa-z]/i.test(q);
  const where = byPhone ? 'phone LIKE ?' : '(ulower(address) LIKE ? OR ulower(items) LIKE ? OR ulower(notes) LIKE ?)';
  const args = byPhone ? ['%' + digits.slice(-9) + '%'] : Array(3).fill('%' + q.toLowerCase() + '%');
  const since = now.slice(0, 4) + '-01-01';
  const D = 'COALESCE(date_from, substr(at, 1, 10))';
  const count = (cond) => db.prepare(`SELECT COUNT(*) c FROM orders WHERE ${where} AND ${D} ${cond} ?`).get(...args, since).c;
  const older = count('<'), current = count('>=');
  const rows = db.prepare(`SELECT * FROM orders WHERE ${where}${all ? '' : ` AND ${D} >= ?`} ORDER BY ${D} DESC LIMIT 30`).all(...args, ...(all ? [] : [since]));
  const hint = !all && older ? `\n\nЗа прошлые годы: ещё ${older}. Показать: «найти ${esc(q)} все»` : '';
  if (!rows.length) return `Ничего не нашёл по «${esc(q)}»${all ? '' : ` за ${now.slice(0, 4)} год`}.${hint}`;
  const total = all ? older + current : current;
  return `🔎 Найдено${all ? '' : ` за ${now.slice(0, 4)} год`}: ${total}${total > rows.length ? ` (показаны последние ${rows.length})` : ''}\n\n` + rows.map((o) => `#${o.num} · ${o.date_from ? humanDate(o.date_from) : '—'} · ${esc(o.items || '')} · ${esc(o.address || '')}${o.canceled ? ' ❌' : ''}`).join('\n') + hint;
}

export function expensesReport(db, ym) {
  const rows = db.prepare('SELECT * FROM money WHERE sign=-1 AND at LIKE ? ORDER BY category, at').all(ym + '%');
  if (!rows.length) return `За ${monthTitle(ym)} расходов нет.`;
  let out = `💸 <b>Расходы — ${monthTitle(ym)}</b>\n`;
  let cat = null, sum = 0;
  const byCat = {};
  for (const r of rows) byCat[r.category] = (byCat[r.category] || 0) + r.amount;
  for (const r of rows) {
    if (r.category !== cat) { cat = r.category; out += `\n<b>${esc(cat)}: ${money(byCat[cat])}</b>\n`; }
    out += `${r.at.slice(8, 10)}.${r.at.slice(5, 7)}  -${money(r.amount)} ${esc(r.text)}\n`;
    sum += r.amount;
  }
  return out + `\nВсего: <b>${money(sum)}</b>`;
}

export { ymd };
