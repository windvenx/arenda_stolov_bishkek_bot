#!/usr/bin/env bash
# Установка и обновление бота на Ubuntu/Debian. Запуск: sudo bash deploy/install.sh
# Повторный запуск обновляет код; базу и .env на сервере не трогает.
set -euo pipefail

APP=/opt/arenda-bot
NODE_DIR=/opt/arenda-node
SRC="$(cd "$(dirname "$0")/.." && pwd)"

[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
command -v systemctl >/dev/null || { echo "Нужен Linux с systemd (Ubuntu/Debian)"; exit 1; }
[ "$SRC" != "$APP" ] || { echo "Запускайте из распакованного архива, не из $APP"; exit 1; }

if ! command -v curl >/dev/null || ! command -v xz >/dev/null; then
  apt-get update -q && apt-get install -y -q curl xz-utils ca-certificates
fi

echo "== Проверяю доступ к Telegram"
curl -sS -o /dev/null --max-time 15 https://api.telegram.org || {
  echo "Сервер не может подключиться к api.telegram.org. Бот здесь работать не будет: нужен другой сервер/страна."; exit 1; }

if [ ! -x "$NODE_DIR/bin/node" ]; then
  echo "== Ставлю Node.js (отдельно, другие программы сервера не затрагивает)"
  case "$(uname -m)" in x86_64) A=x64 ;; aarch64) A=arm64 ;; *) echo "Неизвестный процессор $(uname -m)"; exit 1 ;; esac
  T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
  URL=https://nodejs.org/dist/latest-v24.x
  curl -fsS "$URL/SHASUMS256.txt" -o "$T/sums"
  F="$(awk '{print $2}' "$T/sums" | grep -E "^node-v[0-9.]+-linux-$A\.tar\.xz$")"
  curl -fS "$URL/$F" -o "$T/$F"
  (cd "$T" && grep " $F\$" sums | sha256sum -c -)
  mkdir -p "$NODE_DIR"
  tar -xJf "$T/$F" -C "$NODE_DIR" --strip-components=1 --no-same-owner
fi

id arendabot >/dev/null 2>&1 || useradd --system --home-dir "$APP" --shell /usr/sbin/nologin arendabot

echo "== Копирую файлы"
systemctl stop arenda-bot 2>/dev/null || true
mkdir -p "$APP/data"
rm -rf "$APP/src" "$APP/deploy"
cp -r "$SRC/src" "$SRC/deploy" "$SRC/package.json" "$APP/"
if [ -f "$APP/data/bot.db" ]; then echo "База на сервере уже есть, оставляю её"; else cp "$SRC/data/bot.db" "$APP/data/bot.db"; fi
if [ ! -f "$APP/.env" ] && [ -f "$SRC/.env" ]; then tr -d '\r' < "$SRC/.env" > "$APP/.env"; fi
rm -f "$SRC/.env"
chown -R root:root "$APP/src" "$APP/deploy" "$APP/package.json"
chmod -R u=rwX,go=rX "$APP/src" "$APP/deploy" "$APP/package.json"
chown -R arendabot:arendabot "$APP/data"
chmod 750 "$APP/data"

cp "$APP"/deploy/arenda-*.service "$APP"/deploy/arenda-*.timer /etc/systemd/system/
install -m 755 -o root -g root "$APP/deploy/arenda-deploy.sh" /usr/local/sbin/arenda-deploy
systemctl daemon-reload
systemctl enable --now arenda-backup.timer

if [ ! -f "$APP/.env" ]; then
  echo "Нет файла $APP/.env с токеном. Положите .env рядом с папкой src в распакованном архиве и запустите установку ещё раз."; exit 1
fi
chown root:arendabot "$APP/.env"; chmod 640 "$APP/.env"
systemctl enable arenda-bot
systemctl restart arenda-bot
sleep 5
systemctl --no-pager --lines=10 status arenda-bot
