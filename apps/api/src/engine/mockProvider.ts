import type { BuildPlan, BuildSpec } from '@atoms/shared';
import type { LLMChunk, LLMProvider, LLMRequest } from './types.js';

/**
 * 离线演示引擎（Mock Provider，仅用于单测 / 流水线自测）：
 * - MVP 运行时只接受用户自带 API Key（BYOK），不会走这里；本文件只作为测试替身，验证流水线逻辑；
 * - 输出是真实可运行的 HTML/CSS/JS（带 hash 路由、appStore 增删、响应式），便于演示与评测；
 * - 不依赖任何网络。
 */

interface ViewDef {
  id: string;
  title: string;
  subtitle: string;
  placeholder: string;
  note: string;
  seed: Array<{ title: string; desc: string }>;
}

function escHtml(s: string): string {
  return String(s).replace(/[&<>"']/g, (c) => {
    switch (c) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      default:
        return '&#39;';
    }
  });
}

function pickDomain(idea: string): 'cafe' | 'todo' | 'ledger' | 'generic' {
  const t = idea.toLowerCase();
  if (/咖啡|coffee|cafe|茶馆|奶茶|餐厅|餐馆|烘焙|面包/.test(t)) return 'cafe';
  if (/待办|todo|任务|清单|备忘/.test(t)) return 'todo';
  if (/记账|账单|支出|收入|expense|预算/.test(t)) return 'ledger';
  return 'generic';
}

function mockSpec(idea: string): BuildSpec {
  const domain = pickDomain(idea);
  const designBase = { style: '现代极简 · 卡片式', primaryColor: '#4f46e5', accentColor: '#f59e0b', tone: '亲切自然' };
  const outOfScope = ['真实支付与订单', '账号登录与权限', '短信 / 邮件通知', '真实后端接口'];

  if (domain === 'cafe') {
    return {
      appName: '社区咖啡店',
      tagline: '好咖啡，慢生活',
      views: [
        {
          id: 'menu',
          title: '今日菜单',
          sections: [
            { name: '招牌推荐', purpose: '展示店内的咖啡与甜点', components: ['条目列表', '添加表单'] },
            { name: '点单说明', purpose: '说明出品时间与定制选项', components: ['说明文案'] },
          ],
        },
        {
          id: 'booking',
          title: '预约到店',
          sections: [
            { name: '预约登记', purpose: '登记到店时间与人数', components: ['条目列表', '添加表单'] },
            { name: '到店须知', purpose: '提示预留时间与联系方式', components: ['说明文案'] },
          ],
        },
        {
          id: 'about',
          title: '关于我们',
          sections: [
            { name: '门店信息', purpose: '营业时间与地址', components: ['条目列表'] },
          ],
        },
      ],
      dataModel: [{ entity: 'Item', fields: [{ name: 'title', type: 'string' }, { name: 'desc', type: 'string' }], seedCount: 3 }],
      design: { ...designBase, primaryColor: '#92400e', style: '温暖手作感' },
      outOfScope,
    };
  }
  if (domain === 'todo') {
    return {
      appName: '待办清单',
      tagline: '今天的事，一件件完成',
      views: [
        {
          id: 'today',
          title: '今日任务',
          sections: [
            { name: '待办列表', purpose: '记录今天要做的事', components: ['条目列表', '添加表单'] },
            { name: '使用提示', purpose: '说明数据保存在本机', components: ['说明文案'] },
          ],
        },
        {
          id: 'later',
          title: '稍后再说',
          sections: [{ name: '收集箱', purpose: '先把想法记下来', components: ['条目列表', '添加表单'] }],
        },
      ],
      dataModel: [{ entity: 'Todo', fields: [{ name: 'title', type: 'string' }, { name: 'desc', type: 'string' }], seedCount: 2 }],
      design: { ...designBase, primaryColor: '#4f46e5' },
      outOfScope,
    };
  }
  if (domain === 'ledger') {
    return {
      appName: '个人记账本',
      tagline: '每一笔都心中有数',
      views: [
        {
          id: 'record',
          title: '记一笔',
          sections: [
            { name: '收支记录', purpose: '快速记下每一笔支出与收入', components: ['条目列表', '添加表单'] },
            { name: '记账提示', purpose: '说明金额与分类写法', components: ['说明文案'] },
          ],
        },
        {
          id: 'stats',
          title: '月度概览',
          sections: [{ name: '本月汇总', purpose: '按条目回顾本月开销', components: ['条目列表', '添加表单'] }],
        },
      ],
      dataModel: [{ entity: 'Entry', fields: [{ name: 'title', type: 'string' }, { name: 'desc', type: 'string' }], seedCount: 2 }],
      design: { ...designBase, primaryColor: '#047857' },
      outOfScope,
    };
  }
  const clean = idea.replace(/[，。,.!！?？；;：:\s]/g, '');
  const appName = (clean.slice(0, 10) || '我的小站').trim();
  return {
    appName,
    tagline: idea.trim().slice(0, 36) || '一句话生成的可交互小站',
    views: [
      {
        id: 'home',
        title: '首页',
        sections: [
          { name: '内容区', purpose: '展示并维护核心条目', components: ['条目列表', '添加表单'] },
          { name: '说明', purpose: '介绍本页用途', components: ['说明文案'] },
        ],
      },
      {
        id: 'more',
        title: '更多',
        sections: [{ name: '扩展区', purpose: '补充更多内容', components: ['条目列表', '添加表单'] }],
      },
    ],
    dataModel: [{ entity: 'Item', fields: [{ name: 'title', type: 'string' }, { name: 'desc', type: 'string' }], seedCount: 2 }],
    design: designBase,
    outOfScope,
  };
}

