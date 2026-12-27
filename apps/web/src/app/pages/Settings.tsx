import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import type { SessionBootstrapResponse } from '@atoms/shared';
import * as api from '../../lib/api';
import { ApiRequestError } from '../../lib/api';
import {
  addByokEntry,
  buildByokTestHeaders,
  buildGitHeaders,
  clearGitConfig,
  entryLabel,
  getActiveByok,
  getGitConfig,
  listByokEntries,
  maskKey,
  removeByokEntry,
  saveGitConfig,
  setActiveByok,
  validateBaseUrlInput,
  type ByokEntry,
} from '../../lib/settings';

type Msg = { kind: 'ok' | 'err'; text: string } | null;

function MsgLine({ msg }: { msg: Msg }) {
  if (!msg) return null;
  return (
    <p className={`mt-2 rounded-lg px-3 py-2 text-xs ${msg.kind === 'ok' ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
      {msg.text}
    </p>
  );
}

export default function Settings() {
  const [boot, setBoot] = useState<SessionBootstrapResponse | null>(null);
  const [bootErr, setBootErr] = useState<string | null>(null);

  // ---- BYOK 列表（可配置多个 Base URL / 模型 / Key，MVP 必填）----
  const [entries, setEntries] = useState<ByokEntry[]>(() => listByokEntries());
  const [activeId, setActiveId] = useState<string | null>(() => getActiveByok()?.id ?? null);

  // ---- 新增 BYOK 表单（Base URL 手填，无服务商下拉）----
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [byokKey, setByokKey] = useState('');
  const [byokModel, setByokModel] = useState('');
  const [byokMsg, setByokMsg] = useState<Msg>(null);
  const [byokBusy, setByokBusy] = useState<string | null>(null);

  // ---- Git 表单 ----
  const gitSavedInit = getGitConfig();
  const [gitAccount, setGitAccount] = useState(gitSavedInit?.account ?? '');
  const [gitToken, setGitToken] = useState('');
  const [gitAutoCommit, setGitAutoCommit] = useState(Boolean(gitSavedInit?.autoCommit));
  const [gitSaved, setGitSaved] = useState(gitSavedInit);
  const [gitMsg, setGitMsg] = useState<Msg>(null);
  const [gitBusy, setGitBusy] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .bootstrapSession()
      .then((r) => {
        if (!cancelled) setBoot(r);
      })
      .catch((err: unknown) => {
        if (!cancelled) setBootErr(err instanceof ApiRequestError ? err.message : '加载失败');
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const allowedHosts = boot?.byokAllowedHosts ?? [];

  function refreshByok(): void {
    setEntries(listByokEntries());
    setActiveId(getActiveByok()?.id ?? null);
  }

  function checkForm(): string | null {
    const v = validateBaseUrlInput(baseUrl, allowedHosts);
    if (!v.ok) return v.message;
    if (!byokModel.trim()) return '请填写模型名称（例如 deepseek-chat / gpt-4o-mini）';
    if (!byokKey.trim()) return '请填写 API Key';
    return null;
  }

  // ---------------- BYOK ----------------
  async function handleByokTest(): Promise<void> {
    const invalid = checkForm();
    if (invalid) {
      setByokMsg({ kind: 'err', text: invalid });
      return;
    }
    const v = validateBaseUrlInput(baseUrl, allowedHosts);
    if (!v.ok) return;
    setByokBusy('test');
    setByokMsg(null);
    try {
      const r = await api.byokTest(buildByokTestHeaders(v.baseUrl, byokModel, byokKey));
      setByokMsg({ kind: 'ok', text: `连接成功 · 延迟 ${r.latencyMs}ms · 接口返回 ${r.modelCount} 个模型` });
    } catch (err) {
      setByokMsg({ kind: 'err', text: err instanceof ApiRequestError ? `${err.message}（${err.code}）` : '连接测试失败' });
    } finally {
      setByokBusy(null);
    }
  }

  function handleByokAdd(): void {
    const invalid = checkForm();
    if (invalid) {
      setByokMsg({ kind: 'err', text: invalid });
      return;
    }
    const v = validateBaseUrlInput(baseUrl, allowedHosts);
    if (!v.ok) return;
    const entry = addByokEntry({ name, baseUrl: v.baseUrl, model: byokModel, apiKey: byokKey });
    refreshByok();
    setName('');
    setByokKey('');
    setByokModel('');
    setByokMsg({
      kind: 'ok',
      text: `已添加「${entryLabel(entry)}」并设为当前使用：Key 只保存在当前浏览器，不会写入服务器数据库或日志。`,
    });
  }

  function handleByokActivate(id: string): void {
    setActiveByok(id);
    refreshByok();
  }

  function handleByokRemove(id: string): void {
    const target = entries.find((e) => e.id === id);
    removeByokEntry(id);
    refreshByok();
    setByokMsg({
      kind: 'ok',
      text: target
        ? `已删除「${entryLabel(target)}」的本机配置${listByokEntries().length === 0 ? '；当前没有任何可用 Key，需要重新添加才能生成' : ''}`
        : '已删除本机配置',
    });
  }

  // ---------------- Git ----------------
  async function handleGitTest(): Promise<void> {
    if (!gitAccount.trim() || !gitToken.trim()) {
      setGitMsg({ kind: 'err', text: '请先填写 Git 账户与 Token' });
      return;
    }
    setGitBusy('test');
    setGitMsg(null);
    try {
      const headers = buildGitHeaders({ platform: 'github', account: gitAccount.trim(), token: gitToken.trim() });
      if (!headers) throw new Error('参数不完整');
      const r = await api.gitTest(headers);
      setGitMsg({ kind: 'ok', text: `连接成功：Token 对应账号 @${r.login}${r.name ? `（${r.name}）` : ''}` });
    } catch (err) {
      setGitMsg({ kind: 'err', text: err instanceof ApiRequestError ? `${err.message}（${err.code}）` : '连接测试失败' });
    } finally {
      setGitBusy(null);
    }
  }

  function handleGitSave(): void {
    if (!gitAccount.trim() || !gitToken.trim()) {
      setGitMsg({ kind: 'err', text: '请先填写 Git 账户与 Token' });
      return;
    }
    const cfg = saveGitConfig({ account: gitAccount.trim(), token: gitToken.trim(), autoCommit: gitAutoCommit });
    setGitSaved(cfg);
    setGitToken('');
    setGitMsg({ kind: 'ok', text: '已保存：Token 只保存在本浏览器；提交时由内置 git_mcp 自动建仓（默认私有）并推送' });
  }

  function handleGitClear(): void {
    clearGitConfig();
    setGitSaved(null);
    setGitToken('');
    setGitMsg({ kind: 'ok', text: '已清除本机保存的 Git Token' });
  }

  return (
    <section className="space-y-5">
      <div>
        <h1 className="text-xl font-semibold text-slate-900">设置</h1>
        <p className="mt-1 text-xs text-slate-500">
          所有 Key / Token 只保存在当前浏览器（localStorage），随单次请求传给服务端并在内存中使用，不写入数据库、不落日志。
        </p>
      </div>

      {/* 大模型 API Key（必填，可配置多个） */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-slate-900">大模型 API Key（必填 · 可配置多个）</h2>
          <span
            className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${
              entries.length > 0 ? 'bg-emerald-100 text-emerald-700' : 'bg-amber-100 text-amber-700'
            }`}
          >
            {entries.length > 0 ? `已配置 ${entries.length} 个` : '未配置 · 必填'}
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-slate-500">
          本 MVP <b>不提供平台额度</b>：必须填写你自己的 OpenAI 兼容服务商 API Key 才能生成，调用费用由对应服务商账户承担。
          可以添加多份配置（不同 Base URL / 模型 / Key），在工作台顶部随时切换当前使用哪一个。
          Key 只保存在本浏览器，生成时由服务端内存直接转发给所选服务商，不落库、不写日志。
        </p>

        {bootErr ? <p className="mt-2 text-xs text-red-600">{bootErr}</p> : null}

        {/* 已配置列表 */}
        {entries.length > 0 ? (
          <ul className="mt-4 space-y-2">
            {entries.map((e) => {
              const isActive = e.id === activeId;
              return (
                <li
                  key={e.id}
                  className={`flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
                    isActive ? 'border-emerald-200 bg-emerald-50/60' : 'border-slate-200 bg-slate-50/60'
                  }`}
                >
                  <div className="min-w-0">
                    <p className="font-medium text-slate-800">
                      {entryLabel(e)}
                      {isActive ? (
                        <span className="ml-1.5 rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] text-emerald-700">当前使用</span>
                      ) : null}
                    </p>
                    <p className="mt-0.5 text-slate-500">
                      <span className="font-mono">{e.baseUrl}</span> · <span className="font-mono">{e.model}</span> · Key{' '}
                      <span className="font-mono">{maskKey(e.apiKey)}</span>
                    </p>
                  </div>
                  <div className="flex shrink-0 gap-1.5">
                    {!isActive ? (
                      <button
                        type="button"
                        onClick={() => handleByokActivate(e.id)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-1 text-slate-700 hover:bg-slate-50"
                      >
                        设为当前
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => handleByokRemove(e.id)}
                      className="rounded-md border border-red-200 bg-white px-2 py-1 text-red-600 hover:bg-red-50"
                    >
                      删除
                    </button>
                  </div>
                </li>
              );
            })}
          </ul>
        ) : (
          <p className="mt-4 rounded-lg border border-dashed border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-800">
            还没有配置任何 API Key：添加一份后即可在工作台生成应用。
          </p>
        )}

        {/* 新增表单 */}
        <div className="mt-5 border-t border-slate-100 pt-4">
          <p className="text-xs font-medium text-slate-700">添加一份模型配置</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-2">
            <label className="text-xs text-slate-600">
              显示名称（选填）
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="例如 DeepSeek 主力 / 备用 OpenAI"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-slate-400"
              />
            </label>
            <label className="text-xs text-slate-600">
              模型名称
              <input
                value={byokModel}
                onChange={(e) => setByokModel(e.target.value)}
                placeholder="例如 deepseek-chat / gpt-4o-mini"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-slate-400"
              />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              Base URL（必填，OpenAI 兼容接口地址，通常以 <span className="font-mono">/v1</span> 结尾）
              <input
                value={baseUrl}
                onChange={(e) => setBaseUrl(e.target.value)}
                placeholder="例如 https://api.deepseek.com/v1"
                autoComplete="off"
                spellCheck={false}
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 font-mono text-sm text-slate-800 outline-none focus:border-slate-400"
              />
            </label>
            <label className="text-xs text-slate-600 sm:col-span-2">
              API Key（必填，只存本机，不落库）
              <input
                type="password"
                value={byokKey}
                onChange={(e) => setByokKey(e.target.value)}
                placeholder="粘贴你的 API Key"
                autoComplete="off"
                className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-slate-400"
              />
            </label>
          </div>
          <p className="mt-2 text-[11px] leading-relaxed text-slate-400">
            必须使用 https 域名；服务端只允许访问白名单内的接口域名
            {boot ? (
              allowedHosts.length > 0 && allowedHosts[0] !== '*' ? (
                <>
                  ：<span className="font-mono text-slate-500">{allowedHosts.join('、')}</span>
                </>
              ) : (
                '（当前放开了任意公网 https 域名）'
              )
            ) : !bootErr ? (
              '，加载中…'
            ) : null}
            。常见地址：DeepSeek <span className="font-mono">https://api.deepseek.com/v1</span>、OpenAI{' '}
            <span className="font-mono">https://api.openai.com/v1</span>、硅基流动 <span className="font-mono">https://api.siliconflow.cn/v1</span>。
          </p>
          <div className="mt-3 flex flex-wrap gap-2 text-xs">
            <button type="button" onClick={() => void handleByokTest()} disabled={byokBusy !== null} className="rounded-lg border border-slate-200 px-3 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
              {byokBusy === 'test' ? '测试中…' : '测试连接'}
            </button>
            <button type="button" onClick={handleByokAdd} className="rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-700">
              添加并设为当前
            </button>
            <Link to="/projects" className="ml-auto self-center text-slate-500 hover:underline">
              去我的项目 →
            </Link>
          </div>
          <MsgLine msg={byokMsg} />
        </div>
      </div>

      {/* Git 集成 */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium text-slate-900">Git 集成（内置 git_mcp · 可选）</h2>
          <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-medium ${gitSaved ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-500'}`}>
            {gitSaved ? '已连接' : '未配置'}
          </span>
        </div>
        <p className="mt-1 text-xs text-slate-500">
          只需填<b>账户 + Token</b>：工作台点「提交到 Git」时，由内置 git_mcp 自动在你的账号下创建私有仓库（不存在则建，已存在则复用）并提交 <span className="font-mono">index.html / styles.css / app.js / README.md</span>。
        </p>

        {gitSaved ? (
          <p className="mt-3 rounded-lg bg-slate-50 px-3 py-2 text-xs text-slate-600">
            已保存：GitHub · {gitSaved.account} · Token <span className="font-mono">{maskKey(gitSaved.token)}</span>
            {gitSaved.autoCommit ? ' · 生成成功后自动提交' : ''}
          </p>
        ) : null}

        <div className="mt-3 grid gap-3 sm:grid-cols-2">
          <label className="text-xs text-slate-600">
            平台
            <input readOnly value="GitHub" className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-2 text-sm text-slate-500" />
          </label>
          <label className="text-xs text-slate-600">
            账户（GitHub 用户名或组织名）
            <input
              value={gitAccount}
              onChange={(e) => setGitAccount(e.target.value)}
              placeholder="例如 octocat"
              autoComplete="off"
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-slate-400"
            />
          </label>
          <label className="text-xs text-slate-600 sm:col-span-2">
            Token（Personal Access Token，只存本机）
            <input
              type="password"
              value={gitToken}
              onChange={(e) => setGitToken(e.target.value)}
              placeholder={gitSaved ? `已保存 ${maskKey(gitSaved.token)}，输入新 Token 可替换` : 'classic 勾 repo；或 fine-grained 给 Administration + Contents 读写'}
              autoComplete="off"
              className="mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-2 text-sm text-slate-800 outline-none focus:border-slate-400"
            />
          </label>
        </div>

        <label className="mt-3 flex items-center gap-2 text-xs text-slate-600">
          <input type="checkbox" checked={gitAutoCommit} onChange={(e) => setGitAutoCommit(e.target.checked)} />
          每次生成成功后自动提交（页面打开时生效；失败只提示不阻塞生成）
        </label>

        <div className="mt-3 flex flex-wrap gap-2 text-xs">
          <button type="button" onClick={() => void handleGitTest()} disabled={gitBusy !== null} className="rounded-lg border border-slate-200 px-3 py-1.5 text-slate-700 hover:bg-slate-50 disabled:opacity-50">
            {gitBusy === 'test' ? '测试中…' : '测试连接'}
          </button>
          <button type="button" onClick={handleGitSave} className="rounded-lg bg-slate-900 px-3 py-1.5 font-medium text-white hover:bg-slate-700">
            保存
          </button>
          {gitSaved ? (
            <button type="button" onClick={handleGitClear} className="rounded-lg border border-red-200 px-3 py-1.5 text-red-600 hover:bg-red-50">
              清除 Token
            </button>
          ) : null}
        </div>
        <MsgLine msg={gitMsg} />
      </div>
    </section>
  );
}
