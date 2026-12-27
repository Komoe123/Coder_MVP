import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router-dom';
import type {
  BuildEvent,
  BuildSpec,
  GenerationRunDto,
  Project,
  ProjectVersionDto,
  RunStatus,
  SandboxInfo,
} from '@atoms/shared';
import * as api from '../../lib/api';
import { ApiRequestError } from '../../lib/api';
import {
  buildGitHeaders,
  buildModelHeaders,
  entryLabel,
  getActiveByok,
  getGitConfig,
  listByokEntries,
  setActiveByok,
} from '../../lib/settings';
import { downloadZip } from '../../lib/preview';

interface StageState {
  status: 'idle' | 'running' | 'done';
  text: string;
  summary?: string;
}
interface FileState {
  status: 'idle' | 'running' | 'done';
  text: string;
  bytes: number;
}
interface StageMap {
  spec: StageState;
  plan: StageState;
  iterate: StageState;
  review: StageState;
  files: Record<string, FileState>;
}

function initialStages(): StageMap {
  const empty = (): StageState => ({ status: 'idle', text: '' });
  return { spec: empty(), plan: empty(), iterate: empty(), review: empty(), files: {} };
}

const RUN_STATUS_TEXT: Record<RunStatus, string> = {
  queued: '排队中',
  running: '生成中',
  awaiting_confirm: '等待确认方案',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
};

const RUN_STATUS_STYLE: Record<RunStatus, string> = {
  queued: 'bg-amber-100 text-amber-700',
  running: 'bg-amber-100 text-amber-700',
  awaiting_confirm: 'bg-indigo-100 text-indigo-700',
  succeeded: 'bg-emerald-100 text-emerald-700',
  failed: 'bg-red-100 text-red-700',
  cancelled: 'bg-slate-100 text-slate-600',
};

const FILE_LIST = [
  'public/index.html',
  'public/styles.css',
  'public/app.js',
  'public/admin.html',
  'public/admin.js',
  'server.js',
  'db/schema.sql',
] as const;

const SANDBOX_STATUS_TEXT: Record<SandboxInfo['status'], string> = {
  none: '未启动',
  stopped: '已停止',
  starting: '启动中',
  running: '运行中',
  error: '启动失败',
};

const SANDBOX_STATUS_STYLE: Record<SandboxInfo['status'], string> = {
  none: 'bg-slate-100 text-slate-600',
  stopped: 'bg-slate-100 text-slate-600',
  starting: 'bg-amber-100 text-amber-700',
  running: 'bg-emerald-100 text-emerald-700',
  error: 'bg-red-100 text-red-700',
};

function SandboxIcon() {
  return <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />;
}

function Spinner() {
  return (
    <span className="inline-block h-3.5 w-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-slate-700" />
  );
}

