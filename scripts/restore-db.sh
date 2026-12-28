#!/usr/bin/env bash
# 数据库恢复 / 恢复演练
# 默认模式（演练，安全）：把备份恢复到一个临时库 atoms_restore_check，校验表数量与行数后删除，不碰生产库。
# 生产恢复：bash scripts/restore-db.sh <backup.sql.gz> --production --yes
# 保留临时库：bash scripts/restore-db.sh <backup.sql.gz> --keep
set -euo pipefail

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$PROJECT_DIR"

FILE="${1:-}"
MODE="drill"
KEEP="0"
CONFIRM="0"
for arg in "${@:2}"; do
  case "$arg" in
    --production) MODE="production" ;;
    --keep) KEEP="1" ;;
    --yes) CONFIRM="1" ;;
    *) echo "[restore] 未知参数：$arg" >&2; exit 1 ;;
  esac
done

if [ -z "$FILE" ] || [ ! -f "$FILE" ]; then
  echo "用法：bash scripts/restore-db.sh <backup.sql.gz> [--production --yes] [--keep]" >&2
  echo "      最新备份：ls -1t /opt/atoms-backups/atoms-*.sql.gz | head -1" >&2
  exit 1
fi
if ! gzip -t "$FILE" 2>/dev/null; then
  echo "[restore] 文件不是有效的 gzip：${FILE}" >&2
  exit 1
fi

# 只按行读取需要的键，不 source 整个 .env（避免值里有空格 / 特殊字符被 shell 解释）
env_get() {
  local key="$1"
  local line
  line="$(grep -E "^${key}=" .env | tail -1 || true)"
  printf '%s' "${line#*=}" | tr -d '\r'
}

PGUSER="$(env_get POSTGRES_USER)"
PGUSER="${PGUSER:-atoms}"
PGDB="$(env_get POSTGRES_DB)"
PGDB="${PGDB:-atoms}"

psql_exec() {
  local db="$1"; shift
  docker compose exec -T postgres psql -U "$PGUSER" -d "$db" -v ON_ERROR_STOP=1 -tAc "$*"
}

count_rows() {
  local db="$1"
  local out=""
  for t in visitors projects project_versions generation_runs run_events published_sites app_sandboxes; do
    local c
    c="$(psql_exec "$db" "select count(*) from ${t}" 2>/dev/null || echo "?")"
    out="${out} ${t}=${c}"
  done
  echo "$out"
}

if [ "$MODE" = "production" ]; then
  if [ "$CONFIRM" != "1" ]; then
    echo "[restore] 生产恢复会覆盖数据库 ${PGDB}，请加 --yes 确认。" >&2
    echo "[restore] 建议先执行一次：bash scripts/backup-db.sh" >&2
    exit 1
  fi
  echo "[restore] 先对当前生产库做一次保底备份…"
  bash scripts/backup-db.sh || echo "[restore] 保底备份失败（继续恢复，请自行确认）" >&2
  echo "[restore] 恢复 ${FILE} → 生产库 ${PGDB}"
  # 停止 API 写入，避免恢复过程中有新写入
  docker compose stop api >/dev/null 2>&1 || true
  docker compose exec -T postgres psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 -c "drop schema public cascade; create schema public;" >/dev/null
  gunzip -c "$FILE" | docker compose exec -T postgres psql -U "$PGUSER" -d "$PGDB" -v ON_ERROR_STOP=1 >/dev/null
  docker compose start api >/dev/null 2>&1 || true
  echo "[restore] 完成，行数：$(count_rows "$PGDB")"
  exit 0
fi

# ---- 演练模式：恢复到临时库 ----
TMP_DB="atoms_restore_check"
echo "[restore] 演练：创建临时库 ${TMP_DB}"
docker compose exec -T postgres psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "select pg_terminate_backend(pid) from pg_stat_activity where datname='${TMP_DB}' and pid<>pg_backend_pid();" >/dev/null 2>&1 || true
docker compose exec -T postgres psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists ${TMP_DB};" >/dev/null
docker compose exec -T postgres psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "create database ${TMP_DB};" >/dev/null

gunzip -c "$FILE" | docker compose exec -T postgres psql -U "$PGUSER" -d "$TMP_DB" -v ON_ERROR_STOP=1 >/dev/null

echo "[restore] 恢复成功，行数：$(count_rows "$TMP_DB")"
MIGRATIONS="$(psql_exec "$TMP_DB" "select count(*) from drizzle.__drizzle_migrations" 2>/dev/null || echo "?")"
echo "[restore] drizzle 迁移记录：${MIGRATIONS}"

if [ "$KEEP" = "1" ]; then
  echo "[restore] 按 --keep 保留临时库 ${TMP_DB}"
else
  docker compose exec -T postgres psql -U "$PGUSER" -d postgres -v ON_ERROR_STOP=1 -c "drop database if exists ${TMP_DB};" >/dev/null
  echo "[restore] 已删除临时库（生产库未受影响）"
fi
