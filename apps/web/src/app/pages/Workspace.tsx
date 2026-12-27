import { useParams } from 'react-router-dom';

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  return (
    <section className="space-y-4">
      <h1 className="text-xl font-semibold text-slate-900">工作台</h1>
      <p className="text-sm text-slate-500">
        项目 ID：<code className="rounded bg-slate-100 px-1.5 py-0.5 text-xs">{id}</code>
      </p>
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-700">工作台占位</p>
        <p className="mt-2 text-xs text-slate-500">
          左侧对话 + 右侧预览 / 代码 / 历史将在 T6 接入；生成流水线与方案确认卡在 T3–T4 接入。
        </p>
      </div>
    </section>
  );
}
