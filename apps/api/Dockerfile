# ---- 构建阶段 ----
FROM node:22-alpine AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
WORKDIR /repo

# 先只拷贝清单，最大化利用 Docker 层缓存
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile --filter @atoms/api...

COPY packages/shared packages/shared
COPY apps/api apps/api
RUN pnpm --filter @atoms/shared build && pnpm --filter @atoms/api build

# ---- 运行阶段 ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production

# git：T12「源码提交到 Git」依赖它；T1 只预装、不调用
RUN apk add --no-cache git

WORKDIR /repo
COPY --from=build /repo /repo
RUN chmod +x apps/api/docker-entrypoint.sh && chown -R node:node /repo

USER node
WORKDIR /repo/apps/api
EXPOSE 3000

ENTRYPOINT ["/repo/apps/api/docker-entrypoint.sh"]
