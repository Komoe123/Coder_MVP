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

/** 全栈生成物的前台文件路径（旧版本的三文件命名也做兼容读取） */
export function pickFrontFiles(files: Record<string, string>): {
  html: string;
  css: string;
  js: string;
} {
  return {
    html: files['public/index.html'] ?? files['index.html'] ?? '',
    css: files['public/styles.css'] ?? files['styles.css'] ?? '',
    js: files['public/app.js'] ?? files['app.js'] ?? '',
  };
}

/** 把前台三文件拼成可放进 iframe srcDoc 的单个 HTML（内联样式 / 脚本 + 内存版 appStore） */
export function buildPreviewDoc(files: Record<string, string>): string {
  const front = pickFrontFiles(files);
  let html =
    front.html ||
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"></head><body><div id="app"></div></body></html>';
  const css = front.css;
  const js = front.js;
  html = stripLocalRefs(html);

  const headInject = `<style>\n${css}\n</style>`;
  const bodyInject = `<script>\n${PREVIEW_STORE_RUNTIME}\n</script>\n<script>\n${js.replace(/<\/script>/gi, '<\\/script>')}\n</script>`;

  if (/<\/head>/i.test(html)) html = html.replace(/<\/head>/i, () => `${headInject}\n</head>`);
  else html = headInject + html;
  if (/<\/body>/i.test(html)) html = html.replace(/<\/body>/i, () => `${bodyInject}\n</body>`);
  else html += bodyInject;
  return html;
}

/** 前端本地打包导出 ZIP：按生成物文件白名单打包（绝不带设置 / Key） */
export async function downloadZip(title: string, versionNo: number, files: Record<string, string>): Promise<void> {
  const zip = new JSZip();
  const paths = [
    'server.js',
    'public/index.html',
    'public/styles.css',
    'public/app.js',
    'public/admin.html',
    'public/admin.js',
    'db/schema.sql',
  ];
  for (const p of paths) {
    zip.file(p, files[p] ?? '');
  }
  zip.file(
    'README.md',
    `# ${title}\n\n由 Atoms Builder 导出 · 版本 v${versionNo} · ${new Date().toISOString()}\n\n## 本地运行\n\n这是一个 Node.js + Express 全栈应用：\n\n\`\`\`bash\nnpm install express pg\nexport DATABASE_URL=postgres://user:pass@localhost:5432/mydb\npsql "$DATABASE_URL" -f db/schema.sql\nexport ADMIN_PASSWORD=change-me\nPORT=3000 node server.js\n\`\`\`\n\n访问 http://localhost:3000/ 看前台，http://localhost:3000/admin 进后台。\n`,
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
