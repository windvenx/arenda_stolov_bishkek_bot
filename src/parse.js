// Разбор сообщений группы: заказы, оплаты, расходы, отмены, остаток на счету.

const MONTHS = [
  ['январ', 1], ['феврал', 2], ['март', 3], ['апрел', 4], ['ма', 5], ['июн', 6],
  ['июл', 7], ['август', 8], ['сентябр', 9], ['октябр', 10], ['ноябр', 11], ['декабр', 12],
];
const MONTH_RE = '(январ[а-яёa-z]*|феврал[а-яёa-z]*|март[а-яёa-z]*|апрел[а-яёa-z]*|ма[йяю][а-яёa-z]*|июн[а-яёa-z]*|июл[а-яёa-z]*|август[а-яёa-z]*|сентябр[а-яёa-z]*|октябр[а-яёa-z]*|ноябр[а-яёa-z]*|декабр[а-яёa-z]*)';

export function monthFromWord(w) {
  w = w.toLowerCase();
  for (const [stem, n] of MONTHS) if (w.startsWith(stem)) return n;
  return null;
}

const num = (s) => Number(String(s).replace(/[\s  ]/g, ''));
const AMOUNT = '(\\d{1,3}(?:[ \\u00a0\\u202f]\\d{3})+|\\d+)';
const CUR = '(?:\\s*(?:сом[а-яёa-z]*|сос|слм|с\\.?|c))?';

const pad = (n) => String(n).padStart(2, '0');
export const ymd = (y, m, d) => `${y}-${pad(m)}-${pad(d)}`;

// Год для даты заказа: ближайший к дате сообщения (заказ не может быть больше чем на ~2 месяца в прошлом).
function inferYear(m, d, msgAt) {
  const [y0, m0, d0] = msgAt.slice(0, 10).split('-').map(Number);
  const msg = Date.UTC(y0, m0 - 1, d0);
  let y = y0;
  if (Date.UTC(y, m - 1, d) < msg - 60 * 864e5) y += 1;
  else if (Date.UTC(y, m - 1, d) > msg + 300 * 864e5) y -= 1;
  return y;
}

// Год, написанный явно. В самом заказе он не может отличаться от даты сообщения почти на год —
// это описка (в январе часто пишут старый год), тогда год определяем сами. В поиске верим написанному.
function statedYear(y, mon, d, msgAt, pickYear) {
  if (y < 100) y += 2000;
  const days = (Date.parse(ymd(y, mon, d)) - Date.parse(msgAt.slice(0, 10))) / 864e5;
  return pickYear === inferYear && Math.abs(days) > 300 ? pickYear(mon, d, msgAt) : y;
}
const YEAR_RE = '(?:\\s*,?\\s*(20[2-9]\\d)(?!\\d|\\s*сом)(?:\\s*г(?:ода|од|\\.)?(?![а-яёa-z]))?)?';

