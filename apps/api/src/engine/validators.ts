import vm from 'node:vm';

export interface ValidationIssue {
  file: string;
  message: string;
}

const REQUIRED_FILES = ['index.html', 'styles.css', 'app.js'] as const;
const MAX_FILE_BYTES = 150 * 1024;

export function validateFiles(files: Record<string, string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const f of REQUIRED_FILES) {
    const content = files[f];
    if (typeof content !== 'string' || content.trim().length === 0) {
      issues.push({ file: f, message: `缺少或为空：${f}` });
      continue;
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      issues.push({ file: f, message: `${f} 超过大小上限（150KB）` });
    }
  }

  const html = files['index.html'];
  if (typeof html === 'string' && html.trim()) {
    if (!/id=["']app["']/.test(html)) issues.push({ file: 'index.html', message: '缺少主容器 id="app"' });
    if (!/<script[^>]+src=["'][^"']*app\.js["']/i.test(html)) {
      issues.push({ file: 'index.html', message: '缺少 <script src="app.js"></script> 引用' });
    }
    if (!/<link[^>]+href=["'][^"']*styles\.css["']/i.test(html)) {
      issues.push({ file: 'index.html', message: '缺少 styles.css 引用' });
    }
  }

  const css = files['styles.css'];
  if (typeof css === 'string' && css.trim()) {
    const opens = (css.match(/{/g) ?? []).length;
    const closes = (css.match(/}/g) ?? []).length;
    if (opens !== closes) {
      issues.push({ file: 'styles.css', message: `花括号不配对（{ ${opens} 个 vs } ${closes} 个）` });
    }
  }

  const js = files['app.js'];
  if (typeof js === 'string' && js.trim()) {
    try {
      // 仅编译不执行：捕获语法错误（普通脚本，不允许 import/export）
      new vm.Script(js, { filename: 'app.js' });
    } catch (err) {
      issues.push({
        file: 'app.js',
        message: `语法错误：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    if (/\bimport\s+[\w{*]|^\s*export\s+/m.test(js)) {
      issues.push({ file: 'app.js', message: '不能使用 import/export（运行环境是普通浏览器脚本）' });
    }
  }

  return issues;
}
