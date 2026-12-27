import { Link } from 'react-router-dom';

export default function Projects() {
  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h1 className="text-xl font-semibold text-slate-900">我的项目</h1>
        <Link
          to="/"
          className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 hover:bg-slate-50"
        >
          新建项目
        </Link>
      </div>
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-700">还没有项目</p>
        <p className="mt-2 text-xs text-slate-500">
          项目列表与创建将在 T2 接入；项目保存在当前浏览器，换设备看不到。
        </p>
      </div>
    </section>
  );
}
