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
      { path: 'index.html', role: '页面结构：导航、主容器、页脚' },
      { path: 'styles.css', role: '设计变量与响应式样式' },
      { path: 'app.js', role: 'hash 路由、appStore 读写、条目增删交互' },
    ],
    routing: 'hash',
    stateShape: { 'items:<viewId>': 'Array<{ title: string; desc: string }>' },
    storeKeys: spec.views.map((v) => `items:${v.id}`),
    domContract: [
      { id: 'nav', purpose: '顶部导航（按视图渲染链接）' },
      { id: 'app', purpose: '视图渲染主容器' },
    ],
    interactions: ['切换视图', '添加条目', '删除条目'],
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
    views.map((v) => ({ id: v.id, title: v.title, subtitle: v.subtitle, placeholder: v.placeholder, note: v.note, seed: v.seed })),
  ).replace(/</g, '\\u003c');
  const js = `(function () {
  'use strict';
  var fallbackMem = {};
  var store = window.appStore;
  if (!store) {
    store = {
      get: function (key, def) {
        try {
          var raw = window.localStorage.getItem('atoms.app.' + key);
          if (raw) return JSON.parse(raw);
        } catch (e) {}
        return Object.prototype.hasOwnProperty.call(fallbackMem, key) ? fallbackMem[key] : def;
      },
      set: function (key, value) {
        fallbackMem[key] = value;
        try { window.localStorage.setItem('atoms.app.' + key, JSON.stringify(value)); } catch (e) {}
      },
      remove: function (key) {
        delete fallbackMem[key];
        try { window.localStorage.removeItem('atoms.app.' + key); } catch (e) {}
      }
    };
  }

  var VIEWS = __VIEWS__;
  var appEl = document.getElementById('app');
  var navEl = document.getElementById('nav');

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

  function loadItems(view) {
    var items = store.get('items:' + view.id, view.seed);
    return Array.isArray(items) ? items : view.seed;
  }

  function renderNav(active) {
    var html = '';
    for (var i = 0; i < VIEWS.length; i++) {
      var v = VIEWS[i];
      html += '<a class="nav-link' + (v.id === active.id ? ' active' : '') + '" href="#/' + esc(v.id) + '">' + esc(v.title) + '</a>';
    }
    navEl.innerHTML = html;
  }

  function render() {
    var view = currentView();
    renderNav(view);
    var items = loadItems(view);
    var html = '<section class="hero"><h1>' + esc(view.title) + '</h1><p>' + esc(view.subtitle) + '</p></section>';
    html += '<section class="panel"><h2>内容列表</h2><ul class="item-list">';
    if (!items.length) html += '<li class="empty">还没有内容，添加第一条吧。</li>';
    for (var i = 0; i < items.length; i++) {
      var it = items[i] || {};
      html += '<li class="item"><div class="item-main"><strong>' + esc(it.title) + '</strong><span>' + esc(it.desc || '') + '</span></div>';
      html += '<button type="button" class="btn-ghost" data-remove="' + i + '">删除</button></li>';
    }
    html += '</ul><form id="add-form" class="add-form">';
    html += '<input id="add-title" maxlength="40" placeholder="' + esc(view.placeholder) + '" required />';
    html += '<input id="add-desc" maxlength="80" placeholder="补充说明（可选）" />';
    html += '<button type="submit" class="btn-primary">添加</button></form></section>';
    html += '<section class="panel"><h2>' + esc(view.note) + '</h2>';
    html += '<p class="muted">数据保存在浏览器本机（appStore），刷新页面不会丢失。</p></section>';
    appEl.innerHTML = html;

    var form = document.getElementById('add-form');
    form.addEventListener('submit', function (event) {
      event.preventDefault();
      var titleEl = document.getElementById('add-title');
      var descEl = document.getElementById('add-desc');
      var title = titleEl ? titleEl.value.trim() : '';
      var desc = descEl ? descEl.value.trim() : '';
      if (!title) return;
      var list = loadItems(view).slice();
      list.push({ title: title, desc: desc });
      store.set('items:' + view.id, list);
      render();
    });

    var buttons = appEl.querySelectorAll('[data-remove]');
    for (var b = 0; b < buttons.length; b++) {
      (function (btn) {
        btn.addEventListener('click', function () {
          var idx = parseInt(btn.getAttribute('data-remove') || '', 10);
          var list = loadItems(view).slice();
          if (idx >= 0 && idx < list.length) {
            list.splice(idx, 1);
            store.set('items:' + view.id, list);
            render();
          }
        });
      })(buttons[b]);
    }
  }

  window.addEventListener('hashchange', render);
  render();
})();
`;
  return js.replace('__VIEWS__', viewsJson);
}

function pickAffect(instruction: string): Array<'html' | 'css' | 'js'> {
  const onlyColor = /颜色|主色|配色|主题色|色调/.test(instruction) && !/区块|板块|价格|表单|标题|文案|文字|faq|功能|按钮/i.test(instruction);
  if (onlyColor) return ['css'];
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
      case 'iterate': {
        const instruction = typeof req.payload?.instruction === 'string' ? req.payload.instruction : '';
        out = JSON.stringify({
          changeSummary: `已按指令更新：${instruction.replace(/\s+/g, ' ').slice(0, 60)}`,
          affect: pickAffect(instruction),
        });
        break;
      }
      case 'repair': {
        const file = typeof req.payload?.file === 'string' ? req.payload.file : 'index.html';
        const cleanReq: LLMRequest = { ...req, payload: { ...(req.payload ?? {}), existing: undefined, instruction: undefined } };
        if (file === 'index.html') out = mockHtml(cleanReq);
        else if (file === 'styles.css') out = mockCss(cleanReq);
        else out = mockJs(cleanReq);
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
