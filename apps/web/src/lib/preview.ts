import JSZip from 'jszip';

/** 预览沙箱里的 appStore：纯内存（iframe 是 opaque origin，直接用 localStorage 会抛 SecurityError） */
export const PREVIEW_STORE_RUNTIME = `(function(){
  var mem = {};
  window.appStore = {
    get: function(k, d){
      try { if (Object.prototype.hasOwnProperty.call(mem, k)) return JSON.parse(JSON.stringify(mem[k])); } catch (e) {}
      return d;
    },
    set: function(k, v){ mem[k] = v; },
    remove: function(k){ delete mem[k]; }
  };
})();`;

function stripLocalRefs(html: string): string {
  return html
    .replace(/<link[^>]*href=["']\.?\/?styles\.css["'][^>]*>/gi, '')
    .replace(/<script[^>]*src=["']\.?\/?app\.js["'][^>]*>\s*<\/script>/gi, '');
}

/** 把三文件拼成可放进 iframe srcDoc 的单个 HTML（内联样式 / 脚本 + 内存版 appStore） */
export function buildPreviewDoc(files: Record<string, string>): string {
  let html =
    files['index.html'] ??
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>';
  const css = files['styles.css'] ?? '';
  const js = files['app.js'] ?? '';
  html = stripLocalRefs(html);

  const headInject = `<style>\n${css}\n</style>`;
  const bodyInject = `<script>\n${PREVIEW_STORE_RUNTIME}\n</script>\n<script>\n${js.replace(/<\/script>/gi, '<\\/script>')}\n</script>`;

  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => `${headInject}\n</head>`);
  else html = headInject + html;
  if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, () => `${bodyInject}\n</body>`);
  else html += bodyInject;
  return html;
}

/** 前端本地打包导出 ZIP：只含三文件 + README（白名单，绝不带设置 / Key） */
export async function downloadZip(title: string, versionNo: number, files: Record<string, string>): Promise<void> {
  const zip = new JSZip();
  zip.file('index.html', files['index.html'] ?? '');
  zip.file('styles.css', files['styles.css'] ?? '');
  zip.file('app.js', files['app.js'] ?? '');
  zip.file(
    'README.md',
    `# ${title}\n\n由 Atoms Builder 导出 · 版本 v${versionNo} · ${new Date().toISOString()}\n\n## 本地运行\n\n解压后直接用浏览器打开 index.html 即可（纯静态，无构建步骤）。\n`,
  );
  const blob = await zip.generateAsync({ type: 'blob' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${title.replace(/[\\/:*?"<>|\s]+/g, '-').slice(0, 40) || 'app'}-v${versionNo}.zip`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}
