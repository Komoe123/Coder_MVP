import { and, asc, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import type {
  BuildEvent,
  BuildPlan,
  BuildSpec,
  ErrorCode,
  GenerationRunDto,
  KeySource,
  ProjectVersionDto,
  RunKind,
  RunStatus,
} from '@atoms/shared';
import type { DbHandle } from '../db/client.js';
import * as schema from '../db/schema.js';
import type { AppConfig } from '../lib/config.js';
import { HttpError, notFound } from '../lib/errors.js';
import { EngineError, addUsage, zeroUsage, type LLMUsage } from '../engine/types.js';
import { resolvePlatformModel, type ResolvedModel } from '../lib/modelResolver.js';
import * as pipeline from '../engine/pipeline.js';

type RunRow = typeof schema.generationRuns.$inferSelect;
type ProjectRow = typeof schema.projects.$inferSelect;
type VersionRow = typeof schema.projectVersions.$inferSelect;

export interface StoredEvent {
  seq: number;
  event: BuildEvent;
}

interface Sink {
  emit(e: BuildEvent): void;
  flush(): Promise<void>;
  dispose(): void;
}

const ACTIVE_STATUSES: RunStatus[] = ['queued', 'running', 'awaiting_confirm'];
const TERMINAL_STATUSES: RunStatus[] = ['succeeded', 'failed', 'cancelled'];

function toRunDto(row: RunRow): GenerationRunDto {
  return {
    id: row.id,
    projectId: row.projectId,
    kind: row.kind as RunKind,
    status: row.status as RunStatus,
    keySource: row.keySource as KeySource,
    provider: row.provider,
    model: row.model,
    errorCode: row.errorCode,
    spec: (row.spec as unknown as BuildSpec | null) ?? null,
    plan: (row.plan as unknown as BuildPlan | null) ?? null,
    instruction: row.instruction,
    createdAt: row.createdAt.toISOString(),
    startedAt: row.startedAt ? row.startedAt.toISOString() : null,
    finishedAt: row.finishedAt ? row.finishedAt.toISOString() : null,
  };
}

export function toVersionDto(row: VersionRow): ProjectVersionDto {
  return {
    id: row.id,
    projectId: row.projectId,
    versionNo: row.versionNo,
    files: row.files,
    spec: (row.spec as unknown as BuildSpec | null) ?? null,
    plan: (row.plan as unknown as BuildPlan | null) ?? null,
    changeSummary: row.changeSummary,
    createdBy: row.createdBy,
    tokenUsage: row.tokenUsage ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

export function startOfUtcDay(now = new Date()): Date {
  const d = new Date(now);
  d.setUTCHours(0, 0, 0, 0);
  return d;
}

/**
 * 生成运行服务：DB 持久化 + 进程内调度队列（并发槽）+ 事件日志 + SSE 订阅广播。
 * 单实例够用；以后多副本时把调度器换成外部队列即可（事件日志 / 状态机不变）。
 */
export class RunService {
  readonly db: DbHandle;
  private readonly config: AppConfig;

  private active = 0;
  private queue: string[] = [];
  private readonly controllers = new Map<string, AbortController>();
  private readonly models = new Map<string, ResolvedModel>();
  private readonly listeners = new Map<string, Set<(e: StoredEvent) => void>>();
  private readonly seqs = new Map<string, number>();

  constructor(opts: { db: DbHandle; config: AppConfig }) {
    this.db = opts.db;
    this.config = opts.config;
  }

  // ---------------- 启动恢复 ----------------

  /** 进程启动时把上次未完成的 run 标记失败（不做跨进程续跑），并修正卡在 building 的项目 */
  async recover(): Promise<{ failedRuns: number }> {
    const now = new Date();
    const stale = await this.db.orm
      .update(schema.generationRuns)
      .set({ status: 'failed', errorCode: 'INTERNAL', finishedAt: now })
      .where(inArray(schema.generationRuns.status, ['queued', 'running', 'awaiting_confirm']))
      .returning({ id: schema.generationRuns.id });
    await this.db.orm
      .update(schema.projects)
      .set({ status: sql`case when ${schema.projects.currentVersion} > 0 then 'ready' else 'failed' end`, updatedAt: now })
      .where(eq(schema.projects.status, 'building'));
    return { failedRuns: stale.length };
  }

  // ---------------- 配额辅助查询 ----------------

  async hasActiveRun(visitorId: string): Promise<boolean> {
    const rows = await this.db.orm
      .select({ id: schema.generationRuns.id })
      .from(schema.generationRuns)
      .where(and(eq(schema.generationRuns.visitorId, visitorId), inArray(schema.generationRuns.status, ACTIVE_STATUSES)))
      .limit(1);
    return rows.length > 0;
  }

  async countVisitorRunsToday(visitorId: string, kind: RunKind): Promise<number> {
    const rows = await this.db.orm
      .select({ c: sql<number>`count(*)::int` })
      .from(schema.generationRuns)
      .where(
        and(
          eq(schema.generationRuns.visitorId, visitorId),
          eq(schema.generationRuns.kind, kind),
          gte(schema.generationRuns.createdAt, startOfUtcDay()),
        ),
      );
    return rows[0]?.c ?? 0;
  }

  async countPlatformRunsToday(): Promise<number> {
    const rows = await this.db.orm
      .select({ c: sql<number>`count(*)::int` })
      .from(schema.generationRuns)
      .where(
        and(
          eq(schema.generationRuns.keySource, 'platform'),
          gte(schema.generationRuns.createdAt, startOfUtcDay()),
        ),
      );
    return rows[0]?.c ?? 0;
  }

  // ---------------- 创建 / 确认 / 取消 ----------------

  async createSpecRun(visitorId: string, projectId: string, model: ResolvedModel): Promise<string> {
    const project = await this.loadProjectForVisitor(projectId, visitorId);
    if (!project) throw notFound('项目不存在');
    if (await this.hasActiveRun(visitorId)) {
      throw new HttpError(409, 'RUN_IN_PROGRESS', '当前有正在进行的任务，请等待完成或先取消');
    }
    const rows = await this.db.orm
      .insert(schema.generationRuns)
      .values({
        projectId,
        visitorId,
        kind: 'initial',
        status: 'queued',
        keySource: model.keySource,
        provider: model.providerId,
        model: model.model,
      })
      .returning();
    const run = rows[0];
    if (!run) throw new Error('创建运行失败');
    this.models.set(run.id, model);
    await this.writeEvent(run.id, { type: 'run_status', status: 'queued' });
    this.enqueue(run.id);
    return run.id;
  }

  async createIterateRun(visitorId: string, projectId: string, instruction: string, model: ResolvedModel): Promise<string> {
    const project = await this.loadProjectForVisitor(projectId, visitorId);
    if (!project) throw notFound('项目不存在');
    if (project.currentVersion < 1) throw new HttpError(400, 'VALIDATION_FAILED', '还没有可迭代的版本，请先生成第一版');
    if (await this.hasActiveRun(visitorId)) {
      throw new HttpError(409, 'RUN_IN_PROGRESS', '当前有正在进行的任务，请等待完成或先取消');
    }
    const rows = await this.db.orm
      .insert(schema.generationRuns)
      .values({
        projectId,
        visitorId,
        kind: 'iterate',
        status: 'queued',
        keySource: model.keySource,
        provider: model.providerId,
        model: model.model,
        instruction,
      })
      .returning();
    const run = rows[0];
    if (!run) throw new Error('创建运行失败');
    this.models.set(run.id, model);
    await this.writeEvent(run.id, { type: 'run_status', status: 'queued' });
    this.enqueue(run.id);
    return run.id;
  }

  async confirmRun(visitorId: string, runId: string): Promise<void> {
    const run = await this.getRunRowForVisitor(runId, visitorId);
    if (!run) throw notFound('运行不存在');
    if (run.kind !== 'initial' || run.status !== 'awaiting_confirm') {
      throw new HttpError(409, 'RUN_IN_PROGRESS', '当前状态不可确认');
    }
    let model = this.models.get(runId);
    if (!model && run.keySource === 'platform') {
      model = resolvePlatformModel(this.config);
      this.models.set(runId, model);
    }
    if (!model) {
      throw new HttpError(409, 'PROVIDER_AUTH_FAILED', '自带 Key 会话已过期，请重新生成方案');
    }
    await this.db.orm
      .update(schema.generationRuns)
      .set({ status: 'queued' })
      .where(eq(schema.generationRuns.id, runId));
    await this.writeEvent(runId, { type: 'run_status', status: 'queued' });
    this.enqueue(runId);
  }

  async cancelRun(visitorId: string, runId: string): Promise<void> {
    const run = await this.getRunRowForVisitor(runId, visitorId);
    if (!run) throw notFound('运行不存在');
    if (TERMINAL_STATUSES.includes(run.status as RunStatus)) return;

    this.queue = this.queue.filter((id) => id !== runId);
    this.controllers.get(runId)?.abort();
    this.models.delete(runId);

    const updated = await this.db.orm
      .update(schema.generationRuns)
      .set({ status: 'cancelled', finishedAt: new Date() })
      .where(and(eq(schema.generationRuns.id, runId), inArray(schema.generationRuns.status, ACTIVE_STATUSES)))
      .returning({ id: schema.generationRuns.id });
    if (updated.length > 0) {
      await this.restoreProjectStatus(run.projectId);
      await this.writeEvent(runId, { type: 'run_status', status: 'cancelled' });
    }
  }

  // ---------------- 查询 ----------------

  async getRunForVisitor(visitorId: string, runId: string): Promise<GenerationRunDto | null> {
    const run = await this.getRunRowForVisitor(runId, visitorId);
    return run ? toRunDto(run) : null;
  }

  async getLatestRun(projectId: string, visitorId: string): Promise<GenerationRunDto | null> {
    const project = await this.loadProjectForVisitor(projectId, visitorId);
    if (!project) throw notFound('项目不存在');
    const rows = await this.db.orm
      .select()
      .from(schema.generationRuns)
      .where(eq(schema.generationRuns.projectId, projectId))
      .orderBy(desc(schema.generationRuns.createdAt))
      .limit(1);
    const row = rows[0];
    return row ? toRunDto(row) : null;
  }

  async listEvents(runId: string, afterSeq: number): Promise<StoredEvent[]> {
    const rows = await this.db.orm
      .select({ seq: schema.runEvents.seq, payload: schema.runEvents.payload })
      .from(schema.runEvents)
      .where(and(eq(schema.runEvents.runId, runId), sql`${schema.runEvents.seq} > ${afterSeq}`))
      .orderBy(asc(schema.runEvents.seq))
      .limit(5000);
    return rows.map((r) => ({ seq: r.seq, event: r.payload as unknown as BuildEvent }));
  }

  subscribe(runId: string, cb: (e: StoredEvent) => void): () => void {
    let set = this.listeners.get(runId);
    if (!set) {
      set = new Set();
      this.listeners.set(runId, set);
    }
    set.add(cb);
    return () => {
      const cur = this.listeners.get(runId);
      if (!cur) return;
      cur.delete(cb);
      if (cur.size === 0) this.listeners.delete(runId);
    };
  }

  isTerminal(status: string): boolean {
    return TERMINAL_STATUSES.includes(status as RunStatus);
  }

  // ---------------- 调度 ----------------

  private enqueue(runId: string): void {
    this.queue.push(runId);
    this.drain();
  }

  private drain(): void {
    while (this.active < Math.max(1, this.config.maxConcurrentRuns) && this.queue.length > 0) {
      const runId = this.queue.shift();
      if (!runId) break;
      this.active += 1;
      void this.execute(runId)
        .catch((err: unknown) => {
          console.error('[run] unexpected execute error:', err instanceof Error ? err.message : err);
        })
        .finally(() => {
          this.active -= 1;
          this.drain();
        });
    }
  }

  private createSink(runId: string): Sink {
    const pending = new Map<string, { stage: 'spec' | 'plan' | 'code' | 'iterate'; file?: string; text: string }>();
    let timer: NodeJS.Timeout | null = null;
    let chain: Promise<void> = Promise.resolve();

    const pushWrite = (event: BuildEvent): void => {
      chain = chain
        .then(() => this.writeEvent(runId, event))
        .catch((err: unknown) => {
          console.error('[run] write event failed:', err instanceof Error ? err.message : err);
        });
    };
    const flushPending = (): void => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (pending.size === 0) return;
      const items = [...pending.values()];
      pending.clear();
      for (const item of items) {
        pushWrite({
          type: 'delta',
          stage: item.stage,
          ...(item.file ? { file: item.file } : {}),
          text: item.text,
        });
      }
    };
    const schedule = (): void => {
      if (timer) return;
      timer = setTimeout(() => {
        timer = null;
        flushPending();
      }, 80);
    };

    return {
      emit: (event) => {
        if (event.type === 'delta') {
          const key = `${event.stage}:${event.file ?? ''}`;
          const cur = pending.get(key) ?? { stage: event.stage, file: event.file, text: '' };
          cur.text += event.text;
          pending.set(key, cur);
          schedule();
          return;
        }
        flushPending();
        pushWrite(event);
      },
      flush: async () => {
        flushPending();
        await chain;
      },
      dispose: () => {
        if (timer) clearTimeout(timer);
      },
    };
  }

  private async execute(runId: string): Promise<void> {
    const startedAt = new Date();
    let sink: Sink | null = null;
    let keepModel = false;
    const controller = new AbortController();

    try {
      const row = await this.loadRunRow(runId);
      if (!row) return;
      if (TERMINAL_STATUSES.includes(row.status as RunStatus)) return;

      const project = await this.loadProjectRow(row.projectId);
      if (!project) {
        await this.markFailed(runId, row.projectId, 'NOT_FOUND', '项目不存在');
        return;
      }
      const model =
        this.models.get(runId) ?? (row.keySource === 'platform' ? resolvePlatformModel(this.config) : null);
      if (!model) {
        await this.markFailed(runId, row.projectId, 'PROVIDER_AUTH_FAILED', '自带 Key 会话已过期，请重新发起');
        return;
      }
      this.models.set(runId, model);
      this.controllers.set(runId, controller);

      await this.db.orm
        .update(schema.generationRuns)
        .set({ status: 'running', startedAt })
        .where(eq(schema.generationRuns.id, runId));
      await this.db.orm
        .update(schema.projects)
        .set({ status: 'building', updatedAt: new Date() })
        .where(eq(schema.projects.id, project.id));
      await this.writeEvent(runId, { type: 'run_status', status: 'running' });

      sink = this.createSink(runId);
      const emit: pipeline.EmitFn = (e) => sink?.emit(e);
      const usage: LLMUsage = zeroUsage();

      // ---------- 阶段一：initial 首次进入 → 只出方案，停在 awaiting_confirm ----------
      if (row.kind === 'initial' && !row.spec) {
        const r = await pipeline.generateSpec(model.provider, project.idea, emit, controller.signal);
        addUsage(usage, r.usage);
        await sink.flush();
        await this.db.orm
          .update(schema.generationRuns)
          .set({
            spec: r.spec as unknown as Record<string, unknown>,
            status: 'awaiting_confirm',
            promptTokens: usage.prompt,
            completionTokens: usage.completion,
          })
          .where(eq(schema.generationRuns.id, runId));
        await this.ensureProjectStatus(project.id, project.currentVersion);
        await this.writeEvent(runId, { type: 'run_status', status: 'awaiting_confirm' });
        keepModel = true;
        return;
      }

      // ---------- 阶段二：确认后的 initial（plan → code → validate）或 iterate ----------
      let spec: BuildSpec;
      let plan: BuildPlan;
      let files: Record<string, string>;
      let changeSummary: string;

      if (row.kind === 'initial') {
        spec = row.spec as unknown as BuildSpec;
        const planRes = await pipeline.generatePlan(model.provider, project.idea, spec, emit, controller.signal);
        addUsage(usage, planRes.usage);
        plan = planRes.plan;
        await sink.flush();
        await this.db.orm
          .update(schema.generationRuns)
          .set({ plan: plan as unknown as Record<string, unknown> })
          .where(eq(schema.generationRuns.id, runId));

        const fileRes = await pipeline.generateFiles(
          model.provider,
          { idea: project.idea, spec, plan },
          emit,
          controller.signal,
        );
        addUsage(usage, fileRes.usage);
        files = fileRes.files;
        changeSummary = `初始版本：${spec.appName} · ${spec.views.length} 个视图`;
      } else {
        const latest = await this.loadCurrentVersionRow(project);
        if (!latest) throw new EngineError('VALIDATION_FAILED', '没有可迭代的版本，请先生成第一版');
        spec = latest.spec as unknown as BuildSpec;
        plan = latest.plan as unknown as BuildPlan;
        if (!spec || !Array.isArray(spec.views) || !plan || !Array.isArray(plan.files)) {
          throw new EngineError('VALIDATION_FAILED', '当前版本缺少方案信息，无法迭代');
        }
        const it = await pipeline.iterateFiles(
          model.provider,
          { idea: project.idea, spec, plan, files: latest.files, instruction: row.instruction ?? '' },
          emit,
          controller.signal,
        );
        addUsage(usage, it.usage);
        files = it.files;
        changeSummary = it.changeSummary;
      }

      const rep = await pipeline.validateAndRepair(
        model.provider,
        { idea: project.idea, spec, plan, files },
        emit,
        controller.signal,
      );
      addUsage(usage, rep.usage);
      files = rep.files;

      await sink.flush();
      if (controller.signal.aborted) {
        const err = new Error('aborted');
        err.name = 'AbortError';
        throw err;
      }

      const finishedAt = new Date();
      const durationMs = finishedAt.getTime() - startedAt.getTime();
      const newVersionNo = project.currentVersion + 1;

      await this.db.orm.transaction(async (tx) => {
        await tx.insert(schema.projectVersions).values({
          projectId: project.id,
          versionNo: newVersionNo,
          files,
          spec: spec as unknown as Record<string, unknown>,
          plan: plan as unknown as Record<string, unknown>,
          changeSummary,
          createdBy: row.kind === 'initial' ? 'initial' : 'iterate',
          tokenUsage: { prompt: usage.prompt, completion: usage.completion },
        });
        await tx
          .update(schema.projects)
          .set({ currentVersion: newVersionNo, status: 'ready', updatedAt: finishedAt })
          .where(eq(schema.projects.id, project.id));
        await tx
          .update(schema.generationRuns)
          .set({
            status: 'succeeded',
            plan: plan as unknown as Record<string, unknown>,
            promptTokens: usage.prompt,
            completionTokens: usage.completion,
            durationMs,
            finishedAt,
          })
          .where(eq(schema.generationRuns.id, runId));
      });

      await this.writeEvent(runId, { type: 'run_status', status: 'succeeded' });
    } catch (err) {
      const cancelled = err instanceof Error && err.name === 'AbortError';
      if (sink) await sink.flush();
      if (cancelled) {
        await this.finalizeRun(runId, 'cancelled', null, null);
        if (sink) await this.writeEvent(runId, { type: 'run_status', status: 'cancelled' });
      } else if (err instanceof EngineError) {
        await this.finalizeRun(runId, 'failed', err.code, err.message);
        if (sink) {
          await this.writeEvent(runId, { type: 'failed', code: err.code, message: err.message });
          await this.writeEvent(runId, { type: 'run_status', status: 'failed' });
        }
      } else {
        console.error('[run] execute error:', err instanceof Error ? err.message : err);
        await this.finalizeRun(runId, 'failed', 'INTERNAL', '生成过程出错，请稍后重试');
        if (sink) {
          await this.writeEvent(runId, { type: 'failed', code: 'INTERNAL', message: '生成过程出错，请稍后重试' });
          await this.writeEvent(runId, { type: 'run_status', status: 'failed' });
        }
      }
    } finally {
      sink?.dispose();
      this.controllers.delete(runId);
      if (!keepModel) this.models.delete(runId);
    }
  }

  // ---------------- 内部工具 ----------------

  private async markFailed(runId: string, projectId: string, code: ErrorCode, message: string): Promise<void> {
    await this.finalizeRun(runId, 'failed', code, message);
    await this.restoreProjectStatus(projectId);
    await this.writeEvent(runId, { type: 'failed', code, message });
    await this.writeEvent(runId, { type: 'run_status', status: 'failed' });
  }

  private async finalizeRun(
    runId: string,
    status: 'failed' | 'cancelled',
    code: string | null,
    _message: string | null,
  ): Promise<void> {
    const rows = await this.db.orm
      .select({ projectId: schema.generationRuns.projectId, startedAt: schema.generationRuns.startedAt })
      .from(schema.generationRuns)
      .where(eq(schema.generationRuns.id, runId))
      .limit(1);
    const row = rows[0];
    if (!row) return;
    const now = new Date();
    await this.db.orm
      .update(schema.generationRuns)
      .set({
        status,
        errorCode: code,
        finishedAt: now,
        ...(row.startedAt ? { durationMs: now.getTime() - row.startedAt.getTime() } : {}),
      })
      .where(eq(schema.generationRuns.id, runId));
    await this.restoreProjectStatus(row.projectId);
  }

  private async restoreProjectStatus(projectId: string): Promise<void> {
    const rows = await this.db.orm
      .select({ currentVersion: schema.projects.currentVersion })
      .from(schema.projects)
      .where(eq(schema.projects.id, projectId))
      .limit(1);
    const row = rows[0];
    if (!row) return;
    await this.db.orm
      .update(schema.projects)
      .set({ status: row.currentVersion > 0 ? 'ready' : 'failed', updatedAt: new Date() })
      .where(eq(schema.projects.id, projectId));
  }

  private async ensureProjectStatus(projectId: string, currentVersion: number): Promise<void> {
    await this.db.orm
      .update(schema.projects)
      .set({ status: currentVersion > 0 ? 'ready' : 'draft', updatedAt: new Date() })
      .where(eq(schema.projects.id, projectId));
  }

  private async loadRunRow(runId: string): Promise<RunRow | null> {
    const rows = await this.db.orm
      .select()
      .from(schema.generationRuns)
      .where(eq(schema.generationRuns.id, runId))
      .limit(1);
    return rows[0] ?? null;
  }

  private async getRunRowForVisitor(runId: string, visitorId: string): Promise<RunRow | null> {
    const rows = await this.db.orm
      .select({ run: schema.generationRuns })
      .from(schema.generationRuns)
      .innerJoin(schema.projects, eq(schema.generationRuns.projectId, schema.projects.id))
      .where(and(eq(schema.generationRuns.id, runId), eq(schema.projects.visitorId, visitorId)))
      .limit(1);
    return rows[0]?.run ?? null;
  }

  private async loadProjectRow(projectId: string): Promise<ProjectRow | null> {
    const rows = await this.db.orm.select().from(schema.projects).where(eq(schema.projects.id, projectId)).limit(1);
    return rows[0] ?? null;
  }

  private async loadProjectForVisitor(projectId: string, visitorId: string): Promise<ProjectRow | null> {
    const rows = await this.db.orm
      .select()
      .from(schema.projects)
      .where(and(eq(schema.projects.id, projectId), eq(schema.projects.visitorId, visitorId)))
      .limit(1);
    return rows[0] ?? null;
  }

  private async loadCurrentVersionRow(project: ProjectRow): Promise<VersionRow | null> {
    const rows = await this.db.orm
      .select()
      .from(schema.projectVersions)
      .where(
        and(eq(schema.projectVersions.projectId, project.id), eq(schema.projectVersions.versionNo, project.currentVersion)),
      )
      .limit(1);
    return rows[0] ?? null;
  }

  private async writeEvent(runId: string, event: BuildEvent): Promise<void> {
    let seq = this.seqs.get(runId);
    if (seq === undefined) {
      const rows = await this.db.orm
        .select({ maxSeq: sql<number>`coalesce(max(${schema.runEvents.seq}), 0)::int` })
        .from(schema.runEvents)
        .where(eq(schema.runEvents.runId, runId));
      seq = rows[0]?.maxSeq ?? 0;
    }
    seq += 1;
    this.seqs.set(runId, seq);
    await this.db.orm.insert(schema.runEvents).values({
      runId,
      seq,
      type: event.type,
      payload: event as unknown as Record<string, unknown>,
    });
    const subs = this.listeners.get(runId);
    if (subs) {
      for (const cb of subs) {
        try {
          cb({ seq, event });
        } catch {
          /* ignore subscriber errors */
        }
      }
    }
  }
}
