# atoms-app-runtime

生成物运行时镜像：`node:20-alpine` + 全局 `express` 与 `pg`，非 root（1000:1000）。
由平台按「每应用一个容器」的方式启动（见 `apps/api/src/lib/sandbox.ts`），不单独作为服务运行。

构建：

```bash
docker build -t atoms-app-runtime:latest apps/app-runtime
```
