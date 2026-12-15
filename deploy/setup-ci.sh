#!/usr/bin/env bash
# Разрешает GitHub Actions обновлять бота. Один раз на сервере, после install.sh:
#   sudo bash deploy/setup-ci.sh "ssh-ed25519 AAAA... github-deploy"
# Этот ключ может только передать новый код боту — ни консоли, ни root он не даёт.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "Запустите через sudo"; exit 1; }
KEY="${1:-}"
[[ "$KEY" =~ ^ssh-ed25519\ [A-Za-z0-9+/=]+ ]] || { echo 'Нужен публичный ключ: sudo bash deploy/setup-ci.sh "ssh-ed25519 AAAA..."'; exit 1; }
[ -x /usr/local/sbin/arenda-deploy ] || { echo "Сначала выполните deploy/install.sh"; exit 1; }

id deployer >/dev/null 2>&1 || useradd --create-home --shell /bin/bash deployer
install -d -m 700 -o deployer -g deployer /home/deployer/.ssh
echo "restrict,command=\"sudo -n /usr/local/sbin/arenda-deploy\" $KEY" > /home/deployer/.ssh/authorized_keys
chown deployer:deployer /home/deployer/.ssh/authorized_keys; chmod 600 /home/deployer/.ssh/authorized_keys
echo 'deployer ALL=(root) NOPASSWD: /usr/local/sbin/arenda-deploy' > /etc/sudoers.d/arenda-deploy
chmod 440 /etc/sudoers.d/arenda-deploy
visudo -cf /etc/sudoers.d/arenda-deploy >/dev/null

echo
echo "Готово. Секрет SERVER_KNOWN_HOSTS для GitHub — скопируйте строки ниже:"
for f in /etc/ssh/ssh_host_ed25519_key.pub /etc/ssh/ssh_host_ecdsa_key.pub; do
  [ -f "$f" ] && echo "$(hostname -I | awk '{print $1}') $(cut -d' ' -f1,2 "$f")"
done
