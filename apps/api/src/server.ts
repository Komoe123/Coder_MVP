import { fileURLToPath } from 'node:url';
import { config as loadDotenv } from 'dotenv';
import { ConfigError, loadConfig } from './lib/config.js';
import { createDb, type DbHandle } from './db/client.js';
import { createPgRepos } from './repos/index.js';
import { RunService } from './jobs/runService.js';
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

  const runService = new RunService({ db, config });
  const app = await buildApp({
    config,
    checkDb: () => db.check(),
    repos: createPgRepos(db),
    runService,
  });

  try {
    const recovered = await runService.recover();
    if (recovered.failedRuns > 0) {
      app.log.warn({ failedRuns: recovered.failedRuns }, '启动恢复：上次未完成的运行已标记失败');
    }
  } catch (err) {
    app.log.error({ err }, '启动恢复失败（继续启动）');
  }

  // T14：沙箱自检（不阻塞启动）：Docker socket 是否可用、平台容器是否接入沙箱网络、空闲容器清理定时器
  let idleTimer: NodeJS.Timeout | null = null;
  void (async () => {
    if (!config.sandboxEnabled) {
      app.log.warn('沙箱未启用（SANDBOX_ENABLED=false）：只做静态校验，不启动应用容器');
      return;
    }
    const ping = await runService.sandbox.enginePing().catch(() => false);
    if (!ping) {
      app.log.warn(
        { dockerSocketPath: config.dockerSocketPath },
        'Docker socket 不可用：沙箱启动会失败，请检查 api 容器的 socket 挂载与权限',
      );
      return;
    }
    const joined = await runService.sandbox.joinPlatformNetwork();
    app.log.info(
      {
        sandboxNetwork: config.sandboxNetwork,
        internal: config.sandboxNetworkInternal,
        image: config.sandboxImage,
        portBase: config.sandboxPortBase,
        apiJoinedNetwork: joined.apiJoined,
        dbAliasInNetwork: joined.dbNickname,
      },
      '沙箱已就绪',
    );
    idleTimer = setInterval(() => {
      void runService.sandbox.idleCleanup().catch(() => 0);
    }, 60_000);
    idleTimer.unref();
  })();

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
      if (idleTimer) clearInterval(idleTimer);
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
    app.log.info(
      { maxRuns: config.maxConcurrentRuns, byokAllowedHosts: config.byokAllowedHosts },
      'Atoms Builder API 已启动',
    );
  } catch (err) {
    app.log.error({ err }, '服务启动失败');
    await db.close().catch(() => undefined);
    process.exit(1);
  }
}

void main();
