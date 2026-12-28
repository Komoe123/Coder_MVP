#!/usr/bin/env bash
# 在服务器上安装运维定时任务（需 root）：每日备份 + 每 5 分钟健康检查
# 用法：cd /opt/atoms-mvp && sudo bash scripts/install-ops.sh
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CRON_FILE="/etc/cron.d/atoms-ops"
BACKUP_DIR="${BACKUP_DIR:-/opt/atoms-backups}"

if [ "$(id -u)" != "0" ]; then
  echo "[ops] 请以 root 运行（sudo bash scripts/install-ops.sh）" >&2
  exit 1
fi
if [ ! -d "$PROJECT_DIR/.git" ] && [ ! -f "$PROJECT_DIR/docker-compose.yml" ]; then
  echo "[ops] 请把脚本放在项目目录（含 docker-compose.yml）内运行" >&2
  exit 1
fi

chmod +x "$PROJECT_DIR"/scripts/*.sh
sed -i 's/\r$//' "$PROJECT_DIR"/scripts/*.sh 2>/dev/null || true
mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# 确保 cron 服务存在并启动（CentOS / Debian 兼容）
if command -v crond >/dev/null 2>&1 || command -v cron >/dev/null 2>&1; then
  systemctl enable --now crond 2>/dev/null || systemctl enable --now cron 2>/dev/null || true
else
  echo "[ops] 未检测到 cron，尝试安装 cronie…"
  (dnf -y install cronie >/dev/null 2>&1 && systemctl enable --now crond) || (apt-get update -qq && apt-get install -y -qq cron && systemctl enable --now cron) || {
    echo "[ops] cron 安装失败，请手动安装后重试" >&2
    exit 1
  }
fi

cat > "$CRON_FILE" <<EOF
# coder（扣德儿） 运维定时任务（由 scripts/install-ops.sh 生成）
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# 每日 03:30 数据库备份（保留 7 天；异地同步请设置 OFFSITE_TARGET 后在此追加）
30 3 * * * root cd ${PROJECT_DIR} && bash scripts/backup-db.sh >> /var/log/atoms-backup.log 2>&1

# 每 5 分钟健康检查（失败时若设置了 HEALTH_ALERT_WEBHOOK 会推送告警）
*/5 * * * * root cd ${PROJECT_DIR} && bash scripts/healthcheck.sh >> /var/log/atoms-health.log 2>&1
EOF
chmod 644 "$CRON_FILE"

echo "[ops] 已写入 ${CRON_FILE}："
cat "$CRON_FILE"
echo
echo "[ops] 检查 cron 服务状态：$(systemctl is-active crond 2>/dev/null || systemctl is-active cron 2>/dev/null || echo unknown)"
echo "[ops] 手动验证：bash ${PROJECT_DIR}/scripts/backup-db.sh && bash ${PROJECT_DIR}/scripts/healthcheck.sh && echo OK"
