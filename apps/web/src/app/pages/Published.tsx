import { useParams } from 'react-router-dom';

export default function Published() {
  const { slug } = useParams<{ slug: string }>();
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">发布页占位</h1>
      <p className="text-sm text-slate-500">
        slug：<code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{slug}</code>
      </p>
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-700">发布页由服务端 /p/:slug 直接返回</p>
        <p className="mt-2 text-xs text-slate-500">
          T8 接入发布快照与 CSP sandbox 响应头；此路由仅作为 SPA 占位。
        </p>
      </div>
    </section>
  );
}
