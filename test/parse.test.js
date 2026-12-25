// Проверка разбора сообщений: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseMessage, categoryOf } from '../src/parse.js';
import { openDb, ingest } from '../src/db.js';
import * as R from '../src/reports.js';

const AT = '2026-12-08 12:00';

test('заказ в обычном формате', () => {
  const p = parseMessage('#1628\n13 декабря \n3,5м высокий\n6 стулья белые\nДачная 87 к\n1000 сом берди \n+996700000101', AT);
  assert.equal(p.type, 'order');
  assert.equal(p.num, 1628);
  assert.equal(p.dateFrom, '2026-12-13');
  assert.equal(p.size, 3.5);
  assert.equal(p.kind, 'высокий');
  assert.equal(p.chairs, 6);
  assert.equal(p.address, 'Дачная 87 к');
  assert.equal(p.phone, '996700000101');
  assert.equal(p.prepay, 1000);
  assert.equal(p.notes, '');
});

test('заказ: даты в разных написаниях, январь следующего года', () => {
  assert.equal(parseMessage('#1\n02мая\n3 м высокий\nБайтик 4\n0700000102', '2026-04-28 10:00').dateFrom, '2026-05-02');
  assert.equal(parseMessage('#2\n5 января\n4 метр высокий\nКок жар\n+996 700 000 106', '2026-12-28 10:00').dateFrom, '2027-01-05');
  const r = parseMessage('#3\n13-14 марта\n4,5 метр белый\nФурманова 21/1\n4000 сом\n+996700000103', '2026-03-12 10:00');
  assert.equal(r.dateTo, '2026-03-14');
  assert.equal(r.price, 4000);
  const t = parseMessage('#4\n8 марта 12:00\n4м низкий\nЧуйкова 132\n+7 900 000‑00‑00', '2026-03-07 10:00');
  assert.equal(t.time, '12:00');
  assert.equal(parseMessage('#5\n15.12\n3м низкий\nТест 1\n0700000000', AT).dateFrom, '2026-12-15');
});

test('заказ без номера и с отменой', () => {
  const p = parseMessage('20 декабря\n4м низкий\nАламедин 1\n0700000104', AT);
  assert.equal(p.type, 'order');
  assert.equal(p.num, null);
  assert.equal(p.phone, '996700000104');
  assert.equal(parseMessage('#1228\n14 марта\n4,5м высокий\nСатыбалдиева 30\n+996700000105\nОтмена', AT).canceled, true);
});

test('оплаты', () => {
  for (const t of ['#1625 4000сом', '#1625 4000', '#1625\n4000 сом', '#1625 4 000 сом', '#1617 3000сос']) {
    const p = parseMessage(t, AT);
    assert.equal(p.type, 'payment', t);
    assert.equal(p.num, t.includes('1617') ? 1617 : 1625);
  }
  const z = parseMessage('#1131\n2000 сом задаток', AT);
  assert.equal(z.amount, 2000);
  assert.equal(z.note, 'задаток');
});

test('расходы, отмена, сверка кассы', () => {
  assert.deepEqual(parseMessage('-4595 дизель', AT).items, [{ sign: -1, amount: 4595, text: 'дизель' }]);
  assert.equal(parseMessage('-665сом глобус\n-50сом парковка\n-600сом вход', AT).items.length, 3);
  assert.equal(parseMessage('-22 000 кой курман айт', AT).items[0].amount, 22000);
  assert.deepEqual(parseMessage('#1629 отмена', AT), { type: 'cancel', num: 1629 });
  assert.equal(parseMessage('Счет 344510сом', AT).snapshot, 344510);
  assert.equal(parseMessage('Март 2026\nДоход 232500сом\nРасход 194393сом\n-22738сом тамак', AT), null);
  assert.equal(parseMessage('привет, как дела', AT), null);
});

test('категории', () => {
  assert.equal(categoryOf('дизель'), 'Транспорт');
  assert.equal(categoryOf('самса'), 'Еда');
  assert.equal(categoryOf('зарплата'), 'Зарплата');
  assert.equal(categoryOf('заке долг'), 'Долги');
  assert.equal(categoryOf('лалафо'), 'Реклама');
});

