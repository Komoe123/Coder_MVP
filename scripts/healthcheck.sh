#!/usr/bin/env bash
# 健康探活：curl /healthz → 校验 ok=true 且 db=up；失败时写日志并可 POST 到告警 Webhook
# 用法：bash scripts/healthcheck.sh            （默认探 http://127.0.0.1/healthz，适合在服务器上由 cron 跑）
#       BASE_URL=https://your-domain bash scripts/healthcheck.sh
# 可选：HEALTH_ALERT_WEBHOOK=<url>  失败时 POST JSON（默认 {"text":"..."}，企业微信/钉钉类机器人可按需改 payload）
#       HEALTH_LOG=/var/log/atoms-health.log
set -uo pipefail

BASE_URL="${BASE_URL:-http://127.0.0.1}"
LOG="${HEALTH_LOG:-/var/log/atoms-health.log}"
TMP="$(mktemp 2>/dev/null || echo /tmp/atoms-health.$$)"
trap 'rm -f "$TMP"' EXIT

code="$(curl -sS -m 10 -o "$TMP" -w '%{http_code}' "${BASE_URL}/healthz" 2>/dev/null || echo 000)"
body="$(cat "$TMP" 2>/dev/null || true)"

ok=0
if [ "$code" = "200" ] && printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q '"db":"up"'; then
  ok=1
fi

if [ "$ok" = "1" ]; then
  exit 0
fi

STAMP="$(date '+%Y-%m-%d %H:%M:%S')"
MSG="[atoms-health] ${STAMP} 健康检查失败 HTTP=${code} body=${body:0:300}"
printf '%s\n' "$MSG" | tee -a "$LOG" 2>/dev/null || printf '%s\n' "$MSG"

if [ -n "${HEALTH_ALERT_WEBHOOK:-}" ]; then
  payload="$(printf '{"text":"%s"}' "$(printf '%s' "$MSG" | sed 's/\\/\\\\/g; s/"/\\"/g')")"
  curl -sS -m 10 -X POST -H 'Content-Type: application/json' -d "$payload" "$HEALTH_ALERT_WEBHOOK" >/dev/null 2>&1 || true
fi
exit 1
