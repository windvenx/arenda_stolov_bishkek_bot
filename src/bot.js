// Telegram-бот: слушает группу, записывает заказы/оплаты/расходы, отвечает на команды.
// Запуск: npm start   (нужен файл .env с BOT_TOKEN)
import { openDb, ingest, forgetMessage, repairDates, getMeta, setMeta } from './db.js';
import * as R from './reports.js';

const TOKEN = process.env.BOT_TOKEN;
if (!TOKEN) {
  console.error('Нет BOT_TOKEN. Создайте файл .env по образцу .env.example');
  process.exit(1);
}
const ALLOWED = (process.env.ALLOWED_CHAT_ID || '').split(',').map((s) => s.trim()).filter(Boolean);
const REMINDER_TIME = process.env.REMINDER_TIME || '08:00';

const db = openDb();
const repaired = repairDates(db);
if (repaired) console.log(`Исправлены даты у заказов: ${repaired}`);
const API = `https://api.telegram.org/bot${TOKEN}/`;

// Бот пишет только в свою тему («Чат бот»). Её номер: BOT_THREAD_ID из .env, команда /here
// или автоматически — по названию темы со словом «бот».
const topicKey = (chatId) => `bot_thread:${chatId}`;
const botThread = (chatId) => Number(process.env.BOT_THREAD_ID || getMeta(db, topicKey(chatId)) || 0) || undefined;

function learnTopic(msg) {
  const name = (msg.forum_topic_created || msg.forum_topic_edited || msg.reply_to_message?.forum_topic_created)?.name;
  if (!name || !msg.message_thread_id || botThread(msg.chat.id)) return;
  if (!/(?<![а-яёa-z])(бот|bot)/i.test(name)) return;
  setMeta(db, topicKey(msg.chat.id), msg.message_thread_id);
  console.log(`Тема бота: «${name}» (${msg.message_thread_id})`);
}

// Ответ на сообщение: в своей теме — обычный ответ, из других тем — в тему бота со ссылкой на исходное
async function answer(msg, text) {
  const here = msg.is_topic_message ? msg.message_thread_id : undefined;
  const target = msg.chat.type === 'private' ? undefined : botThread(msg.chat.id);
  if (!target || target === here) return send(msg.chat.id, text, { thread: here, replyTo: msg.message_id });
  const link = `https://t.me/c/${String(msg.chat.id).replace(/^-100/, '')}/${msg.message_id}`;
  return send(msg.chat.id, `↪️ <a href="${link}">${R.esc(authorOf(msg))}</a>\n${text}`, { thread: target });
}

