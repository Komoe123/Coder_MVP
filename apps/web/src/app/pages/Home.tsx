import { useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ApiRequestError, createProject, fetchHealth, type HealthState } from '../../lib/api';
import { baseUrlHost, getActiveByok, listByokEntries } from '../../lib/settings';

function HealthCard({ health }: { health: HealthState }) {
  const base = 'rounded-xl border p-4 text-sm';
  if (health.status === 'loading') {
    return <div className={`${base} border-slate-200 bg-white text-slate-500`}>正在检查服务状态…</div>;
  }
  if (health.status === 'unreachable') {
    return (
      <div className={`${base} border-red-200 bg-red-50 text-red-700`}>
        <span className="font-medium">服务不可用</span>
        <span className="ml-2 text-red-600">API 未启动或网络不通（请检查 /healthz）</span>
      </div>
    );
  }
  if (health.status === 'degraded') {
    return (
      <div className={`${base} border-amber-200 bg-amber-50 text-amber-800`}>
        <span className="font-medium">数据库未连接</span>
        <span className="ml-2">API 已启动，但数据库检查未通过（db: {health.body.checks?.db ?? 'down'}）</span>
      </div>
    );
  }
  return (
    <div className={`${base} border-emerald-200 bg-emerald-50 text-emerald-800`}>
      <span className="font-medium">服务正常</span>
      <span className="ml-2 text-emerald-700">
        API v{health.body.version} · 数据库 up · 已运行 {Math.max(1, Math.round(health.body.uptimeMs / 1000))}s
      </span>
    </div>
  );
}

const EXAMPLES = [
  '帮我做一个社区咖啡店官网，有菜单和预约表单',
  '做一个个人记账本：按月统计支出，支持分类筛选和删除',
  '做一个极简番茄钟：专注 25 分钟、休息 5 分钟，记录今天完成的次数',
];

export default function Home() {
  const navigate = useNavigate();
  const [health, setHealth] = useState<HealthState>({ status: 'loading' });
  const [idea, setIdea] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void fetchHealth(controller.signal).then(setHealth);
    return () => controller.abort();
  }, []);

  const trimmed = idea.trim();
  const canSubmit = trimmed.length >= 4 && !submitting;
  const byokCount = listByokEntries().length;
  const activeByok = getActiveByok();

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      const project = await createProject({ idea: trimmed });
      navigate(`/projects/${project.id}`);
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '创建项目失败，请稍后重试');
      setSubmitting(false);
    }
  }

  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div className="inline-flex items-center rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-500">
          无需注册登录 · 项目保存在当前浏览器
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          用一句话，
          <br />
          做出可发布的 Web 应用
        </h1>
        <p className="max-w-xl text-sm leading-relaxed text-slate-600">
          描述你的想法，AI 小团队先出方案、再写代码，实时预览、对话迭代、一键发布。
        </p>

        {byokCount === 0 ? (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-xs text-amber-800">
            <span>
              本平台不提供平台额度：<b>必须使用你自己的大模型 API Key</b>（OpenAI 兼容服务商，可配置多个，Key 只存本机）。
            </span>
            <Link to="/settings" className="rounded-md border border-amber-300 bg-white px-2.5 py-1 font-medium text-amber-800 hover:bg-amber-100">
              去设置 API Key →
            </Link>
          </div>
        ) : (
          <p className="text-xs text-slate-500">
            已配置 {byokCount} 个模型配置，当前使用：
            <span className="font-mono text-slate-700">{activeByok ? `${baseUrlHost(activeByok.baseUrl) || activeByok.baseUrl} · ${activeByok.model}` : '-'}</span>
            （使用你自己的 API Key，
            <Link to="/settings" className="underline hover:text-slate-700">
              管理
            </Link>
            ）
          </p>
        )}

        <form onSubmit={handleSubmit} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <textarea
            rows={3}
            value={idea}
            maxLength={4000}
            onChange={(e) => setIdea(e.target.value)}
            placeholder="例如：帮我做一个社区咖啡店官网，有菜单和预约表单"
            className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-800 outline-none transition focus:border-slate-400 focus:bg-white placeholder:text-slate-400"
          />
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-slate-400">没灵感？试试：</span>
            {EXAMPLES.map((ex) => (
              <button
                key={ex}
                type="button"
                onClick={() => setIdea(ex)}
                className="max-w-full truncate rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] text-slate-600 transition hover:border-slate-300 hover:bg-white"
              >
                {ex.length > 22 ? `${ex.slice(0, 22)}…` : ex}
              </button>
            ))}
          </div>
          {error ? <p className="mt-2 text-xs text-red-600">{error}</p> : null}
          <div className="mt-3 flex items-center justify-between">
            <span className="text-xs text-slate-400">
              {trimmed.length > 0 && trimmed.length < 4
                ? '至少输入 4 个字'
                : activeByok
                  ? `将使用你的 Key：${activeByok.model}`
                  : '创建项目后需先到设置页填写 API Key 才能生成'}
            </span>
            <button
              type="submit"
              disabled={!canSubmit}
              className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-500"
            >
              {submitting ? '正在创建…' : '开始构建'}
            </button>
          </div>
        </form>
      </section>

      <section aria-label="服务状态" className="space-y-2">
        <h2 className="text-sm font-medium text-slate-700">系统自检</h2>
        <HealthCard health={health} />
      </section>

      <section className="grid gap-4 sm:grid-cols-3">
        {[
          { title: 'AI 小团队', desc: '产品规划 → 架构计划 → 分文件编码 → 自动校验修复，过程可见、可中止。' },
          { title: '实时预览', desc: '沙箱 iframe 无同源运行生成物，改一版看一版，不污染当前版本。' },
          { title: '一键发布', desc: '生成即发布到独立链接，也可导出可本地运行的三文件源码。' },
        ].map((item) => (
          <div key={item.title} className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="text-sm font-medium text-slate-900">{item.title}</h3>
            <p className="mt-2 text-xs leading-relaxed text-slate-500">{item.desc}</p>
          </div>
        ))}
      </section>
    </div>
  );
}
