import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { ConfigError, loadConfig } from './lib/config.js';
import { createDb, type DbHandle } from './db/client.js';
import { createPgRepos } from './repos/index.js';
import { buildApp } from './app.js';

// 本机直跑（pnpm dev / node dist/server.js）时读取仓库根目录的 .env；容器内由 env 注入、文件不存在则跳过
loadDotenv({ path: fileURLToPath(new URL('../../../.env', import.meta.url)), quiet: true });

const SHUTDOWN_TIMEOUT_MS = 10_000;

async function main(): Promise<void> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    if (err instanceof ConfigError) {
      console.error(err.message);
    } else {
      console.error('[config] 读取环境变量失败：', err instanceof Error ? err.message : err);
    }
    process.exit(1);
  }

  const db: DbHandle = createDb(config.databaseUrl, {
    max: config.databasePoolMax,
    connectionTimeoutMillis: config.databaseConnectTimeoutMs,
  });

  const app = await buildApp({
    config,
    checkDb: () => db.check(),
    repos: createPgRepos(db),
  });

  let shuttingDown = false;
  const shutdown = async (signal: NodeJS.Signals): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, '收到退出信号，开始优雅关闭');

    const forceTimer = setTimeout(() => {
      app.log.error('优雅关闭超时（10s），强制退出');
      process.exit(1);
    }, SHUTDOWN_TIMEOUT_MS);
    forceTimer.unref();

    try {
      await app.close();
      await db.close();
      app.log.info('已优雅关闭');
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, '优雅关闭过程中出错');
      process.exit(1);
    }
  };

  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  try {
    await app.listen({ port: config.port, host: config.host });
  } catch (err) {
    app.log.error({ err }, '服务启动失败');
    await db.close().catch(() => undefined);
    process.exit(1);
  }
}

void main();