function SpecCard({ spec, onConfirm, onCancel, busy }: { spec: BuildSpec; onConfirm: () => void; onCancel: () => void; busy: boolean }) {
  return (
    <div className="space-y-3 rounded-xl border border-indigo-200 bg-indigo-50/60 p-4 text-sm">
      <div>
        <p className="text-xs font-medium text-indigo-500">Emma · 产品方案（请确认）</p>
        <h3 className="mt-1 text-base font-semibold text-slate-900">{spec.appName}</h3>
        <p className="text-xs text-slate-600">{spec.tagline}</p>
      </div>
      <ul className="space-y-1.5">
        {spec.views.map((v) => (
          <li key={v.id} className="rounded-lg border border-indigo-100 bg-white px-3 py-2 text-xs">
            <span className="font-medium text-slate-800">{v.title}</span>
            <span className="ml-1 text-slate-400">#{v.id}</span>
            <p className="mt-0.5 text-slate-500">{v.sections.map((s) => s.name).join(' · ')}</p>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
        <span
          className="inline-block h-3 w-3 rounded-full border border-slate-300"
          style={{ backgroundColor: spec.design.primaryColor }}
        />
        {spec.design.style} · {spec.design.tone}
      </div>
      {spec.outOfScope.length > 0 ? (
        <p className="text-xs text-slate-500">不包含：{spec.outOfScope.join('、')}</p>
      ) : null}
      <div className="flex gap-2 pt-1">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy}
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
        >
          {busy ? '提交中…' : '开始构建'}
        </button>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50"
        >
          取消
        </button>
      </div>
    </div>
  );
}

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [version, setVersion] = useState<ProjectVersionDto | null>(null);
  const [versions, setVersions] = useState<ProjectVersionDto[]>([]);
  const [run, setRun] = useState<GenerationRunDto | null>(null);
  const [runStatus, setRunStatus] = useState<RunStatus | null>(null);
  const [stages, setStages] = useState<StageMap>(initialStages);
  const [spec, setSpec] = useState<BuildSpec | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [rightTab, setRightTab] = useState<'preview' | 'code' | 'history'>('preview');
  const [codeFile, setCodeFile] = useState<string>('public/index.html');
  const [viewport, setViewport] = useState<'desktop' | 'mobile'>('desktop');
  const [instruction, setInstruction] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [publishedUrl, setPublishedUrl] = useState<string | null>(null);
  const [gitMsg, setGitMsg] = useState<string | null>(null);
  // T15：应用运行时沙箱（独立容器 + 独立端口 / 独立源）
  const [sandbox, setSandbox] = useState<SandboxInfo | null>(null);
  const [sandboxMsg, setSandboxMsg] = useState<string | null>(null);
  const [sandboxBusy, setSandboxBusy] = useState<string | null>(null);
  // 预览 iframe 的 reload 计数：沙箱重启后换 key 强制重新加载
  const [previewNonce, setPreviewNonce] = useState(0);
  // MVP 不设平台额度：未配置自带 API Key 时不发起生成，先引导到设置页
  const [needsByok, setNeedsByok] = useState(false);
  // 本机可配置多份模型 Key，这里维护当前选中的一份（可随时切换）
  const [byokEntries, setByokEntries] = useState(() => listByokEntries());
  const [activeByokId, setActiveByokId] = useState<string>(() => getActiveByok()?.id ?? '');

  const esRef = useRef<EventSource | null>(null);
  const autoStartedRef = useRef(false);
  const autoPushedVersionRef = useRef(0);

  const closeStream = (): void => {
    esRef.current?.close();
    esRef.current = null;
  };

  function applyEvent(ev: BuildEvent): void {
    if (ev.type === 'run_status') {
      setRunStatus(ev.status);
      return;
    }
    if (ev.type === 'stage_started') {
      if (ev.stage === 'code') {
        const file = ev.file ?? 'app.js';
        setStages((s) => ({ ...s, files: { ...s.files, [file]: { status: 'running', text: '', bytes: 0 } } }));
      } else if (ev.stage === 'review') {
        setStages((s) => ({ ...s, review: { ...s.review, status: 'running' } }));
      } else {
        const key: 'spec' | 'plan' | 'iterate' = ev.stage;
        setStages((s) => ({ ...s, [key]: { ...s[key], status: 'running', text: '' } }));
      }
      return;
    }
    if (ev.type === 'delta') {
      if (ev.stage === 'code') {
        if (!ev.file) return;
        const file = ev.file;
        setStages((s) => {
          const cur = s.files[file] ?? { status: 'running' as const, text: '', bytes: 0 };
          return { ...s, files: { ...s.files, [file]: { ...cur, text: (cur.text + ev.text).slice(-200000) } } };
        });
      } else {
        const key: 'spec' | 'plan' | 'iterate' = ev.stage;
        const cap = 900;
        setStages((s) => ({
          ...s,
          [key]: { ...s[key], text: (s[key].text + ev.text).slice(-cap) },
        }));
      }
      return;
    }
    if (ev.type === 'stage_done') {
      const key = ev.stage;
      if (key === 'spec' || key === 'plan' || key === 'iterate' || key === 'review') {
        setStages((s) => ({ ...s, [key]: { ...s[key], status: 'done', summary: ev.summary } }));
      }
      return;
    }
    if (ev.type === 'spec_ready') {
      setSpec(ev.spec);
      return;
    }
    if (ev.type === 'file_done') {
      setStages((s) => {
        const cur = s.files[ev.path] ?? { status: 'done' as const, text: '', bytes: 0 };
        return { ...s, files: { ...s.files, [ev.path]: { ...cur, status: 'done', bytes: ev.bytes } } };
      });
      return;
    }
    if (ev.type === 'repair') {
      setStages((s) => ({
        ...s,
        review: {
          ...s.review,
          status: 'running',
          text: `第 ${ev.round} 轮修复：${ev.issues.join('；')}`,
        },
      }));
      return;
    }
    if (ev.type === 'failed') {
      setError(`${ev.message}（${ev.code}）`);
    }
    if (ev.type === 'sandbox') {
      if (ev.status === 'error') {
        setSandboxMsg(ev.message ?? '沙箱启动失败');
        return;
      }
      setSandbox((cur) => ({
        status: ev.status,
        port: ev.port ?? cur?.port ?? null,
        url: ev.url ?? cur?.url ?? null,
        versionNo: cur?.versionNo ?? null,
        lastError: null,
        adminPassword: cur?.adminPassword ?? null,
      }));
      if (ev.status === 'running') setPreviewNonce((n) => n + 1);
    }
  }

  async function refreshData(projectId: string): Promise<Project | null> {
    const p = await api.getProject(projectId);
    const [v, vs] = await Promise.all([api.getCurrentVersion(projectId), api.listVersions(projectId)]);
    setProject(p);
    setVersion(v);
    setVersions(vs);
    if (p.slug && p.publishedVersion) setPublishedUrl(`/p/${p.slug}`);
    else setPublishedUrl(null);
    // 沙箱信息失败不影响主流程
    try {
      setSandbox(await api.getSandbox(projectId));
    } catch {
      /* 忽略 */
    }
    setPreviewNonce((n) => n + 1);
    return p;
  }

  async function handleSandboxStart(): Promise<void> {
    if (!project) return;
    setSandboxBusy('start');
    setError(null);
    setSandboxMsg(null);
    try {
      const r = await api.startSandbox(project.id);
      setSandbox(r.sandbox);
      if (!r.ok) setSandboxMsg(r.error ?? '沙箱启动失败');
      else setPreviewNonce((n) => n + 1);
    } catch (err) {
      setSandboxMsg(err instanceof ApiRequestError ? err.message : '启动沙箱失败，请重试');
    } finally {
      setSandboxBusy(null);
    }
  }

  async function handleSandboxStop(): Promise<void> {
    if (!project) return;
    setSandboxBusy('stop');
    try {
      const r = await api.stopSandbox(project.id);
      setSandbox(r.sandbox);
    } catch (err) {
      setSandboxMsg(err instanceof ApiRequestError ? err.message : '停止沙箱失败');
    } finally {
      setSandboxBusy(null);
    }
  }

  /**
   * 从服务端拉取最新 run 并对齐本地状态。
   * SSE 走代理/企业网关时可能被缓冲导致末端事件（spec_ready、awaiting_confirm）滞留，
   * 轮询兜底保证界面最终一定与服务端一致。
   */
  async function syncRunFromServer(projectId: string): Promise<GenerationRunDto | null> {
    try {
      const latest = await api.getLatestRun(projectId);
      if (!latest) return null;
      setRun(latest);
      if (latest.spec) setSpec(latest.spec);
      setRunStatus(latest.status);
      if (latest.status === 'awaiting_confirm' || latest.status === 'succeeded' || latest.status === 'failed' || latest.status === 'cancelled') {
        closeStream();
        if (latest.status === 'succeeded') {
          await refreshData(projectId).catch(() => undefined);
        } else if (latest.status === 'failed') {
          setError('上次生成失败，可点击下方按钮重试');
        }
      }
      return latest;
    } catch {
      return null;
    }
  }

  function subscribe(runId: string): void {
    closeStream();
    const es = new EventSource(`/api/runs/${runId}/events?after_seq=0`);
    esRef.current = es;
    es.onmessage = (e) => {
      try {
        applyEvent(JSON.parse(e.data) as BuildEvent);
      } catch {
        /* 忽略坏事件 */
      }
    };
    es.onerror = () => {
      // 断线或代理层异常：不关闭连接（浏览器会用 Last-Event-ID 自动续传），同时立即拉一次最新状态兜底
      if (esRef.current === es && id) void syncRunFromServer(id);
    };
    es.addEventListener('end', () => {
      es.close();
      if (esRef.current === es) esRef.current = null;
      if (id) void refreshData(id).catch(() => undefined);
    });
  }

  async function startSpec(): Promise<void> {
    if (!id) return;
    const modelHeaders = buildModelHeaders();
    if (!modelHeaders) {
      setNeedsByok(true);
      return;
    }
    setNeedsByok(false);
    setError(null);
    setNotice(null);
    setSpec(null);
    setStages(initialStages());
    setRunStatus('queued');
    try {
      const { runId } = await api.startSpec(id, modelHeaders);
      subscribe(runId);
    } catch (err) {
      setRunStatus(null);
      if (err instanceof ApiRequestError && err.code === 'API_KEY_REQUIRED') {
        setNeedsByok(true);
        setError(null);
      } else {
        setError(err instanceof ApiRequestError ? err.message : '发起生成失败，请重试');
      }
    }
  }

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    autoStartedRef.current = false;
    setLoading(true);
    setLoadError(null);
    setError(null);
    setNeedsByok(false);
    setByokEntries(listByokEntries());
    setActiveByokId(getActiveByok()?.id ?? '');
    setStages(initialStages());
    setSpec(null);
    setRun(null);
    setRunStatus(null);
    setRightTab('preview');

    (async () => {
      try {
        const p = await api.getProject(id);
        if (cancelled) return;
        setProject(p);
        if (p.slug && p.publishedVersion) setPublishedUrl(`/p/${p.slug}`);
        setSandboxMsg(null);
        setSandbox(null);
        void api
          .getSandbox(id)
          .then((s) => {
            if (!cancelled) setSandbox(s);
          })
          .catch(() => undefined);
        const [v, vs, latest] = await Promise.all([api.getCurrentVersion(id), api.listVersions(id), api.getLatestRun(id)]);
        if (cancelled) return;
        setVersion(v);
        setVersions(vs);
        setRun(latest);
        if (latest) {
          setSpec(latest.spec ?? null);
          const st = latest.status;
          if (st === 'queued' || st === 'running' || st === 'awaiting_confirm') {
            setRunStatus(st);
            if (st === 'awaiting_confirm' && latest.spec) {
              // 已出方案只等确认：无需再订阅历史事件流，直接展示确认卡片
              setSpec(latest.spec);
            } else {
              subscribe(latest.id);
            }
          } else {
            setRunStatus(st);
            if (st === 'failed') setError('上次生成失败，可点击下方按钮重试');
          }
        } else if (p.currentVersion === 0 && !autoStartedRef.current) {
          if (listByokEntries().length > 0) {
            autoStartedRef.current = true;
            void startSpec();
          } else {
            setNeedsByok(true);
          }
        }
      } catch (err) {
        if (!cancelled) {
          setLoadError(
            err instanceof ApiRequestError && err.status === 404
              ? '项目不存在，或不属于当前浏览器。'
              : err instanceof Error
                ? err.message
                : '加载失败',
          );
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      closeStream();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const active = runStatus === 'queued' || runStatus === 'running';

  // SSE 兜底：活跃期间（或等待确认但 spec 尚未到达）每 4 秒对账一次最新 run 状态，
  // 防止代理/网关缓冲 SSE 时界面停在「AI 团队工作中…」；标签页重新可见时立即对账。
  useEffect(() => {
    if (!id) return;
    const needSync = active || (runStatus === 'awaiting_confirm' && !spec);
    if (!needSync) return;
    const tick = (): void => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void syncRunFromServer(id);
    };
    const timer = window.setInterval(tick, 4000);
    const onVisible = (): void => {
      if (!document.hidden) tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisible);
      window.removeEventListener('focus', onVisible);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id, active, runStatus, spec]);

  // 生成成功后：若开启了「自动提交到 Git」，自动推一次当前版本
  useEffect(() => {
    if (runStatus !== 'succeeded' || !version || !project) return;
    const cfg = getGitConfig();
    if (!cfg?.autoCommit) return;
    if (autoPushedVersionRef.current === version.versionNo) return;
    const headers = buildGitHeaders(cfg);
    if (!headers) return;
    autoPushedVersionRef.current = version.versionNo;
    void api
      .gitPush(project.id, {}, headers)
      .then((r) => setGitMsg(r.status === 'pushed' ? `已自动提交 ${r.commitSha} 到 ${r.repoUrl}` : `v${r.versionNo} 内容与仓库一致，无需提交`))
      .catch((err: unknown) => setGitMsg(err instanceof Error ? `自动提交失败：${err.message}` : '自动提交失败'));
  }, [runStatus, version, project]);

  const sandboxRunning = sandbox?.status === 'running' && Boolean(sandbox.url);
  const adminUrl = sandbox?.url ? `${sandbox.url.replace(/\/$/, '')}/admin` : null;

  async function handleConfirm(): Promise<void> {
    if (!run) return;
    setBusy('confirm');
    setError(null);
    try {
      await api.confirmRun(run.id);
      setStages(initialStages());
      setRunStatus('queued');
      subscribe(run.id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '确认失败，请重试');
    } finally {
      setBusy(null);
    }
  }

  async function handleCancel(): Promise<void> {
    if (!run) return;
    setBusy('cancel');
    try {
      await api.cancelRun(run.id);
      closeStream();
      setRunStatus('cancelled');
      if (id) await refreshData(id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '取消失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleIterate(e: FormEvent): Promise<void> {
    e.preventDefault();
    if (!project || instruction.trim().length < 4 || active) return;
    const modelHeaders = buildModelHeaders();
    if (!modelHeaders) {
      setNeedsByok(true);
      return;
    }
    const text = instruction.trim();
    setError(null);
    setNotice(null);
    setInstruction('');
    setStages(initialStages());
    setRunStatus('queued');
    try {
      const { runId } = await api.iterateProject(project.id, text, modelHeaders);
      subscribe(runId);
    } catch (err) {
      setInstruction(text);
      setRunStatus(null);
      if (err instanceof ApiRequestError && err.code === 'API_KEY_REQUIRED') {
        setNeedsByok(true);
        setError(null);
      } else {
        setError(err instanceof ApiRequestError ? err.message : '发起迭代失败，请重试');
      }
    }
  }

  async function handlePublish(): Promise<void> {
    if (!project) return;
    setBusy('publish');
    setError(null);
    try {
      const r = await api.publishProject(project.id);
      setPublishedUrl(r.url);
      setNotice(`已发布 v${r.versionNo}`);
      await refreshData(project.id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '发布失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleUnpublish(): Promise<void> {
    if (!project) return;
    setBusy('unpublish');
    try {
      await api.unpublishProject(project.id);
      setPublishedUrl(null);
      setNotice('已取消发布');
      await refreshData(project.id);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '取消发布失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleExport(): Promise<void> {
    if (!project || !version) return;
    try {
      await downloadZip(project.title, version.versionNo, version.files);
    } catch {
      setError('导出失败，请重试');
    }
  }

  async function handleGitPush(): Promise<void> {
    if (!project || !version) return;
    const headers = buildGitHeaders();
    if (!headers) {
      setGitMsg('请先到「设置 → Git 集成」填写账户与 Token（只需填一次）');
      return;
    }
    setBusy('git');
    setGitMsg(null);
    try {
      const r = await api.gitPush(project.id, {}, headers);
      setGitMsg(
        r.status === 'pushed'
          ? `已提交 ${r.commitSha} 到 ${r.repoUrl}（${r.createdRepo ? '自动新建私有仓库' : '复用已有仓库'}）`
          : `v${r.versionNo} 内容与仓库一致，无需提交`,
      );
    } catch (err) {
      setGitMsg(err instanceof Error ? `提交失败：${err.message}` : '提交失败');
    } finally {
      setBusy(null);
    }
  }

  async function handleRollback(versionNo: number): Promise<void> {
    if (!project) return;
    setBusy(`rollback-${versionNo}`);
    setError(null);
    try {
      await api.rollbackProject(project.id, versionNo);
      await refreshData(project.id);
      setRightTab('preview');
      setNotice(`已回滚到 v${versionNo}`);
      // 沙箱若在运行，重启到回滚后的版本
      if (sandbox?.status === 'running') {
        await handleSandboxStart();
      }
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '回滚失败');
    } finally {
      setBusy(null);
    }
  }

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        正在加载项目…
      </div>
    );
  }

  if (loadError || !project) {
    return (
      <section className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">工作台</h1>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-800">
          {loadError ?? '项目不存在'}
        </div>
        <Link to="/projects" className="text-sm text-slate-600 hover:underline">
          ← 返回我的项目
        </Link>
      </section>
    );
  }

  const byokReady = byokEntries.length > 0 && activeByokId.length > 0;
  const filesInStage = stages.files;
  const showSpecDone = stages.spec.status !== 'idle' || (run?.spec != null && !version);
  const showPlan = stages.plan.status !== 'idle';
  const showCode = Object.keys(filesInStage).length > 0 || stages.iterate.status !== 'idle';
  const showReview = stages.review.status !== 'idle';
  const codeText = version ? (version.files[codeFile] ?? '') : '';

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link to="/projects" className="text-xs text-slate-500 hover:underline">
            ← 我的项目
          </Link>
          <h1 className="mt-1 text-xl font-semibold text-slate-900">{project.title}</h1>
          <p className="mt-0.5 line-clamp-1 text-xs text-slate-500">{project.idea}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {byokEntries.length > 0 ? (
            <label className="flex items-center gap-1 text-xs text-slate-500">
              本次使用模型
              <select
                value={activeByokId}
                onChange={(e) => {
                  setActiveByok(e.target.value);
                  setActiveByokId(e.target.value);
                }}
                disabled={active}
                className="rounded-md border border-slate-200 bg-white px-2 py-1 text-xs text-slate-700 disabled:opacity-60"
              >
                {byokEntries.map((entry) => (
                  <option key={entry.id} value={entry.id}>
                    {entryLabel(entry)}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <Link to="/settings" className="text-xs text-slate-500 hover:underline">
            管理 Key
          </Link>
          {runStatus ? (
            <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${RUN_STATUS_STYLE[runStatus]}`}>
              {RUN_STATUS_TEXT[runStatus]}
              {version ? ` · 当前 v${version.versionNo}` : ''}
            </span>
          ) : null}
        </div>
      </div>

      {!byokReady ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
          <span>本平台不提供平台额度：生成前需要先填写你自己的大模型 API Key。</span>
          <Link to="/settings" className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-800 hover:bg-amber-100">
            去设置 API Key →
          </Link>
        </div>
      ) : null}
      {error ? (
        <div className="flex items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
          <span>{error}</span>
          <div className="flex shrink-0 gap-2">
            {!version && !active ? (
              <button
                type="button"
                onClick={() => void startSpec()}
                className="rounded-md border border-red-300 bg-white px-2 py-1 text-xs text-red-700 hover:bg-red-100"
              >
                重试生成
              </button>
            ) : null}
            <button type="button" onClick={() => setError(null)} className="text-xs text-red-500 hover:underline">
              关闭
            </button>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-2 text-xs text-emerald-700">{notice}</div>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
        {/* ---------------- 左：AI 团队与对话 ---------------- */}
        <div className="flex min-h-[560px] flex-col rounded-xl border border-slate-200 bg-white">
          <div className="flex-1 space-y-3 overflow-y-auto p-4 lg:max-h-[calc(100vh-230px)]">
            {needsByok && !showSpecDone ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
                <p className="font-medium">需要先配置你自己的大模型 API Key</p>
                <p className="mt-1 text-xs leading-relaxed text-amber-800">
                  本 MVP 不设平台额度，所有生成都使用你填写在浏览器本机的 Base URL + API Key（OpenAI 兼容接口）。Key 不会写入服务器数据库或日志。
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                  <Link to="/settings" className="rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-700">
                    去设置 API Key →
                  </Link>
                  <button
                    type="button"
                    onClick={() => window.location.reload()}
                    className="rounded-lg border border-amber-300 bg-white px-3 py-1.5 text-amber-800 hover:bg-amber-100"
                  >
                    已配置，刷新重试
                  </button>
                </div>
              </div>
            ) : null}

            {!showSpecDone && !error && !needsByok ? (
              <div className="flex items-center gap-2 text-sm text-slate-500">
                <Spinner /> 正在连接生成引擎…
              </div>
            ) : null}

            {/* Emma 方案 */}
            {showSpecDone ? (
              <div className="space-y-2">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  {stages.spec.status === 'running' ? <Spinner /> : <span className="text-emerald-500">●</span>}
                  Emma · 产品方案
                  {stages.spec.summary ? <span className="font-normal text-slate-400">{stages.spec.summary}</span> : null}
                </div>
                {stages.spec.status === 'running' && stages.spec.text ? (
                  <p className="max-h-20 overflow-hidden break-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-500">
                    {stages.spec.text.slice(-280)}
                  </p>
                ) : null}
              </div>
            ) : null}

            {runStatus === 'awaiting_confirm' && spec ? (
              <SpecCard spec={spec} onConfirm={() => void handleConfirm()} onCancel={() => void handleCancel()} busy={busy === 'confirm' || busy === 'cancel'} />
            ) : null}

            {/* Bob 架构 */}
            {showPlan ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  {stages.plan.status === 'running' ? <Spinner /> : <span className="text-emerald-500">●</span>}
                  Bob · 架构计划
                  {stages.plan.summary ? <span className="font-normal text-slate-400">{stages.plan.summary}</span> : null}
                </div>
                {stages.plan.status === 'running' && stages.plan.text ? (
                  <p className="max-h-20 overflow-hidden break-all rounded-lg bg-slate-50 px-2.5 py-1.5 font-mono text-[11px] leading-relaxed text-slate-500">
                    {stages.plan.text.slice(-280)}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* 迭代计划 */}
            {stages.iterate.status !== 'idle' ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  {stages.iterate.status === 'running' ? <Spinner /> : <span className="text-emerald-500">●</span>}
                  迭代分析
                  {stages.iterate.summary ? <span className="font-normal text-slate-400">{stages.iterate.summary}</span> : null}
                </div>
              </div>
            ) : null}

            {/* Alex 编码 */}
            {showCode ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  {FILE_LIST.some((f) => filesInStage[f]?.status === 'running') ? (
                    <Spinner />
                  ) : (
                    <span className="text-emerald-500">●</span>
                  )}
                  Alex · 分文件编码
                </div>
                <ul className="space-y-1">
                  {FILE_LIST.map((f) => {
                    const st = filesInStage[f];
                    if (!st) return null;
                    return (
                      <li key={f} className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50/60 px-2.5 py-1.5 text-xs">
                        <span className="font-mono text-slate-600">{f}</span>
                        <span className="text-slate-400">
                          {st.status === 'running' ? `写入中… ${st.text.length} 字符` : `${Math.max(1, Math.round(st.bytes / 1024))} KB`}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ) : null}

            {/* 审查 */}
            {showReview ? (
              <div className="space-y-1.5 border-t border-slate-100 pt-3">
                <div className="flex items-center gap-2 text-xs font-medium text-slate-700">
                  {stages.review.status === 'running' ? <Spinner /> : <span className="text-emerald-500">●</span>}
                  审查 · 自动校验与修复
                  {stages.review.summary ? <span className="font-normal text-slate-400">{stages.review.summary}</span> : null}
                </div>
                {stages.review.text ? (
                  <p className="max-h-24 overflow-hidden rounded-lg bg-amber-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-amber-800">
                    {stages.review.text.slice(-260)}
                  </p>
                ) : null}
              </div>
            ) : null}

            {/* 当前版本 */}
            {version && !active ? (
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs">
                <p className="font-medium text-slate-700">
                  当前版本 v{version.versionNo}
                  <span className="ml-2 font-normal text-slate-400">{version.changeSummary}</span>
                </p>
                <p className="mt-1 text-slate-400">生成于 {new Date(version.createdAt).toLocaleString()}</p>
              </div>
            ) : null}

            {active ? (
              <div className="flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-500">
                <span className="flex items-center gap-2">
                  <Spinner /> {runStatus === 'queued' ? '排队中，马上开始…' : 'AI 团队工作中…'}
                </span>
                {run ? (
                  <button type="button" onClick={() => void handleCancel()} disabled={busy === 'cancel'} className="text-red-500 hover:underline disabled:opacity-50">
                    取消
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 底部输入 */}
          <div className="border-t border-slate-200 p-3">
            {version && byokReady ? (
              <form onSubmit={(e) => void handleIterate(e)} className="space-y-2">
                <textarea
                  rows={2}
                  value={instruction}
                  onChange={(e) => setInstruction(e.target.value)}
                  disabled={active}
                  placeholder="描述你想要的修改，例如：把主色改成墨绿，并加一个价格区块"
                  className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-sm outline-none focus:border-slate-400 focus:bg-white disabled:opacity-60"
                />
                <div className="flex items-center justify-between">
                  <span className="text-[11px] text-slate-400">每版会保存快照，可在「历史」里回滚</span>
                  <button
                    type="submit"
                    disabled={active || instruction.trim().length < 4}
                    className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
                  >
                    发送迭代
                  </button>
                </div>
              </form>
            ) : !byokReady ? (
              <p className="text-xs text-amber-700">
                请先
                <Link to="/settings" className="mx-1 font-medium underline">
                  设置 API Key
                </Link>
                后再生成或迭代。
              </p>
            ) : (
              <p className="text-xs text-slate-400">确认方案并完成首次构建后，就可以在这里用自然语言继续迭代。</p>
            )}
          </div>
        </div>

        {/* ---------------- 右：预览 / 代码 / 历史 ---------------- */}
        <div className="flex min-h-[560px] flex-col rounded-xl border border-slate-200 bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-3 py-2">
            <div className="flex items-center gap-1 text-xs">
              {(
                [
                  ['preview', '预览'],
                  ['code', '代码'],
                  ['history', '历史'],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => setRightTab(key)}
                  className={`rounded-md px-2.5 py-1.5 font-medium ${
                    rightTab === key ? 'bg-slate-900 text-white' : 'text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {label}
                </button>
              ))}
              {rightTab === 'preview' ? (
                <div className="ml-2 hidden items-center gap-1 sm:flex">
                  {(['desktop', 'mobile'] as const).map((v) => (
                    <button
                      key={v}
                      type="button"
                      onClick={() => setViewport(v)}
                      className={`rounded-md px-2 py-1 text-[11px] ${
                        viewport === v ? 'bg-slate-100 text-slate-800' : 'text-slate-400 hover:text-slate-600'
                      }`}
                    >
                      {v === 'desktop' ? '桌面' : '手机'}
                    </button>
                  ))}
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-xs">
              {publishedUrl ? (
                <>
                  <a
                    href={publishedUrl}
                    target="_blank"
                    rel="noreferrer"
                    className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-emerald-700 hover:bg-emerald-100"
                  >
                    查看发布页 ↗
                  </a>
                  <button
                    type="button"
                    onClick={() => void handleUnpublish()}
                    disabled={busy === 'unpublish'}
                    className="rounded-md border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                  >
                    取消发布
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  onClick={() => void handlePublish()}
                  disabled={!version || busy === 'publish'}
                  className="rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                >
                  发布
                </button>
              )}
              <button
                type="button"
                onClick={() => void handleExport()}
                disabled={!version}
                className="rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                导出 ZIP
              </button>
              <button
                type="button"
                onClick={() => void handleGitPush()}
                disabled={!version || busy === 'git'}
                className="rounded-md border border-slate-200 px-2 py-1 text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
              >
                {busy === 'git' ? '提交中…' : '提交到 Git'}
              </button>
            </div>
          </div>

          {publishedUrl ? (
            <div className="border-b border-emerald-100 bg-emerald-50 px-3 py-1.5 text-[11px] text-emerald-700">
              发布链接：
              <a href={publishedUrl} target="_blank" rel="noreferrer" className="underline">
                {typeof window !== 'undefined' ? window.location.origin + publishedUrl : publishedUrl}
              </a>
            </div>
          ) : null}
          {gitMsg ? (
            <div className="border-b border-slate-100 bg-slate-50 px-3 py-1.5 text-[11px] text-slate-600">{gitMsg}</div>
          ) : null}
          {sandboxRunning && adminUrl ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-indigo-100 bg-indigo-50 px-3 py-1.5 text-[11px] text-indigo-800">
              <span className="font-medium">后台 CMS：</span>
              <a href={adminUrl} target="_blank" rel="noreferrer" className="underline">
                {adminUrl} ↗
              </a>
              <span className="text-indigo-400">·</span>
              <span>管理员口令</span>
              <code className="rounded bg-white px-1.5 py-0.5 font-mono text-indigo-900">
                {sandbox?.adminPassword ? sandbox.adminPassword : '••••••••-••••••••'}
              </code>
              {sandbox?.adminPassword ? (
                <button
                  type="button"
                  onClick={() => {
                    void navigator.clipboard?.writeText(sandbox.adminPassword ?? '');
                    setNotice('已复制管理员口令');
                  }}
                  className="rounded border border-indigo-200 bg-white px-1.5 py-0.5 hover:bg-indigo-100"
                >
                  复制
                </button>
              ) : null}
            </div>
          ) : null}

          <div className="flex-1 overflow-hidden p-3">
            {rightTab === 'preview' ? (
              version ? (
                sandboxRunning ? (
                  <div className="flex h-full flex-col">
                    <div className="mb-2 flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-600">
                      <span className="flex items-center gap-1">
                        <span className="h-2 w-2 rounded-full bg-emerald-500" />
                        沙箱运行中 · v{sandbox?.versionNo ?? version.versionNo}
                      </span>
                      <a
                        href={sandbox.url ?? '#'}
                        target="_blank"
                        rel="noreferrer"
                        className="font-mono text-slate-700 underline hover:text-slate-900"
                      >
                        {sandbox.url}
                      </a>
                      <button
                        type="button"
                        onClick={() => setPreviewNonce((n) => n + 1)}
                        className="rounded border border-slate-200 bg-white px-1.5 py-0.5 hover:bg-slate-100"
                      >
                        刷新
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleSandboxStop()}
                        disabled={sandboxBusy === 'stop'}
                        className="rounded border border-slate-200 bg-white px-1.5 py-0.5 hover:bg-slate-100 disabled:opacity-50"
                      >
                        {sandboxBusy === 'stop' ? '停止中…' : '停止'}
                      </button>
                    </div>
                    <iframe
                      key={`${sandbox.url}-${previewNonce}`}
                      title="应用预览"
                      src={sandbox.url ?? undefined}
                      className={
                        viewport === 'mobile'
                          ? 'mx-auto h-[calc(100vh-320px)] min-h-[480px] w-[390px] max-w-full rounded-xl border border-slate-200 bg-white'
                          : 'h-[calc(100vh-320px)] min-h-[480px] w-full flex-1 rounded-xl border border-slate-200 bg-white'
                      }
                    />
                  </div>
                ) : (
                  <div className="flex h-[420px] flex-col items-center justify-center gap-3 rounded-xl border border-dashed border-slate-200 text-sm text-slate-500">
                    {sandbox?.status === 'starting' ? (
                      <span className="flex items-center gap-2">
                        <SandboxIcon /> 正在启动应用容器…
                      </span>
                    ) : (
                      <>
                        <p className="font-medium text-slate-700">
                          {sandbox?.status === 'error' ? '应用启动失败' : '沙箱未运行'}
                        </p>
                        {sandbox?.lastError || sandboxMsg ? (
                          <pre className="max-w-[92%] whitespace-pre-wrap break-all rounded-lg bg-red-50 px-3 py-2 text-left text-[11px] leading-relaxed text-red-700">
                            {sandboxMsg ?? sandbox?.lastError}
                          </pre>
                        ) : (
                          <p className="text-xs text-slate-400">
                            点击下方按钮启动独立沙箱容器（每应用独立端口，可运行完整前后端与后台 CMS）
                          </p>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleSandboxStart()}
                          disabled={sandboxBusy === 'start' || active}
                          className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-slate-700 disabled:opacity-50"
                        >
                          {sandboxBusy === 'start' ? '启动中…' : sandbox?.status === 'error' ? '重新启动' : '启动沙箱'}
                        </button>
                      </>
                    )}
                  </div>
                )
              ) : (
                <div className="flex h-[420px] items-center justify-center rounded-xl border border-dashed border-slate-200 text-sm text-slate-400">
                  {active ? '生成完成后这里会自动出现预览…' : '还没有可预览的版本'}
                </div>
              )
            ) : null}

            {rightTab === 'code' ? (
              version ? (
                <div className="flex h-full flex-col">
                  <div className="mb-2 flex gap-1 text-xs">
                    {FILE_LIST.map((f) => (
                      <button
                        key={f}
                        type="button"
                        onClick={() => setCodeFile(f)}
                        className={`rounded-md px-2 py-1 font-mono ${
                          codeFile === f ? 'bg-slate-900 text-white' : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
                        }`}
                      >
                        {f}
                      </button>
                    ))}
                  </div>
                  <pre className="h-[calc(100vh-330px)] min-h-[480px] overflow-auto rounded-lg bg-slate-950 p-3 text-[11px] leading-relaxed text-slate-100">
                    <code>{codeText}</code>
                  </pre>
                </div>
              ) : (
                <div className="flex h-[420px] items-center justify-center rounded-xl border border-dashed border-slate-200 text-sm text-slate-400">
                  生成后可以在这里查看三个文件的源码
                </div>
              )
            ) : null}

            {rightTab === 'history' ? (
              versions.length === 0 ? (
                <div className="flex h-[420px] items-center justify-center rounded-xl border border-dashed border-slate-200 text-sm text-slate-400">
                  还没有版本记录
                </div>
              ) : (
                <ul className="max-h-[calc(100vh-300px)] space-y-2 overflow-auto">
                  {versions.map((v) => (
                    <li key={v.id} className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 px-3 py-2 text-xs">
                      <div className="min-w-0">
                        <p className="font-medium text-slate-800">
                          v{v.versionNo}
                          {v.versionNo === version?.versionNo ? (
                            <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">当前</span>
                          ) : null}
                          <span className="ml-2 font-normal text-slate-400">{v.createdBy}</span>
                        </p>
                        <p className="mt-0.5 text-slate-500">{v.changeSummary}</p>
                        <p className="mt-0.5 text-slate-400">{new Date(v.createdAt).toLocaleString()}</p>
                      </div>
                      {v.versionNo !== version?.versionNo ? (
                        <button
                          type="button"
                          onClick={() => void handleRollback(v.versionNo)}
                          disabled={busy === `rollback-${v.versionNo}` || active}
                          className="shrink-0 rounded-md border border-slate-200 px-2 py-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50"
                        >
                          {busy === `rollback-${v.versionNo}` ? '回滚中…' : '回滚到此版本'}
                        </button>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
