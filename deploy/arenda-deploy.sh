#!/usr/bin/env bash
# Принимает новую версию кода из GitHub Actions (tar через stdin) и перезапускает бота.
# Ставится в /usr/local/sbin/arenda-deploy (владелец root) установщиком; CI сам его поменять не может.
# Код из репозитория запускается только от пользователя arendabot, не от root.
# Если бот после обновления падает — возвращается прошлая версия.
set -euo pipefail
APP=/opt/arenda-bot
T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT

head -c 50000000 > "$T/code.tar"
mkdir "$T/new"
tar -xf "$T/code.tar" -C "$T/new" --no-same-owner --no-same-permissions
for f in src/bot.js src/db.js package.json; do
  [ -f "$T/new/$f" ] || { echo "В архиве нет $f — отмена"; exit 1; }
done

rm -rf "$APP/.prev"; mkdir "$APP/.prev"
cp -a "$APP/src" "$APP/deploy" "$APP/package.json" "$APP/.prev/"

swap_in() {
  rm -rf "$APP/src" "$APP/deploy" "$APP/package.json"
  cp -r "$1/src" "$1/package.json" "$APP/"
  if [ -d "$1/deploy" ]; then cp -r "$1/deploy" "$APP/"; else mkdir "$APP/deploy"; fi
  chown -R root:root "$APP/src" "$APP/deploy" "$APP/package.json"
  chmod -R u=rwX,go=rX "$APP/src" "$APP/deploy" "$APP/package.json"
}

swap_in "$T/new"
before="$(systemctl show -p NRestarts --value arenda-bot)"
systemctl restart arenda-bot
sleep 10
after="$(systemctl show -p NRestarts --value arenda-bot)"
if systemctl is-active --quiet arenda-bot && [ "$before" = "$after" ]; then
  echo "✅ Обновлено, бот работает"
  journalctl -u arenda-bot -n 5 --no-pager -o cat
else
  echo "❌ Бот не запустился на новой версии — возвращаю прошлую"
  journalctl -u arenda-bot -n 30 --no-pager -o cat
  swap_in "$APP/.prev"
  systemctl restart arenda-bot
  exit 1
fi