function mockPlan(spec: BuildSpec): BuildPlan {
  return {
    files: [
      { path: 'public/index.html', role: '前台页面结构：导航、主容器、页脚' },
      { path: 'public/styles.css', role: '设计变量与响应式样式' },
      { path: 'public/app.js', role: 'hash 路由、fetch 读取 /api/data、条目展示与删除' },
      { path: 'public/admin.html', role: '后台管理页面：登录表单 + 内容管理区' },
      { path: 'public/admin.js', role: '后台逻辑：登录态、登录/退出、新增/删除内容' },
      { path: 'server.js', role: 'Express 服务端：静态托管、通用数据接口、后台登录' },
      { path: 'db/schema.sql', role: 'Postgres 建表脚本（每应用独立 schema）' },
    ],
    routing: 'hash',
    stateShape: { 'items:<viewId>': 'Array<{ id: string; title: string; desc: string }>' },
    storeKeys: spec.views.map((v) => `items:${v.id}`),
    domContract: [
      { id: 'nav', purpose: '顶部导航（按视图渲染链接）' },
      { id: 'app', purpose: '视图渲染主容器' },
    ],
    interactions: ['切换视图', '从 /api/data/items 读取条目', '新增条目', '删除条目', '后台登录'],
    apiRoutes: [
      { method: 'GET', path: '/api/health', auth: false, purpose: '健康检查' },
      { method: 'GET', path: '/api/data/:collection', auth: false, purpose: '读取数据' },
      { method: 'POST', path: '/api/data/:collection', auth: true, purpose: '新增数据（需登录）' },
      { method: 'PUT', path: '/api/data/:collection/:id', auth: true, purpose: '修改数据（需登录）' },
      { method: 'DELETE', path: '/api/data/:collection/:id', auth: true, purpose: '删除数据（需登录）' },
      { method: 'POST', path: '/api/auth/login', auth: false, purpose: '后台登录' },
      { method: 'POST', path: '/api/auth/logout', auth: false, purpose: '后台退出' },
      { method: 'GET', path: '/api/auth/me', auth: false, purpose: '当前登录态' },
    ],
  };
}

function mockViews(spec: BuildSpec, idea: string): ViewDef[] {
  const domain = pickDomain(idea);
  return spec.views.map((v, idx) => {
    let seed: Array<{ title: string; desc: string }> = [
      { title: `${spec.appName} · 示例条目 ${idx + 1}`, desc: '点击下方输入框添加，或用右侧按钮删除。' },
    ];
    if (domain === 'cafe') {
      if (idx === 0) {
        seed = [
          { title: '招牌拿铁', desc: '拼配豆 · 顺滑奶香 · ¥28' },
          { title: '手冲耶加雪菲', desc: '花果香 · 清爽尾韵 · ¥35' },
          { title: '黄油可颂', desc: '每日现烤 · ¥18' },
        ];
      } else if (idx === 1) {
        seed = [
          { title: '周六 10:00 · 2 位', desc: '预约人：小林' },
          { title: '周日 15:00 · 4 位', desc: '预约人：阿 May' },
        ];
      } else {
        seed = [
          { title: '营业时间', desc: '周一至周日 08:00 - 20:00' },
          { title: '门店地址', desc: '社区中心街 18 号' },
        ];
      }
    } else if (domain === 'todo') {
      seed =
        idx === 0
          ? [
              { title: '列出今天最重要的三件事', desc: '先做最难的' },
              { title: '回复客户邮件', desc: '下午 3 点前' },
            ]
          : [{ title: '读一本想读的书', desc: '周末再安排' }];
    } else if (domain === 'ledger') {
      seed =
        idx === 0
          ? [
              { title: '午餐 · 轻食', desc: '支出 ¥32' },
              { title: '地铁通勤', desc: '支出 ¥6' },
            ]
          : [{ title: '本月合计', desc: '支出 ¥38 · 收入 ¥0' }];
    }
    return {
      id: v.id,
      title: v.title,
      subtitle: v.sections[0]?.purpose ?? spec.tagline,
      placeholder: `添加到「${v.title}」…`,
      note: v.sections.map((s) => s.name).join(' · ') || spec.tagline,
      seed,
    };
  });
}

