#!/usr/bin/env bash
# T1 一键冒烟：验证「前端静态页 + API 探活 + 404 JSON 契约」三件事。
# 用法：bash scripts/smoke-t1.sh            （默认 http://localhost:8080）
#       BASE_URL=http://127.0.0.1:8080 bash scripts/smoke-t1.sh
set -uo pipefail

BASE_URL="${BASE_URL:-http://localhost:8080}"
TMP_DIR="$(mktemp -d 2>/dev/null || echo /tmp)"
trap 'rm -rf "$TMP_DIR"' EXIT

pass=0
fail=0

ok() {
  pass=$((pass + 1))
  printf '  [PASS] %s\n' "$1"
}

bad() {
  fail=$((fail + 1))
  printf '  [FAIL] %s\n' "$1"
}

echo "== T1 smoke ==  BASE_URL=${BASE_URL}"

# 1) /healthz：200 + ok:true + db:up
code="$(curl -sS -m 10 -o "$TMP_DIR/health.json" -w '%{http_code}' "${BASE_URL}/healthz" 2>/dev/null || echo 000)"
body="$(cat "$TMP_DIR/health.json" 2>/dev/null || true)"
if [ "$code" = "200" ] && printf '%s' "$body" | grep -q '"ok":true' && printf '%s' "$body" | grep -q '"db":"up"'; then
  ok "/healthz → 200 且 ok=true、checks.db=up"
else
  bad "/healthz → 期望 200/ok=true/db=up，实际 HTTP ${code}，响应：${body:0:200}"
fi

# 2) 首页：200 且包含 SPA 挂载点
code="$(curl -sS -m 10 -o "$TMP_DIR/home.html" -w '%{http_code}' "${BASE_URL}/" 2>/dev/null || echo 000)"
if [ "$code" = "200" ] && grep -q 'id="root"' "$TMP_DIR/home.html"; then
  ok "首页 / → 200 且包含 #root 挂载点"
else
  bad "首页 / → 期望 200 + #root，实际 HTTP ${code}"
fi

# 3) SPA history fallback：/projects 直接刷新也能返回 index.html
code="$(curl -sS -m 10 -o "$TMP_DIR/projects.html" -w '%{http_code}' "${BASE_URL}/projects" 2>/dev/null || echo 000)"
if [ "$code" = "200" ] && grep -q 'id="root"' "$TMP_DIR/projects.html"; then
  ok "SPA fallback /projects → 200 且包含 #root"
else
  bad "SPA fallback /projects → 期望 200 + #root，实际 HTTP ${code}"
fi

# 4) 未知 API 路径 → 404 且是统一 JSON 错误结构
code="$(curl -sS -m 10 -o "$TMP_DIR/notfound.json" -w '%{http_code}' "${BASE_URL}/api/does-not-exist" 2>/dev/null || echo 000)"
if [ "$code" = "404" ] && grep -q '"code":"NOT_FOUND"' "$TMP_DIR/notfound.json"; then
  ok "未知 API /api/does-not-exist → 404 { code: NOT_FOUND }"
else
  bad "未知 API → 期望 404 + NOT_FOUND，实际 HTTP ${code}，响应：$(cat "$TMP_DIR/notfound.json" 2>/dev/null | head -c 200)"
fi

# 5) 仅当本机有 docker 时，额外检查端口暴露面
if command -v docker >/dev/null 2>&1; then
  exposed="$(docker compose ps --format '{{.Service}} {{.Ports}}' 2>/dev/null || true)"
  if printf '%s' "$exposed" | grep -q '^api ' && printf '%s' "$exposed" | grep '^api ' | grep -Eq '0\.0\.0\.0|:::|:[0-9]+->'; then
    bad "端口暴露面：api 不应该映射宿主机端口（${exposed}）"
  elif printf '%s' "$exposed" | grep -q '^caddy '; then
    ok "端口暴露面：仅 caddy 对外映射端口（docker compose ps 校验）"
  else
    printf '  [SKIP] 未获取到 docker compose 状态（未用 compose 启动时正常）\n'
  fi
else
  printf '  [SKIP] 本机没有 docker 命令，跳过端口暴露面检查\n'
fi

echo "== 结果：PASS=${pass} FAIL=${fail} =="
[ "$fail" -eq 0 ]