test('база: заказ → оплата → отчёты, правка сообщения', () => {
  const db = openDb(':memory:');
  ingest(db, { id: 1, at: AT, author: 'Чаки', text: '#100\n13 декабря\n4м низкий\nДачная 1\n0700000001' });
  let r = ingest(db, { id: 2, at: AT, author: 'Чаки', text: '15 декабря\n3м высокий\nАбая 2\n0700000002' });
  assert.equal(r.num, 101);
  r = ingest(db, { id: 2, at: AT, author: 'Чаки', text: '16 декабря\n3м высокий\nАбая 2\n0700000002' });
  assert.equal(r.num, 101, 'правка не меняет номер');
  ingest(db, { id: 3, at: '2026-12-13 20:00', author: 'Чаки', text: '#100 4000' });
  ingest(db, { id: 4, at: '2026-12-13 21:00', author: 'Чаки', text: '-500 самса\n-3000 дизель' });
  assert.match(R.dayReport(db, '2026-12-12'), /#100[\s\S]*оплачено 4 000/);
  assert.match(R.dayReport(db, '2026-12-13'), /накануне[\s\S]*#100/);
  assert.match(R.dayReport(db, '2026-12-16'), /#101/);
  const rep = R.monthReport(db, '2026-12');
  assert.match(rep, /Доход: <b>4 000/);
  assert.match(rep, /Расход: <b>3 500/);
  ingest(db, { id: 4, at: '2026-12-13 21:00', author: 'Чаки', text: '-500 самса' });
  assert.match(R.monthReport(db, '2026-12'), /Расход: <b>500/);
  ingest(db, { id: 5, at: AT, author: 'Чаки', text: '#101 отмена' });
  assert.doesNotMatch(R.dayReport(db, '2026-12-16'), /#101/);
});

test('год: работает в любом году', () => {
  for (const y of [2026, 2027, 2030]) {
    assert.equal(R.parseDayArg('13 декабря', y + '-12-25 10:00'), y + '-12-13');
    assert.equal(R.parseDayArg('1 июля', y + '-12-25 10:00'), y + '-07-01');
    assert.equal(R.parseDayArg('5 января', y + '-12-25 10:00'), y + 1 + '-01-05');
    assert.equal(R.parseDayArg('5 января', y + '-01-10 10:00'), y + '-01-05');
    assert.equal(R.parseDayArg('13 декабря 2025', y + '-12-25 10:00'), '2025-12-13');
    assert.equal(parseMessage('#9\n31-1 января\n4м низкий\nАбая 1\n0700000001', y + '-12-25 10:00').dateFrom, y + '-12-31');
    assert.equal(parseMessage('#9\n31-1 января\n4м низкий\nАбая 1\n0700000001', y + '-12-25 10:00').dateTo, y + 1 + '-01-01');
  }
  assert.equal(parseMessage('#9\n15 января 2026\n4м низкий\nАбая 1\n0700000001', '2027-01-10 10:00').dateFrom, '2027-01-15', 'описка в годе');
  const p = parseMessage('#9\n3.5 метр\n21 июня\nАбая 1\n0700000001', '2027-06-01 10:00');
  assert.equal(p.dateFrom, '2027-06-21', '3.5 метр — размер, а не 3 мая');
  assert.equal(p.size, 3.5);
});

test('поиск: только текущий год, прошлые — по слову «все»', () => {
  const db = openDb(':memory:');
  ingest(db, { id: 1, at: '2026-05-01 10:00', author: 'Ч', text: '#1\n10 мая\n4м низкий\nДачная 1\n0700001312' });
  ingest(db, { id: 2, at: '2027-05-01 10:00', author: 'Ч', text: '#2\n10 мая\n4м низкий\nДачная 2\n0700000002' });
  const now = '2027-06-01 10:00';
  const r = R.findReport(db, 'Дачная', now);
  assert.match(r, /#2/); assert.doesNotMatch(r, /#1 /); assert.match(r, /прошлые годы: ещё 1/);
  assert.match(R.findReport(db, 'Дачная все', now), /#1 /);
  assert.doesNotMatch(R.findReport(db, '13.12', now), /#1 /, 'дата не ищется как телефон');
  assert.match(R.findReport(db, '10 мая', now), /#2/);
  assert.match(R.findReport(db, '10 мая 2026', now), /#1 /);
});

test('доставка накануне мероприятия', () => {
  const db = openDb(':memory:');
  ingest(db, { id: 1, at: '2026-12-12 10:00', author: 'Ч', text: '#200\n15.12\n4м низкий\nДачная 1\n0700000001' });
  ingest(db, { id: 2, at: '2026-12-15 09:00', author: 'Ч', text: '#201\n15.12\n3м низкий\nАбая 2\n0700000002' });
  assert.deepEqual(R.deliveriesBetween(db, '2026-12-14', '2026-12-14').map((o) => o.num), [200]);
  assert.deepEqual(R.deliveriesBetween(db, '2026-12-15', '2026-12-15').map((o) => o.num), [201], 'срочный заказ везём в тот же день');
  assert.match(R.dayReport(db, '2026-12-14'), /Доставить в этот день: 1[\s\S]*#200/);
  assert.match(R.weekReport(db, '2026-12-12'), /Везти 14 декабря[\s\S]*#200/);
  assert.match(R.orderCard(db, 200), /Доставка: 14 декабря/);
});