function canonicalHtml(spec: BuildSpec): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(spec.appName)}</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <header class="site-header">
    <a class="brand" href="#/">${escHtml(spec.appName)}</a>
    <nav id="nav" class="nav" aria-label="主导航"></nav>
  </header>
  <main id="app" class="container" aria-live="polite"></main>
  <footer class="site-footer">
    <p>© ${new Date().getFullYear()} ${escHtml(spec.appName)} · ${escHtml(spec.tagline)}</p>
  </footer>
  <script src="app.js"></script>
</body>
</html>
`;
}

function canonicalServerJs(spec: BuildSpec): string {
  return `'use strict';
const express = require('express');
const { Pool } = require('pg');
const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'admin';
const SESSION_SECRET = process.env.SESSION_SECRET || 'dev-secret';
const TABLE = 'items';
const COOKIE = 'atoms_admin';

const pool = new Pool({ connectionString: process.env.DATABASE_URL });

function esc(name) {
  if (!/^[a-z_][a-z0-9_]*$/.test(String(name))) return null;
  return '"' + String(name).replace(/"/g, '""') + '"';
}

function sign(value) {
  return crypto.createHmac('sha256', SESSION_SECRET).update(value).digest('hex');
}

function isAdmin(req) {
  const raw = (req.headers.cookie || '').split(';').map(function (s) { return s.trim(); }).find(function (s) { return s.indexOf(COOKIE + '=') === 0; });
  if (!raw) return false;
  const token = decodeURIComponent(raw.slice(COOKIE.length + 1));
  const parts = token.split('.');
  if (parts.length !== 2) return false;
  const expected = sign(parts[0]);
  if (expected.length !== parts[1].length) return false;
  return crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(parts[1]));
}

function requireAdmin(req, res, next) {
  if (!isAdmin(req)) return res.status(401).json({ error: '请先登录后台' });
  next();
}

const app = express();
app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));

app.get('/api/health', function (_req, res) {
  res.json({ ok: true, app: ${JSON.stringify(spec.appName)} });
});

app.get('/api/auth/me', function (req, res) {
  res.json({ loggedIn: isAdmin(req) });
});

app.post('/api/auth/login', function (req, res) {
  const given = String(req.body && req.body.password || '');
  const a = Buffer.from(sign(given));
  const b = Buffer.from(sign(ADMIN_PASSWORD));
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return res.status(401).json({ error: '口令不正确' });
  }
  const payload = Date.now().toString(36) + '-' + crypto.randomBytes(8).toString('hex');
  res.setHeader('Set-Cookie', COOKIE + '=' + encodeURIComponent(payload + '.' + sign(payload)) + '; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400');
  res.json({ ok: true });
});

