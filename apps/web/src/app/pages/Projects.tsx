import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Project } from '@atoms/shared';
import { ApiRequestError, deleteProject, listProjects } from '../../lib/api';

const STATUS_LABEL: Record<string, string> = {
  draft: '草稿',
  building: '生成中',
  ready: '已就绪',
  failed: '失败',
};

const STATUS_STYLE: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  building: 'bg-amber-100 text-amber-700',
  ready: 'bg-emerald-100 text-emerald-700',
  failed: 'bg-red-100 text-red-700',
};

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export default function Projects() {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      setProjects(await listProjects());
    } catch (err) {
      setProjects([]);
      setError(err instanceof ApiRequestError ? err.message : '加载项目失败，请稍后重试');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function handleDelete(p: Project) {
    if (!window.confirm(`确定删除「${p.title}」？该操作不可恢复。`)) return;
    setDeletingId(p.id);
    setError(null);
    try {
      await deleteProject(p.id);
      setProjects((prev) => (prev ? prev.filter((x) => x.id !== p.id) : prev));
    } catch (err) {
      setError(err instanceof ApiRequestError ? err.message : '删除失败，请稍后重试');
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <section className="space-y-5">
      <div className="flex items-center justify-between">
        <div>
          <h1 className="text-xl font-semibold text-slate-900">我的项目</h1>
          <p className="mt-1 text-xs text-slate-500">项目保存在当前浏览器，换设备或清除 Cookie 后看不到。</p>
        </div>
        <Link
          to="/"
          className="rounded-lg bg-slate-900 px-3 py-1.5 text-sm font-medium text-white transition hover:bg-slate-700"
        >
          新建项目
        </Link>
      </div>

      {error ? (
        <div className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>
      ) : null}

      {projects === null ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
          正在加载…
        </div>
      ) : projects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center">
          <p className="text-sm font-medium text-slate-700">还没有项目</p>
          <p className="mt-2 text-xs text-slate-500">回到首页，用一句话描述你的想法就能创建第一个项目。</p>
          <Link
            to="/"
            className="mt-4 inline-block rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-sm text-slate-700 transition hover:bg-slate-50"
          >
            去创建
          </Link>
        </div>
      ) : (
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {projects.map((p) => (
            <li key={p.id} className="flex flex-col justify-between rounded-xl border border-slate-200 bg-white p-5">
              <div className="space-y-2">
                <div className="flex items-start justify-between gap-2">
                  <Link
                    to={`/projects/${p.id}`}
                    className="line-clamp-2 text-sm font-medium text-slate-900 hover:underline"
                  >
                    {p.title}
                  </Link>
                  <span
                    className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${
                      STATUS_STYLE[p.status] ?? STATUS_STYLE.draft
                    }`}
                  >
                    {STATUS_LABEL[p.status] ?? p.status}
                  </span>
                </div>
                <p className="line-clamp-2 text-xs leading-relaxed text-slate-500">{p.idea}</p>
              </div>
              <div className="mt-4 flex items-center justify-between border-t border-slate-100 pt-3 text-xs text-slate-400">
                <span>更新于 {formatTime(p.updatedAt)}</span>
                <div className="flex items-center gap-3">
                  <Link to={`/projects/${p.id}`} className="text-slate-600 hover:underline">
                    打开
                  </Link>
                  <button
                    type="button"
                    onClick={() => void handleDelete(p)}
                    disabled={deletingId === p.id}
                    className="text-red-500 hover:underline disabled:opacity-50"
                  >
                    {deletingId === p.id ? '删除中…' : '删除'}
                  </button>
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