// "5 декабря", "13-14 марта", "15-16-17 апреля", "31-1 января", "5 января 2027", "8 марта 12:00", "05.12", "05.12.2026"
// pickYear(месяц, день, дата сообщения) — какой год взять, если он не написан
export function parseDateLine(line, msgAt, pickYear = inferYear) {
  const s = line.trim().toLowerCase();
  let m = s.match(new RegExp(`^(\\d{1,2})(?:(?:\\s*[-–,]\\s*\\d{1,2})*\\s*[-–,]\\s*(\\d{1,2}))?\\s*\\.?\\s*${MONTH_RE}${YEAR_RE}(?:\\s*,?\\s*(?:в\\s*)?(\\d{1,2}[:.]\\d{2}))?`, 'i'));
  if (m) {
    const mon = monthFromWord(m[3]);
    const d1 = +m[1], d2 = m[2] ? +m[2] : null;
    if (mon && d1 >= 1 && d1 <= 31) {
      // Месяц относится к последнему дню: "31-1 января" = с 31 декабря по 1 января
      const y = m[4] ? statedYear(+m[4], mon, d2 || d1, msgAt, pickYear) : pickYear(mon, d2 || d1, msgAt);
      let fy = y, fm = mon;
      if (d2 && d2 < d1) { fm = mon === 1 ? 12 : mon - 1; if (mon === 1) fy -= 1; }
      return { from: ymd(fy, fm, d1), to: d2 && d2 !== d1 ? ymd(y, mon, d2) : null, time: m[5] ? m[5].replace('.', ':') : null, rest: s.slice(m[0].length).trim() };
    }
  }
  m = s.match(/^(\d{1,2})\.(\d{1,2})(?:\.(\d{2,4}))?(?:\s+(\d{1,2}[:.]\d{2}))?(?=\s|$)/);
  // "3.5 метр", "4.5" — это размер стола, а не 3 мая
  if (m && !/^[1-9]\.(?:5(?=\s|$)|\d+\s*(?:м|m|метр[а-я]*)(?![а-яёa-z]))/.test(s)) {
    const d = +m[1], mon = +m[2];
    if (mon >= 1 && mon <= 12 && d >= 1 && d <= 31) {
      const y = m[3] ? statedYear(+m[3], mon, d, msgAt, pickYear) : pickYear(mon, d, msgAt);
      return { from: ymd(y, mon, d), to: null, time: m[4] ? m[4].replace('.', ':') : null, rest: s.slice(m[0].length).trim() };
    }
  }
  return null;
}

const PHONE_RE = /(\+?\d[\d\s\-‑()]{7,}\d)/;
function phoneOf(line) {
  const m = line.match(PHONE_RE);
  if (!m) return null;
  const digits = m[1].replace(/\D/g, '');
  if (digits.length < 9 || digits.length > 13) return null;
  // 0700123456 / 700123456 -> 996700123456
  let phone = digits;
  if (phone.length === 10 && phone.startsWith('0')) phone = '996' + phone.slice(1);
  else if (phone.length === 9) phone = '996' + phone;
  return { phone, rest: line.replace(m[1], '').trim() };
}

const ITEM_RE = /(стол|стул|скатерт|метр|\d\s*м(?![а-яёa-z])|высок|низк|япон|шат[её]р|чехол|лавк|скамей|скамь|белы|серы|коричнев|черн|ч[её]рн|шт(?![а-яёa-z]))/i;

export function tableInfo(items) {
  const t = items.toLowerCase();
  let size = null;
  const s = t.match(/(\d+(?:[.,]\d+)?)\s*(?:м(?![а-яёa-z])|метр|m(?![а-яёa-z]))/) || t.match(/(?:высок[а-яёa-z]*|низк[а-яёa-z]*)\s*(\d+(?:[.,]\d+)?)/) || t.match(/^(\d+(?:[.,]\d+)?)\s*(?:высок|низк)/);
  if (s) { size = Number(s[1].replace(',', '.')); if (size > 10) size = null; }
  let kind = null;
  if (/высок/.test(t)) kind = 'высокий';
  else if (/низк|япон/.test(t)) kind = 'низкий';
  let chairs = 0;
  for (const c of t.matchAll(/(\d+)\s*(?:шт\.?)?\s*(?:[а-яё]+\s+){0,2}стул/g)) chairs += +c[1];
  return { size, kind, chairs };
}

function cleanText(text) {
  return String(text || '').replace(/\r/g, '').split('\n').map((l) => l.trim()).filter(Boolean);
}

// Расход/доход построчно: "-4595 дизель", "+5000 возврат"
function moneyLines(lines) {
  const out = [];
  for (const l of lines) {
    const m = l.match(new RegExp(`^([-+−–])\\s*${AMOUNT}${CUR}\\.?\\s*(.*)$`, 'i'));
    if (m) {
      const amount = num(m[2]);
      if (amount > 0) out.push({ sign: m[1] === '+' ? 1 : -1, amount, text: m[3].trim() });
    }
  }
  return out;
}

