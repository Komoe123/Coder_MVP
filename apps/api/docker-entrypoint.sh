#!/bin/sh
set -eu

echo "[entrypoint] applying database migrations..."
node dist/db/migrate.js

echo "[entrypoint] starting api on :${PORT:-3000}..."
exec node dist/server.js
