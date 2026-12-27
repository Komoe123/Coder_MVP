import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import type { Project } from '@atoms/shared';
import { ApiRequestError, getProject } from '../../lib/api';

export default function Workspace() {
  const { id } = useParams<{ id: string }>();
  const [project, setProject] = useState<Project | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    getProject(id)
      .then((p) => {
        if (!cancelled) setProject(p);
      })
      .catch((err: unknown) => {
        if (cancelled) return;
        if (err instanceof ApiRequestError && err.status === 404) {
          setError('项目不存在，或不属于当前浏览器。');
        } else {
          setError(err instanceof ApiRequestError ? err.message : '加载项目失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [id]);

  if (loading) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
        正在加载项目…
      </div>
    );
  }

  if (error || !project) {
    return (
      <section className="space-y-4">
        <h1 className="text-xl font-semibold text-slate-900">工作台</h1>
        <div className="rounded-xl border border-amber-200 bg-amber-50 p-6 text-sm text-amber-800">
          {error ?? '项目不存在'}
        </div>
        <Link to="/projects" className="text-sm text-slate-600 hover:underline">
          ← 返回我的项目
        </Link>
      </section>
    );
  }

  return (
    <section className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold text-slate-900">{project.title}</h1>
        <p className="text-sm text-slate-500">{project.idea}</p>
        <p className="text-xs text-slate-400">
          项目 ID：<code className="rounded bg-slate-100 px-1.5 py-0.5">{project.id}</code> · 当前版本 v
          {project.currentVersion}
        </p>
      </div>
      <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
        <p className="text-sm font-medium text-slate-700">工作台占位</p>
        <p className="mt-2 text-xs text-slate-500">
          左侧对话 + 右侧预览 / 代码 / 历史将在 T6 接入；生成流水线与方案确认卡在 T3–T4 接入。
        </p>
      </div>
    </section>
  );
}
