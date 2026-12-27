#!/usr/bin/env bash
# 每日数据库备份：docker compose 内的 postgres 容器 pg_dump → gzip → 本地保留 N 天（可选 rsync 异地）
# 用法：bash scripts/backup-db.sh
# 可用环境变量：
#   BACKUP_DIR        备份目录（默认 /opt/atoms-backups）
#   RETAIN_DAYS       本地保留天数（默认 7）
#   OFFSITE_TARGET    可选，rsync 目标，如 user@backup-host:/backups/atoms/（配置后自动异地同步）
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"

if [ ! -f .env ]; then
  echo "[backup] 缺少 .env（应在 ${PROJECT_DIR}）" >&2
  exit 1
fi

# 只按行读取需要的键，不 source 整个 .env（避免值里有空格 / 特殊字符被 shell 解释）
env_get() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" .env | tail -1 || true)"
  printf '%s' "${line#*=}" | tr -d '\r'
}

BACKUP_DIR="${BACKUP_DIR:-/opt/atoms-backups}"
RETAIN_DAYS="${RETAIN_DAYS:-7}"
PGUSER="$(env_get POSTGRES_USER)"
PGUSER="${PGUSER:-atoms}"
PGDB="$(env_get POSTGRES_DB)"
PGDB="${PGDB:-atoms}"
STAMP="$(date +%Y%m%d-%H%M%S)"
TARGET="${BACKUP_DIR}/atoms-${STAMP}.sql.gz"
TMP="${TARGET}.part"
LOG="${BACKUP_DIR}/backup.log"

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR" 2>/dev/null || true

log() {
  printf '%s [backup] %s\n' "$(date '+%Y-%m-%d %H:%M:%S')" "$1" | tee -a "$LOG"
}

# 简单互斥锁，避免定时任务重叠
LOCK_DIR="${BACKUP_DIR}/.lock"
if ! mkdir "$LOCK_DIR" 2>/dev/null; then
  log "已有备份在执行（${LOCK_DIR}），跳过本次"
  exit 0
fi
trap 'rmdir "$LOCK_DIR" 2>/dev/null || true; rm -f "$TMP"' EXIT

log "开始备份 ${PGDB} → ${TARGET}"
docker compose exec -T postgres pg_dump -U "$PGUSER" -d "$PGDB" --no-owner --no-privileges | gzip -9 > "$TMP"

if [ ! -s "$TMP" ] || ! gzip -t "$TMP" 2>/dev/null; then
  log "备份校验失败：文件为空或 gzip 损坏"
  exit 1
fi

mv "$TMP" "$TARGET"
chmod 600 "$TARGET"

SIZE="$(du -h "$TARGET" | awk '{print $1}')"
TABLES="$(docker compose exec -T postgres psql -U "$PGUSER" -d "$PGDB" -tAc "select count(*) from pg_tables where schemaname='public'" | tr -d '[:space:]')"
log "备份完成：${TARGET}（${SIZE}，public 表 ${TABLES} 张）"

# 清理过期备份
find "$BACKUP_DIR" -maxdepth 1 -name 'atoms-*.sql.gz' -type f -mtime +"$RETAIN_DAYS" -print -delete 2>/dev/null | while read -r old; do
  log "清理过期备份：${old}"
done

# 可选异地同步
if [ -n "${OFFSITE_TARGET:-}" ] && command -v rsync >/dev/null 2>&1; then
  if rsync -az --timeout=300 "$TARGET" "$OFFSITE_TARGET"; then
    log "异地同步完成：${OFFSITE_TARGET}"
  else
    log "异地同步失败：${OFFSITE_TARGET}（本地备份仍有效）"
    exit 2
  fi
fi

log "备份结束，当前保留：$(ls -1 "$BACKUP_DIR"/atoms-*.sql.gz 2>/dev/null | wc -l | tr -d ' ') 份"
