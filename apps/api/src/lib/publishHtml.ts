/**
 * 发布页 / 预览的 HTML 拼装：
 * - 把 styles.css 与 app.js 内联进单个 HTML（发布页 /p/:slug 一次响应即可运行，不暴露额外静态路径）；
 * - 注入 appStore 运行时（发布环境：localStorage + 内存兜底；沙箱 opaque origin 下 localStorage 抛错也能用内存）；
 * - 替换时用函数形式，避免文件内容里的 `$` 被 String.replace 当成替换模式。
 */

export const PUBLISH_CSP = [
  'sandbox allow-scripts allow-forms allow-modals allow-popups',
  "default-src 'none'",
  "style-src 'unsafe-inline'",
  "script-src 'unsafe-inline'",
  'img-src https: data: blob:',
  'font-src https: data:',
  'connect-src https:',
].join('; ');

export const PUBLISHED_STORE_RUNTIME = `(function(){
  var mem = {};
  var prefix = 'atoms.app.';
  window.appStore = {
    get: function(k, d){
      try { var raw = window.localStorage.getItem(prefix + k); if (raw !== null) return JSON.parse(raw); } catch (e) {}
      return Object.prototype.hasOwnProperty.call(mem, k) ? mem[k] : d;
    },
    set: function(k, v){
      mem[k] = v;
      try { window.localStorage.setItem(prefix + k, JSON.stringify(v)); } catch (e) {}
    },
    remove: function(k){
      delete mem[k];
      try { window.localStorage.removeItem(prefix + k); } catch (e) {}
    }
  };
})();`;

function stripLocalRefs(html: string): string {
  return html
    .replace(/<link[^>]*href=["']\.?\/?styles\.css["'][^>]*>/gi, '')
    .replace(/<script[^>]*src=["']\.?\/?app\.js["'][^>]*>\s*<\/script>/gi, '');
}

export function buildPublishedHtml(files: Record<string, string>): string {
  let html =
    files['public/index.html'] ??
    files['index.html'] ??
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>';
  const css = files['public/styles.css'] ?? files['styles.css'] ?? '';
  const js = files['public/app.js'] ?? files['app.js'] ?? '';
  html = stripLocalRefs(html);

  const headInject = `<style>\n${css}\n</style>`;
  const bodyInject = `<script>\n${PUBLISHED_STORE_RUNTIME}\n</script>\n<script>\n${js.replace(/<\/script>/gi, '<\\/script>')}\n</script>`;

  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => `${headInject}\n</head>`);
  else html = headInject + html;
  if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, () => `${bodyInject}\n</body>`);
  else html += bodyInject;
  return html;
}

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (c) => {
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