async function api(method, body = {}) {
  const res = await fetch(API + method, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json();
  if (!data.ok) throw new Error(`${method}: ${data.description}`);
  return data.result;
}

// Сообщения длиннее 4096 символов режем по строкам
async function send(chatId, text, { thread, replyTo } = {}) {
  const chunks = [];
  let cur = '';
  for (const line of text.split('\n')) {
    if ((cur + '\n' + line).length > 3900) { chunks.push(cur); cur = line; } else cur = cur ? cur + '\n' + line : line;
  }
  if (cur) chunks.push(cur);
  for (const [i, chunk] of chunks.entries()) {
    // незакрытый <pre> при разрезании ломает HTML — закрываем/открываем
    let c = chunk;
    if ((c.match(/<pre>/g) || []).length > (c.match(/<\/pre>/g) || []).length) c += '</pre>';
    if ((c.match(/<\/pre>/g) || []).length > (c.match(/<pre>/g) || []).length) c = '<pre>' + c;
    await api('sendMessage', {
      chat_id: chatId, text: c, parse_mode: 'HTML', message_thread_id: thread,
      link_preview_options: { is_disabled: true },
      reply_parameters: i === 0 && replyTo ? { message_id: replyTo, allow_sending_without_reply: true } : undefined,
    });
  }
}

// Реакция только показывает, что запись принята: данные к этому моменту уже в базе.
async function react(chatId, messageId, emoji = '👌') {
  for (let attempt = 1; ; attempt++) {
    try {
      await api('setMessageReaction', { chat_id: chatId, message_id: messageId, reaction: [{ type: 'emoji', emoji }] });
      return;
    } catch (e) {
      if (attempt === 3) { console.error(`Реакция на сообщение ${messageId} не поставлена (запись сохранена):`, e.cause?.code || e.message); return; }
      await new Promise((r) => setTimeout(r, 2000 * attempt));
    }
  }
}

const HELP = `🤖 <b>Бот учёта аренды столов</b>

<b>Как писать (бот понимает сам):</b>

🚚 Дата в заказе — день мероприятия. Доставка — <b>накануне</b>: заказ на 15-е бот покажет в доставках 14-го.

📦 <b>Новый заказ</b> — номер писать не нужно, бот поставит сам и ответит «Записал заказ #…»
<pre>13 декабря
4м высокий
6 стулья белые
Дачная 87к
+996700000000
1000 сом берди</pre>
Каждое — с новой строки. Первая строка — дата. Обязательно: дата, стол, адрес, телефон.
Можно добавить время («13 декабря 12:00»), цену («4000 сом»), предоплату («1000 сом берди»).
Если хотите свой номер — напишите его первой строкой: <code>#1629</code>.

💰 <b>Оплата</b>: <code>#1629 4000</code>
💸 <b>Расход</b>: <code>-4595 дизель</code> (можно несколько строк)
➕ <b>Прочий доход</b>: <code>+5000 возврат</code>
❌ <b>Отмена</b>: <code>#1629 отмена</code>
🏦 <b>Сверка кассы</b>: <code>Счёт 350000</code>
✏️ Ошибся — просто <b>отредактируйте</b> сообщение, бот пересчитает.
🗑 Удалить запись — ответьте на сообщение командой /delete

<b>Команды</b> (можно писать по-русски без «/»):
/today — сегодня · <i>сегодня</i>
/tomorrow — завтра · <i>завтра</i>
/day 13.12 — что везти и заказы на день · <i>заказы 13 декабря</i>
/week — доставки на 7 дней · <i>неделя</i>
/order 1629 — карточка заказа · <i>заказ 1629</i>
/unpaid — без оплаты · <i>должники</i>
/report ноябрь — отчёт за месяц · <i>отчет</i>
/expenses — все расходы месяца · <i>расходы</i>
/stats — аналитика · <i>аналитика</i>
/cash — сколько в кассе · <i>касса</i>
/salary — расчёт зарплаты · <i>зп</i>
/find Дачная — поиск по адресу/телефону · <i>найти …</i>
Поиск идёт за этот год. За все годы: <i>найти Дачная все</i>. День прошлого года: <i>заказы 13.12.2025</i>`;

const ALIASES = {
  'помощь': 'help', 'шаблон': 'help', 'сегодня': 'today', 'завтра': 'tomorrow', 'заказы': 'day', 'день': 'day',
  'неделя': 'week', 'заказ': 'order', 'должники': 'unpaid', 'неоплачено': 'unpaid', 'неоплаченные': 'unpaid',
  'отчет': 'report', 'отчёт': 'report', 'расходы': 'expenses', 'аналитика': 'stats', 'статистика': 'stats',
  'касса': 'cash', 'зп': 'salary', 'зарплата': 'salary', 'найти': 'find', 'поиск': 'find', 'удалить': 'delete',
};

function runCommand(cmd, arg, msg) {
  switch (cmd) {
    case 'start': case 'help': return HELP;
    case 'today': return R.dayReport(db, R.today());
    case 'tomorrow': return R.dayReport(db, R.addDays(R.today(), 1));
    case 'day': {
      const d = R.parseDayArg(arg);
      return d ? R.dayReport(db, d) : 'Не понял дату. Пример: /day 13.12 или «заказы 13 декабря»';
    }
    case 'week': return R.weekReport(db, R.parseDayArg(arg) || R.today());
    case 'order': {
      const n = parseInt(String(arg).replace('#', ''));
      return n ? R.orderCard(db, n) : 'Пример: /order 1629';
    }
    case 'unpaid': return R.unpaidReport(db, /все|all|всё/i.test(arg));
    case 'report': case 'expenses': case 'salary': {
      const ym = R.parseMonthArg(arg);
      if (!ym) return 'Не понял месяц. Пример: «отчет ноябрь», «отчет 11.2026», «отчет прошлый»';
      return cmd === 'report' ? R.monthReport(db, ym) : cmd === 'expenses' ? R.expensesReport(db, ym) : R.salaryReport(db, ym);
    }
    case 'stats': return R.statsReport(db);
    case 'cash': return R.cashReport(db);
    case 'find': return arg.trim() ? R.findReport(db, arg.trim()) : 'Пример: /find Дачная или /find 0700000101';
    case 'chatid': return `chat_id: <code>${msg.chat.id}</code>${msg.message_thread_id ? `\nthread_id (тема): <code>${msg.message_thread_id}</code>` : ''}`;
    case 'here':
      if (!msg.is_topic_message) return 'Напишите /here внутри темы, куда бот должен писать.';
      if (process.env.BOT_THREAD_ID) return 'Тема уже задана в .env (BOT_THREAD_ID).';
      setMeta(db, topicKey(msg.chat.id), msg.message_thread_id);
      return '✅ Теперь пишу только в эту тему. Данные беру из всех тем группы.';
    case 'delete': {
      const r = msg.reply_to_message;
      if (!r || r.forum_topic_created) return 'Ответьте командой /delete на сообщение, которое нужно убрать из учёта.';
      const n = forgetMessage(db, r.message_id);
      return n ? '🗑 Запись удалена из учёта.' : 'В этом сообщении не было записей.';
    }
    default: return null;
  }
}

function authorOf(msg) {
  if (msg.sender_chat) return msg.sender_chat.title;
  const f = msg.from || {};
  return [f.first_name, f.last_name].filter(Boolean).join(' ') || f.username || 'кто-то';
}

async function handle(msg, edited) {
  const chatId = msg.chat.id;
  if (ALLOWED.includes(String(chatId))) learnTopic(msg);
  const text = msg.text || msg.caption || '';
  if (!text || msg.from?.is_bot && !msg.sender_chat) return;

  // Команды
  let cmd = null, arg = '', viaAlias = false;
  const slash = text.match(/^\/([a-z_]+)(?:@\w+)?\s*([\s\S]*)$/i);
  if (slash) { cmd = slash[1].toLowerCase(); arg = slash[2]; }
  else {
    const words = text.trim().split(/\s+/);
    const a = ALIASES[words[0].toLowerCase()];
    if (a && words.length <= (a === 'find' ? 7 : 4) && !text.includes('\n')) { cmd = a; arg = words.slice(1).join(' '); viaAlias = true; }
  }
  if (cmd === 'chatid' || (cmd && (!ALLOWED.length || ALLOWED.includes(String(chatId))))) {
    if (edited) return;
    const out = runCommand(cmd, arg, msg);
    // Русское слово в обычной переписке («заказ отменили») — не отвечаем подсказкой
    if (out && viaAlias && /^(Пример|Не понял|Ответьте)/.test(out)) return;
    if (out) await answer(msg, out);
    return;
  }
  if (ALLOWED.length && !ALLOWED.includes(String(chatId))) return;
  if (!ALLOWED.length) {
    console.log(`Сообщение из чата ${chatId} (${msg.chat.title || 'личка'}) не записано: пропишите ALLOWED_CHAT_ID=${chatId} в .env`);
    return;
  }

  // Записи
  const at = R.nowLocal(new Date(msg.date * 1000));
  const before = /сч[её]т/i.test(text) ? R.computeCash(db).total : null;
  const res = ingest(db, { id: msg.message_id, at, author: authorOf(msg), text });
  if (!res) {
    if (edited) forgetMessage(db, msg.message_id);
    return;
  }
  await react(chatId, msg.message_id);

  const lines = [];
  if (res.type === 'order') {
    if (!edited) lines.push('📦 <b>Записал заказ</b>', R.orderCard(db, res.num), '');
    if (res.replaced) lines.push(`⚠️ Номер #${res.num} уже был у другого заказа — старый заменён этим. Если это ошибка, исправьте номер.`);
    if (res.warnings.length) lines.push(`⚠️ Заказ #${res.num}: ${res.warnings.join(', ')}. Отредактируйте сообщение, чтобы дополнить.`);
    if (!edited && res.order.dateFrom) {
      const same = R.eventsOn(db, res.order.dateFrom).length;
      if (same > 1) lines.push(`ℹ️ На ${R.humanDate(res.order.dateFrom)} уже ${same} заказ(а) с этим.`);
    }
  }
  if (res.type === 'payment' && res.warnings.length) lines.push(`⚠️ Оплата ${R.money(res.amount)} записана, но ${res.warnings.join(', ')}.`);
  if (res.type === 'cancel') lines.push(res.warnings.length ? `⚠️ ${res.warnings[0]}` : `❌ Заказ #${res.num} отменён.`);
  if (res.type === 'money' && res.snapshot != null && before != null && !edited) {
    const diff = res.snapshot - before;
    lines.push(`🏦 Касса сверена: ${R.money(res.snapshot)}. По расчёту бота было ${R.money(before)}` +
      (diff ? ` (разница ${diff > 0 ? '+' : '−'}${R.money(Math.abs(diff))}).` : ' — сходится ✅'));
  }
  if (lines.length) await answer(msg, lines.join('\n'));
}

// Утреннее напоминание
async function reminderTick() {
  if (!ALLOWED.length) return;
  const now = R.nowLocal();
  const day = now.slice(0, 10);
  if (now.slice(11, 16) < REMINDER_TIME || getMeta(db, 'last_reminder') === day) return;
  setMeta(db, 'last_reminder', day);
  const tomorrow = R.addDays(day, 1);
  const tCount = R.deliveriesBetween(db, tomorrow, tomorrow).length;
  const unpaid = R.unpaidReport(db).match(/: (\d+)/)?.[1] || 0;
  let text = '☀️ Доброе утро!\n\n' + R.dayReport(db, day) + `\n\nЗавтра (${R.humanDate(tomorrow)}): доставок ${tCount}`;
  if (+unpaid) text += `\n⏳ Прошедших заказов без оплаты: ${unpaid} — /unpaid`;
  try { await send(ALLOWED[0], text, { thread: botThread(ALLOWED[0]) }); } catch (e) { console.error('Напоминание:', e.message); }
}

async function main() {
  let me;
  for (;;) {
    try { me = await api('getMe'); break; } catch (e) {
      const code = e.cause?.code || e.message;
      console.error(`Нет связи с Telegram (${code}). Повтор через 30 сек…`);
      if (/CERT/.test(code)) console.error('Сеть подменяет сертификат (антивирус/фильтр сети). Подключитесь к другой сети, например раздайте интернет с телефона.');
      await new Promise((r) => setTimeout(r, 30000));
    }
  }
  console.log(`Бот @${me.username} запущен. Ctrl+C — остановить.`);
  if (!me.can_read_all_group_messages) {
    console.log('⚠️ Бот не видит обычные сообщения группы. В @BotFather: /setprivacy → выберите бота → Disable. Или сделайте бота админом группы.');
  }
  await api('setMyCommands', {
    commands: [
      ['today', 'Доставки и заказы на сегодня'], ['tomorrow', 'Доставки и заказы на завтра'], ['day', 'Заказы на дату: /day 13.12'],
      ['week', 'Доставки на 7 дней'], ['order', 'Карточка заказа: /order 1629'], ['unpaid', 'Заказы без оплаты'],
      ['report', 'Отчёт за месяц: /report ноябрь'], ['expenses', 'Все расходы за месяц'], ['stats', 'Аналитика'],
      ['cash', 'Сколько в кассе'], ['salary', 'Расчёт зарплаты'], ['find', 'Поиск по адресу/телефону'],
      ['delete', 'Удалить запись (ответом на сообщение)'], ['here', 'Бот пишет только в эту тему'], ['help', 'Шаблон и все команды'],
    ].map(([command, description]) => ({ command, description })),
  }).catch((e) => console.error(e.message));

  setInterval(() => reminderTick().catch((e) => console.error(e.message)), 60e3);
  let offset = Number(getMeta(db, 'offset') || 0);
  for (;;) {
    try {
      const updates = await api('getUpdates', { offset, timeout: 30, allowed_updates: ['message', 'edited_message'] });
      for (const u of updates) {
        offset = u.update_id + 1;
        try {
          if (u.message) await handle(u.message, false);
          else if (u.edited_message) await handle(u.edited_message, true);
        } catch (e) { console.error('Ошибка обработки:', e.message); }
        setMeta(db, 'offset', offset);
      }
    } catch (e) {
      console.error('Связь с Telegram:', e.message);
      await new Promise((r) => setTimeout(r, 5000));
    }
  }
}

main();