app.post('/api/auth/logout', function (_req, res) {
  res.setHeader('Set-Cookie', COOKIE + '=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

app.get('/api/data/:collection', async function (req, res) {
  const table = esc(req.params.collection);
  if (!table) return res.status(400).json({ error: '非法集合名' });
  try {
    const limit = Math.min(Number(req.query.limit) || 50, 200);
    const offset = Math.max(Number(req.query.offset) || 0, 0);
    const result = await pool.query('SELECT to_jsonb(t) AS doc FROM ' + table + ' t ORDER BY created_at DESC LIMIT $1 OFFSET $2', [limit, offset]);
    res.json({ data: result.rows.map(function (r) { return r.doc; }) });
  } catch (err) {
    res.status(500).json({ error: '读取失败' });
  }
});

app.post('/api/data/:collection', requireAdmin, async function (req, res) {
  const table = esc(req.params.collection);
  if (!table) return res.status(400).json({ error: '非法集合名' });
  const body = req.body || {};
  try {
    const result = await pool.query('INSERT INTO ' + table + ' (title, description) VALUES ($1, $2) RETURNING to_jsonb(' + table + ') AS doc', [String(body.title || '').slice(0, 200), String(body.description || body.desc || '').slice(0, 500)]);
    res.status(201).json({ data: result.rows[0].doc });
  } catch (err) {
    res.status(500).json({ error: '写入失败' });
  }
});

app.put('/api/data/:collection/:id', requireAdmin, async function (req, res) {
  const table = esc(req.params.collection);
  if (!table) return res.status(400).json({ error: '非法集合名' });
  const body = req.body || {};
  try {
    const result = await pool.query('UPDATE ' + table + ' SET title = COALESCE($1, title), description = COALESCE($2, description), updated_at = now() WHERE id = $3 RETURNING to_jsonb(' + table + ') AS doc', [body.title != null ? String(body.title).slice(0, 200) : null, body.description != null ? String(body.description).slice(0, 500) : (body.desc != null ? String(body.desc).slice(0, 500) : null), req.params.id]);
    if (result.rowCount === 0) return res.status(404).json({ error: '数据不存在' });
    res.json({ data: result.rows[0].doc });
  } catch (err) {
    res.status(500).json({ error: '更新失败' });
  }
});

app.delete('/api/data/:collection/:id', requireAdmin, async function (req, res) {
  const table = esc(req.params.collection);
  if (!table) return res.status(400).json({ error: '非法集合名' });
  try {
    await pool.query('DELETE FROM ' + table + ' WHERE id = $1', [req.params.id]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: '删除失败' });
  }
});

app.get('/admin', function (_req, res) {
  const file = path.join(__dirname, 'public', 'admin.html');
  if (fs.existsSync(file)) return res.sendFile(file);
  res.send('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>后台</title></head><body><h1>后台管理</h1><p>请访问 /admin.html</p></body></html>');
});

app.listen(PORT, '0.0.0.0', function () {
  console.log('app listening on ' + PORT);
});
`;
}

function canonicalAdminHtml(spec: BuildSpec): string {
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(spec.appName)} · 后台管理</title>
  <link rel="stylesheet" href="styles.css" />
</head>
<body>
  <header class="site-header">
    <span class="brand">${escHtml(spec.appName)} · 后台</span>
    <nav class="nav"><a class="nav-link" href="/">返回前台</a></nav>
  </header>
  <main class="container">
    <section id="login-panel" class="panel">
      <h2>管理员登录</h2>
      <p class="muted">请输入本应用的管理员口令（部署时由平台注入，不写在前端代码里）。</p>
      <form id="login-form" class="add-form">
        <input id="login-password" type="password" placeholder="管理员口令" required />
        <button type="submit" class="btn-primary">登录</button>
      </form>
      <p id="login-msg" class="muted"></p>
    </section>
    <section id="admin-panel" class="panel" hidden>
      <h2>内容管理</h2>
      <form id="admin-form" class="add-form">
        <input id="admin-title" maxlength="60" placeholder="标题" required />
        <input id="admin-desc" maxlength="120" placeholder="说明（可选）" />
        <button type="submit" class="btn-primary">新增内容</button>
      </form>
      <ul id="admin-list" class="item-list"></ul>
      <button id="logout-btn" type="button" class="btn-ghost">退出登录</button>
    </section>
  </main>
  <script src="admin.js"></script>
</body>
</html>
`;
}

function canonicalAdminJs(): string {
  return `(function () {
  'use strict';
  var loginPanel = document.getElementById('login-panel');
  var adminPanel = document.getElementById('admin-panel');
  var loginForm = document.getElementById('login-form');
  var adminForm = document.getElementById('admin-form');
  var listEl = document.getElementById('admin-list');
  var msgEl = document.getElementById('login-msg');

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      if (c === '&') return '&amp;';
      if (c === '<') return '&lt;';
      if (c === '>') return '&gt;';
      if (c === '"') return '&quot;';
      return '&#39;';
    });
  }

  function api(url, options) {
    return fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, options || {})).then(function (r) {
      return r.json().then(function (data) { return { ok: r.ok, data: data }; });
    });
  }

  function renderList(items) {
    var html = '';
    if (!items.length) html = '<li class="empty">还没有内容，添加第一条吧。</li>';
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      html += '<li class="item"><div class="item-main"><strong>' + esc(it.title) + '</strong><span>' + esc(it.description || it.desc || '') + '</span></div>';
      html += '<button type="button" class="btn-ghost" data-del="' + esc(it.id) + '">删除</button></li>';
    }
    listEl.innerHTML = html;
    var buttons = listEl.querySelectorAll('[data-del]');
    for (var b = 0; b < buttons.length; b++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          api('/api/data/items/' + encodeURIComponent(btn.getAttribute('data-del')), { method: 'DELETE' }).then(loadList);
        });
      })(buttons[b]);
    }
  }

  function loadList() {
    return api('/api/data/items?limit=100').then(function (res) {
      renderList(res.ok && res.data && Array.isArray(res.data.data) ? res.data.data : []);
    });
  }

  function showLoggedIn() {
    loginPanel.hidden = true;
    adminPanel.hidden = false;
    loadList();
  }

  function boot() {
    api('/api/auth/me').then(function (res) {
      if (res.ok && res.data && res.data.loggedIn) showLoggedIn();
      else { loginPanel.hidden = false; adminPanel.hidden = true; }
    }).catch(function () {});
  }

  loginForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var password = document.getElementById('login-password').value;
    api('/api/auth/login', { method: 'POST', body: JSON.stringify({ password: password }) }).then(function (res) {
      if (res.ok) { msgEl.textContent = ''; showLoggedIn(); }
      else msgEl.textContent = (res.data && res.data.error) || '登录失败';
    });
  });

  adminForm.addEventListener('submit', function (event) {
    event.preventDefault();
    var titleEl = document.getElementById('admin-title');
    var descEl = document.getElementById('admin-desc');
    if (!titleEl.value.trim()) return;
    api('/api/data/items', { method: 'POST', body: JSON.stringify({ title: titleEl.value.trim(), desc: descEl.value.trim() }) }).then(function (res) {
      if (res.ok) { titleEl.value = ''; descEl.value = ''; loadList(); }
      else msgEl.textContent = (res.data && res.data.error) || '新增失败';
    });
  });

  document.getElementById('logout-btn').addEventListener('click', function () {
    api('/api/auth/logout', { method: 'POST' }).then(function () { loginPanel.hidden = false; adminPanel.hidden = true; });
  });

  boot();
})();
`;
}

function canonicalSchemaSql(): string {
  // 注意：desc 是 PostgreSQL 保留字（ORDER BY ... DESC），列名必须用 description
  return `CREATE TABLE IF NOT EXISTS items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
`;
}

function canonicalCss(spec: BuildSpec): string {
  const primary = /^#[0-9a-fA-F]{3,8}$/.test(spec.design.primaryColor) ? spec.design.primaryColor : '#4f46e5';
  const accent = /^#[0-9a-fA-F]{3,8}$/.test(spec.design.accentColor) ? spec.design.accentColor : '#f59e0b';
  return `:root {
  --primary: ${primary};
  --accent: ${accent};
  --primary-soft: color-mix(in srgb, var(--primary) 12%, #ffffff);
  --bg: #f8fafc;
  --card: #ffffff;
  --text: #0f172a;
  --muted: #64748b;
  --border: #e2e8f0;
  --radius: 14px;
  --shadow: 0 10px 30px rgba(15, 23, 42, 0.06);
}
* { box-sizing: border-box; }
html, body { margin: 0; padding: 0; }
body { font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; background: var(--bg); color: var(--text); line-height: 1.6; }
a { color: inherit; text-decoration: none; }
.site-header { position: sticky; top: 0; z-index: 10; display: flex; align-items: center; justify-content: space-between; gap: 16px; padding: 14px 24px; background: rgba(255, 255, 255, 0.92); backdrop-filter: blur(8px); border-bottom: 1px solid var(--border); }
.brand { font-weight: 700; font-size: 18px; color: var(--primary); }
.nav { display: flex; gap: 8px; flex-wrap: wrap; }
.nav-link { padding: 6px 12px; border-radius: 999px; font-size: 14px; color: var(--muted); }
.nav-link:hover { background: var(--primary-soft); color: var(--primary); }
.nav-link.active { background: var(--primary); color: #ffffff; }
.container { width: 100%; max-width: 960px; margin: 0 auto; padding: 24px 20px 48px; }
.hero { padding: 28px 0 8px; }
.hero h1 { margin: 0 0 8px; font-size: 30px; line-height: 1.25; }
.hero p { margin: 0; color: var(--muted); }
.panel { margin-top: 20px; padding: 20px; background: var(--card); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: var(--shadow); }
.panel h2 { margin: 0 0 12px; font-size: 18px; }
.muted { color: var(--muted); font-size: 14px; }
.item-list { list-style: none; margin: 0 0 16px; padding: 0; display: grid; gap: 10px; }
.item { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 12px 14px; border: 1px solid var(--border); border-radius: 10px; }
.item-main { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
.item-main strong { word-break: break-word; }
.item-main span { color: var(--muted); font-size: 13px; word-break: break-word; }
.empty { padding: 16px; border: 1px dashed var(--border); border-radius: 10px; color: var(--muted); text-align: center; list-style: none; }
.add-form { display: grid; grid-template-columns: 1fr 1fr auto; gap: 10px; }
.add-form input { width: 100%; padding: 10px 12px; border: 1px solid var(--border); border-radius: 10px; font-size: 14px; background: #ffffff; color: var(--text); }
.add-form input:focus { outline: 2px solid var(--primary); outline-offset: 1px; border-color: transparent; }
.btn-primary { padding: 10px 16px; border: none; border-radius: 10px; background: var(--primary); color: #ffffff; font-size: 14px; font-weight: 600; cursor: pointer; }
.btn-primary:hover { filter: brightness(1.08); }
.btn-ghost { padding: 5px 10px; border: 1px solid var(--border); border-radius: 8px; background: #ffffff; color: var(--muted); font-size: 12px; cursor: pointer; }
.btn-ghost:hover { color: #b91c1c; border-color: #fecaca; background: #fef2f2; }
.site-footer { padding: 20px; text-align: center; color: var(--muted); font-size: 13px; border-top: 1px solid var(--border); }
.update-note { margin-top: 20px; padding: 16px 20px; border-radius: var(--radius); background: var(--primary-soft); border: 1px solid var(--border); }
.update-note h2 { margin: 0 0 6px; font-size: 16px; }
.price-grid { display: grid; grid-template-columns: repeat(2, 1fr); gap: 14px; }
.price-card { padding: 16px; border: 1px solid var(--border); border-radius: 12px; text-align: center; }
.price { font-size: 26px; font-weight: 700; color: var(--primary); margin: 8px 0; }
@media (max-width: 720px) {
  .add-form { grid-template-columns: 1fr; }
  .price-grid { grid-template-columns: 1fr; }
  .hero h1 { font-size: 24px; }
  .site-header { flex-direction: column; align-items: flex-start; }
}
`;
}

function canonicalJs(spec: BuildSpec, views: ViewDef[]): string {
  const viewsJson = JSON.stringify(
    views.map((v) => ({ id: v.id, title: v.title, subtitle: v.subtitle, placeholder: v.placeholder, note: v.note })),
  ).replace(/</g, '\\u003c');
  const js = `(function () {
  'use strict';
  var VIEWS = __VIEWS__;
  var appEl = document.getElementById('app');
  var navEl = document.getElementById('nav');
  var cached = [];

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      if (c === '&') return '&amp;';
      if (c === '<') return '&lt;';
      if (c === '>') return '&gt;';
      if (c === '"') return '&quot;';
      return '&#39;';
    });
  }

  function currentView() {
    var id = (window.location.hash || '').replace(/^#\\/?/, '');
    for (var i = 0; i < VIEWS.length; i++) { if (VIEWS[i].id === id) return VIEWS[i]; }
    return VIEWS[0];
  }

  function api(url, options) {
    return fetch(url, Object.assign({ credentials: 'same-origin', headers: { 'Content-Type': 'application/json' } }, options || {})).then(function (r) {
      return r.json().then(function (data) { return { ok: r.ok, data: data }; });
    });
  }

  function renderNav(active) {
    var html = '';
    for (var i = 0; i < VIEWS.length; i++) {
      var v = VIEWS[i];
      html += '<a class="nav-link' + (v.id === active.id ? ' active' : '') + '" href="#/' + esc(v.id) + '">' + esc(v.title) + '</a>';
    }
    navEl.innerHTML = html;
  }

  function draw(view) {
    var html = '<section class="hero"><h1>' + esc(view.title) + '</h1><p>' + esc(view.subtitle) + '</p></section>';
    html += '<section class="panel"><h2>内容列表</h2><ul class="item-list">';
    if (!cached.length) html += '<li class="empty">还没有内容，去后台 /admin 登录后添加第一条吧。</li>';
    for (var i = 0; i < cached.length; i++) {
      var it = cached[i] || {};
      html += '<li class="item"><div class="item-main"><strong>' + esc(it.title) + '</strong><span>' + esc(it.description || it.desc || '') + '</span></div>';
      html += '<button type="button" class="btn-ghost" data-remove="' + esc(it.id) + '">删除</button></li>';
    }
    html += '</ul><p class="muted">新增与删除请在管理后台完成（<a href="/admin">/admin</a>）。数据由本应用的 Express 服务端持久化到 Postgres。</p></section>';
    html += '<section class="panel"><h2>' + esc(view.note) + '</h2>';
    html += '<p class="muted">数据保存在本应用的 Postgres 数据库中，刷新页面或换设备都不会丢失。</p></section>';
    appEl.innerHTML = html;

    var buttons = appEl.querySelectorAll('[data-remove]');
    for (var b = 0; b < buttons.length; b++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          api('/api/data/items/' + encodeURIComponent(btn.getAttribute('data-remove')), { method: 'DELETE' }).then(function (res) {
            if (!res.ok) return;
            load(view);
          });
        });
      })(buttons[b]);
    }
  }

  function load(view) {
    return api('/api/data/items?limit=100').then(function (res) {
      cached = res.ok && res.data && Array.isArray(res.data.data) ? res.data.data : [];
      draw(view);
    }).catch(function () {
      cached = [];
      draw(view);
    });
  }

  function render() {
    var view = currentView();
    renderNav(view);
    load(view);
  }

  window.addEventListener('hashchange', render);
  render();
})();
`;
  return js.replace('__VIEWS__', viewsJson);
}

function pickAffect(instruction: string): Array<'html' | 'css' | 'js' | 'admin_html' | 'admin_js' | 'server' | 'sql'> {
  const onlyColor = /颜色|主色|配色|主题色|色调/.test(instruction) && !/区块|板块|价格|表单|标题|文案|文字|faq|功能|按钮|接口|后端|表/i.test(instruction);
  if (onlyColor) return ['css'];
  if (/接口|后端|路由|server|鉴权|登录|权限|数据库|表结构|字段/i.test(instruction)) {
    return ['server', 'sql'];
  }
  if (/后台|管理|cms|admin/i.test(instruction) && !/前台/i.test(instruction)) {
    return /样式|颜色|布局/.test(instruction) ? ['css', 'admin_html'] : ['admin_html', 'admin_js'];
  }
  if (/区块|板块|价格|定价|faq|文案|标题|说明|页脚|头部/i.test(instruction) && !/功能|交互|表单/i.test(instruction)) {
    return ['html', 'css'];
  }
  return ['html', 'css', 'js'];
}

function applyHtmlInstruction(html: string, instruction: string): string {
  let out = html;
  if (/价格|定价|price/i.test(instruction) && !out.includes('id="price"')) {
    const price =
      '\n  <section id="price" class="container"><div class="panel"><h2>价格方案</h2><div class="price-grid">' +
      '<div class="price-card"><h3>基础版</h3><p class="price">¥0</p><p class="muted">适合尝鲜体验</p></div>' +
      '<div class="price-card"><h3>进阶版</h3><p class="price">¥39/月</p><p class="muted">更多空间与优先支持</p></div>' +
      '</div></div></section>\n';
    out = out.includes('</body>') ? out.replace('</body>', () => price + '</body>') : out + price;
  }
  const note =
    '\n  <section class="update-note container" aria-label="更新说明">\n    <h2>本次更新</h2>\n    <p>' +
    escHtml(instruction.slice(0, 120)) +
    '</p>\n  </section>\n';
  if (out.includes('</footer>')) out = out.replace('</footer>', () => '</footer>' + note);
  else if (out.includes('</body>')) out = out.replace('</body>', () => note + '</body>');
  else out += note;
  return out;
}

function applyCssInstruction(css: string, instruction: string): string {
  const map: Array<[RegExp, string]> = [
    [/墨绿|深绿|绿色|绿/, '#047857'],
    [/蓝/, '#1d4ed8'],
    [/紫/, '#6d28d9'],
    [/红/, '#b91c1c'],
    [/橙/, '#c2410c'],
    [/黑/, '#111827'],
    [/粉/, '#be185d'],
    [/青/, '#0f766e'],
  ];
  let primary: string | null = null;
  for (const [re, hex] of map) {
    if (re.test(instruction)) {
      primary = hex;
      break;
    }
  }
  if (!primary) return css;
  return css.replace(/--primary:\s*#[0-9a-fA-F]{3,8};/, `--primary: ${primary};`);
}

function mockHtml(req: LLMRequest): string {
  const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) return applyHtmlInstruction(existing, instruction);
  return canonicalHtml(spec);
}

function mockCss(req: LLMRequest): string {
  const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) return applyCssInstruction(existing, instruction);
  return canonicalCss(spec);
}