function snapshotOf(lines) {
  let snap = null;
  for (const l of lines) {
    const m = l.match(new RegExp(`^сч[её]т\\s*:?\\s*${AMOUNT}`, 'i'));
    if (m) snap = num(m[1]);
  }
  return snap;
}

const REPORT_RE = /(доход|расход|остаток|общий долг|=|%|предыдущ)/i;

/**
 * Разбирает текст сообщения.
 * @param {string} text
 * @param {string} at  дата сообщения "YYYY-MM-DD HH:MM" (время Бишкека)
 * @returns {{type:string, ...}|null}
 */
export function parseMessage(text, at) {
  const lines = cleanText(text);
  if (!lines.length) return null;
  const first = lines[0];

  // Отмена: "#1629 отмена" / "отмена #1629"
  const cancel = first.match(/^(?:отмена\s*#\s*(\d+)|#\s*(\d+)\s*[-–:]?\s*отмен[а-яёa-z]*)$/i);
  if (cancel && lines.length === 1) return { type: 'cancel', num: +(cancel[1] || cancel[2]) };

  // Сообщение начинается с номера заказа
  const head = first.match(/^#\s*(\d+)\s*(.*)$/);
  if (head) {
    const n = +head[1];
    const restFirst = head[2].trim();
    // Оплата: "#1629 4000сом" или "#1629\n4000 сом"
    // Допускается пояснение после суммы: "#1629 2000 сом задаток"
    const payRe = new RegExp(`^${AMOUNT}${CUR}\\.?(?:\\s+([а-яёa-z][^\\d]*))?\\s*$`, 'i');
    const asPay = (s) => {
      const m = s.match(payRe);
      if (!m || parseDateLine(s, at) || num(m[1]) < 100) return null;
      return { amount: num(m[1]), note: (m[2] || '').trim() };
    };
    if (restFirst && asPay(restFirst)) {
      return { type: 'payment', num: n, ...asPay(restFirst), extra: tailMoney(lines.slice(1)) };
    }
    if (!restFirst && lines.length >= 2 && asPay(lines[1]) && !looksLikeOrder(lines.slice(1), at)) {
      return { type: 'payment', num: n, ...asPay(lines[1]), extra: tailMoney(lines.slice(2)) };
    }
    if (/^отмен/i.test(restFirst)) return { type: 'cancel', num: n };
    const body = restFirst ? [restFirst, ...lines.slice(1)] : lines.slice(1);
    if (body.length >= 2 || looksLikeOrder(body, at)) return parseOrder(n, body, at);
    return null;
  }

  // Заказ без номера: начинается с даты и есть телефон
  if (parseDateLine(first, at) && lines.length >= 3 && lines.some((l) => phoneOf(l))) {
    return parseOrder(null, lines, at);
  }

  if (REPORT_RE.test(lines.join('\n'))) return null;
  const money = moneyLines(lines);
  const snapshot = snapshotOf(lines);
  if (money.length || snapshot != null) return { type: 'money', items: money, snapshot };
  return null;
}

function tailMoney(lines) {
  if (!lines.length || REPORT_RE.test(lines.join('\n'))) return { items: [], snapshot: null };
  return { items: moneyLines(lines), snapshot: snapshotOf(lines) };
}

function looksLikeOrder(lines, at) {
  return lines.some((l) => parseDateLine(l, at)) || lines.some((l) => phoneOf(l));
}

function parseOrder(n, body, at) {
  const o = { type: 'order', num: n, dateFrom: null, dateTo: null, time: null, items: [], address: [], phone: null, price: null, prepay: null, canceled: false, notes: [] };
  for (const raw of body) {
    let l = raw;
    if (/^отмен/i.test(l)) { o.canceled = true; continue; }
    if (!o.dateFrom) {
      const d = parseDateLine(l, at);
      if (d) { o.dateFrom = d.from; o.dateTo = d.to; o.time = d.time; if (d.rest) o.notes.push(d.rest); continue; }
    }
    let m = l.match(new RegExp(`(?:предоплат[а-яёa-z]*|задат[а-яёa-z]*|аванс)\\s*:?\\s*${AMOUNT}`, 'i')) || l.match(new RegExp(`${AMOUNT}${CUR}\\s*(?:берди|алды|предоплат[а-яёa-z]*|задат[а-яёa-z]*|аванс|перев[её]л[а-яёa-z]*|скинул[а-яёa-z]*)`, 'i'));
    if (m) { o.prepay = num(m[1]); continue; }
    m = l.match(new RegExp(`^(?:цена|сумма|итого)?\\s*:?\\s*${AMOUNT}\\s*(?:сом[а-яёa-z]*|с)\\s*$`, 'i'));
    if (m) { o.price = num(m[1]); continue; }
    if (!o.phone) {
      const p = phoneOf(l);
      if (p) { o.phone = p.phone; if (p.rest) o.notes.push(p.rest); continue; }
    }
    if (/https?:\/\//.test(l)) { o.address.push(l); continue; }
    if (ITEM_RE.test(l) && !/((?<![а-яёa-z])ул(?![а-яёa-z])|улица|мкр|микр|(?<![а-яёa-z])жк(?![а-яёa-z])|(?<![а-яёa-z])кв(?![а-яёa-z])|(?<![а-яёa-z])дом(?![а-яёa-z])|проспект|пр\.)/i.test(l)) { o.items.push(l); continue; }
    o.address.push(l);
  }
  const itemsText = o.items.join(', ');
  return { ...o, ...tableInfo(itemsText), items: itemsText, address: o.address.join(', '), notes: o.notes.join(', ') };
}

// Категории расходов по ключевым словам
const CATEGORIES = [
  ['Зарплата', /(зарплат|зарик|(?<![а-яёa-z])зп(?![а-яёa-z])|оклад)/i],
  ['Долги', /(долг|кредит|рассрочк|заке)/i],
  ['Депозит', /(депозит)/i],
  ['Вложения', /(китай|задат|телефон|компрессор|колонк|лобзик|дрель|шуруповерт|генератор|ноутбук|покупка)/i],
  ['Связь', /(единиц|баланс тел|интернет|мегаком|билайн|сим\s?карт)/i],
  ['Личное', /(чач|шым|адидас|очки|безрукавк|рубашк|ремень|футболк|спортивк|портивк|кепк|баня|бани|кроссовк|куртк|одежд|выпускн|на себя|подарок|(?<![а-яё])той(?![а-яё]))/i],
  ['Еда', /(суши|арбуз|балык|хижина|бегемот|империя|дыня|фрукт|тамак|самс|шаурм|курдак|сэндвич|сендвич|мант|хот\s?дог|хотдог|кола|спрайт|(?<![а-яёa-z])суу(?![а-яёa-z])|сушняк|мороженое|питани|обед|ужин|завтрак|кофе|чай|лагман|плов|бургер|пицц|еда|кафе|жакс|фанта|пепси|вода|чипс|шоро|максым|глобус|народный|фрунзе|мер мер|чучпар|пельмен|донер|лаваш|шашлык|гамбургер|кфс|kfc)/i],
  ['Транспорт', /(балон|баллон|мотор|ходовк|поршен|акум|аккум|вулканк|поддон|рем\s?комплект|муфт|страховк|кондиционер|техосмотр|штраф|дизель|бенз|солярк|такси|парков|спринтер|газел|шиномонт|мойк|масл|запчаст|топлив|яндекс)/i],
  ['Закупка/ремонт', /(стол|стул|скатерт|ложк|чехол|ремонт|краск|болт|инструмент|материал|покраск|сварк|клей|ткан)/i],
  ['Реклама', /(лалафо|lalafo|реклам|таргет|инст|insta|2gis|2гис|smm|смм)/i],
];
export function categoryOf(text) {
  for (const [name, re] of CATEGORIES) if (re.test(text)) return name;
  return 'Прочее';
}
