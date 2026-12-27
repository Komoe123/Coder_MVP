# 多阶段：构建 React 产物 → 放进 Caddy 镜像（/srv/web）；Caddyfile 由 compose 挂载
FROM node:22-alpine AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/web/package.json apps/web/
COPY apps/api/package.json apps/api/
RUN pnpm install --frozen-lockfile --filter @atoms/web...

COPY packages/shared packages/shared
COPY apps/web apps/web
RUN pnpm --filter @atoms/shared build && pnpm --filter @atoms/web build

FROM caddy:2-alpine AS runtime
COPY --from=build /repo/apps/web/dist /srv/web