function mockJs(req: LLMRequest): string {
  const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
  const idea = typeof req.payload?.idea === 'string' ? req.payload.idea : '';
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) {
    return existing + `\n// 迭代更新：${instruction.replace(/[\r\n]+/g, ' ').slice(0, 80)}\n`;
  }
  return canonicalJs(spec, mockViews(spec, idea));
}

function mockServer(req: LLMRequest): string {
  const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) {
    const extra = /评论|comment/i.test(instruction)
      ? `\n// 迭代：根据指令 ${JSON.stringify(instruction.slice(0, 60))} 增加业务接口\n`
      : '';
    return existing + `\n// 迭代更新：${instruction.replace(/[\r\n]+/g, ' ').slice(0, 80)}\n` + (extra ? extra : '');
  }
  return canonicalServerJs(spec);
}

function mockSql(req: LLMRequest): string {
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) {
    return existing + `\n-- 迭代更新：${instruction.replace(/[\r\n]+/g, ' ').slice(0, 80)}\n`;
  }
  return canonicalSchemaSql();
}

function mockAdminHtml(req: LLMRequest): string {
  const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) {
    return existing + `\n<!-- 迭代更新：${instruction.replace(/[\r\n]+/g, ' ').slice(0, 80)} -->\n`;
  }
  return canonicalAdminHtml(spec);
}

