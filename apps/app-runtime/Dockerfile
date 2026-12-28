# coder（扣德儿）应用运行时镜像（T14）：每个生成物起的容器都用它
# - Node 20 alpine，非 root（uid/gid 1000）
# - 只预装生成物 server.js 需要的两个依赖：express、pg（零构建、运行期无需联网安装）
FROM node:20-alpine

RUN npm install --omit=dev --no-audit --no-fund --global express@4 pg@8 \
    && npm cache clean --force

# alpine 自带 uid/gid 1000 的 node 用户，直接复用即可（容器里只读根，不依赖 home 目录）
ENV NODE_ENV=production
ENV NODE_PATH=/usr/local/lib/node_modules

USER 1000:1000
WORKDIR /app
EXPOSE 3000

CMD ["node", "server.js"]
