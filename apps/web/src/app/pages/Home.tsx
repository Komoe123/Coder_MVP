import { useEffect, useState } from 'react';
import { fetchHealth, type HealthState } from '../../lib/api';

function HealthCard({ health }: { health: HealthState }) {
  const base = 'rounded-xl border p-4 text-sm';
  if (health.status === 'loading') {
    return (
      <div className={`${base} border-slate-200 bg-white text-slate-500`}>
        正在检查服务状态…
      </div>
    );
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

export default function Home() {
  const [health, setHealth] = useState<HealthState>({ status: 'loading' });

  useEffect(() => {
    const controller = new AbortController();
    void fetchHealth(controller.signal).then(setHealth);
    return () => controller.abort();
  }, []);

  return (
    <div className="space-y-10">
      <section className="space-y-5">
        <div className="inline-flex items-center rounded-full border border-slate-200 bg-white px-3 py-1 text-xs text-slate-500">
          T1 工程骨架已就绪 · 生成流水线随 T3–T4 接入
        </div>
        <h1 className="text-3xl font-semibold tracking-tight text-slate-900 sm:text-4xl">
          用一句话，
          <br />
          做出可发布的 Web 应用
        </h1>
        <p className="max-w-xl text-sm leading-relaxed text-slate-600">
          描述你的想法，AI 小团队先出方案、再写代码，实时预览、对话迭代、一键发布。
          无需注册登录。
        </p>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm">
          <textarea
            rows={3}
            disabled
            placeholder="例如：帮我做一个社区咖啡店官网，有菜单和预约表单（示例输入框 · T3 接入）"
            className="w-full resize-none rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-500 outline-none placeholder:text-slate-400"
          />
          <div className="mt-3 flex items-center justify-between">
            <span className="text-xs text-slate-400">输入能力将在 T3 接入</span>
            <button
              type="button"
              disabled
              title="T3 接入"
              className="cursor-not-allowed rounded-lg bg-slate-200 px-4 py-2 text-sm font-medium text-slate-500"
            >
              开始构建
            </button>
          </div>
        </div>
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