function mockAdminJs(req: LLMRequest): string {
  const existing = typeof req.payload?.existing === 'string' ? req.payload.existing : null;
  const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
  if (existing) {
    return existing + `\n// 迭代更新：${instruction.replace(/[\r\n]+/g, ' ').slice(0, 80)}\n`;
  }
  return canonicalAdminJs();
}

export class MockProvider implements LLMProvider {
  readonly keySource = 'byok' as const;

  constructor(public readonly model: string) {}

  async *stream(req: LLMRequest): AsyncIterable<LLMChunk> {
    let out = '';
    switch (req.stage) {
      case 'spec': {
        const idea = typeof req.payload?.idea === 'string' ? req.payload.idea : '';
        out = JSON.stringify(mockSpec(idea), null, 2);
        break;
      }
      case 'plan': {
        const spec = (req.payload?.spec as BuildSpec | undefined) ?? mockSpec('');
        out = JSON.stringify(mockPlan(spec), null, 2);
        break;
      }
      case 'html':
        out = mockHtml(req);
        break;
      case 'css':
        out = mockCss(req);
        break;
      case 'js':
        out = mockJs(req);
        break;
      case 'admin_html':
        out = mockAdminHtml(req);
        break;
      case 'admin_js':
        out = mockAdminJs(req);
        break;
      case 'server':
        out = mockServer(req);
        break;
      case 'sql':
        out = mockSql(req);
        break;
      case 'iterate': {
        const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
        out = JSON.stringify({
          changeSummary: `已按指令更新：${instruction.replace(/\s+/g, ' ').slice(0, 60)}`,
          affect: pickAffect(instruction),
        });
        break;
      }
      case 'repair': {
        const file = typeof req.payload?.file === 'string' ? req.payload.file : 'public/index.html';
        const cleanReq: LLMRequest = { ...req, payload: { ...(req.payload ?? {}), existing: undefined, instruction: undefined } };
        if (file === 'public/index.html') out = mockHtml(cleanReq);
        else if (file === 'public/styles.css') out = mockCss(cleanReq);
        else if (file === 'public/app.js') out = mockJs(cleanReq);
        else if (file === 'public/admin.html') out = mockAdminHtml(cleanReq);
        else if (file === 'public/admin.js') out = mockAdminJs(cleanReq);
        else if (file === 'server.js') out = mockServer(cleanReq);
        else out = mockSql(cleanReq);
        break;
      }
      default:
        out = '';
    }

    const chunkSize = 180;
    for (let i = 0; i < out.length; i += chunkSize) {
      yield { text: out.slice(i, i + chunkSize) };
    }
    yield { usage: { prompt: 120, completion: Math.max(20, Math.round(out.length / 3)) } };
  }
}
