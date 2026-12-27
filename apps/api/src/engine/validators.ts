import vm from 'node:vm';
import { APP_FILES } from '@atoms/shared';

export interface ValidationIssue {
  file: string;
  message: string;
}

const MAX_FILE_BYTES = 200 * 1024;
const ALLOWED_EXTS = ['.html', '.css', '.js', '.sql', '.json', '.md'];

/** 校验生成文件路径：必须是 APP_FILES 之一（固定全栈文件集合），禁止目录穿越与绝对路径 */
export function isAllowedFilePath(path: string): boolean {
  if (typeof path !== 'string' || path.length === 0 || path.length > 120) return false;
  if (path.includes('..') || path.startsWith('/') || path.includes('\\')) return false;
  if (!ALLOWED_EXTS.some((ext) => path.toLowerCase().endsWith(ext))) return false;
  return (APP_FILES as readonly string[]).includes(path);
}

/**
 * 判断前台脚本是否存在「以 POST/PUT/DELETE 调用 /api/data/...」的同一次调用。
 * 做法：定位每处 /api/data/，向前找最近的 '(' 并配对到 ')'，只检查该调用参数文本，
 * 因此 fetch('/api/public/reservations', { method: 'POST' }) 不会因为脚本别处有 GET /api/data 而被误报。
 */
function hasWriteCallToDataApi(js: string): boolean {
  const WRITE_METHOD = /method\s*:\s*['"`](POST|PUT|DELETE)['"`]|^\s*\(\s*['"`](POST|PUT|DELETE)['"`]/i;
  let pos = js.indexOf('/api/data/');
  while (pos !== -1) {
    let open = -1;
    for (let k = pos; k >= Math.max(0, pos - 200); k--) {
      const ch = js[k];
      if (ch === '(') {
        open = k;
        break;
      }
      if (ch === ';' || ch === '{' || ch === '}' || ch === '\n') break;
    }
    if (open !== -1) {
      let depth = 0;
      let end = js.length;
      for (let k = open; k < js.length && k < open + 1500; k++) {
        const ch = js[k];
        if (ch === '(') depth++;
        else if (ch === ')') {
          depth--;
          if (depth === 0) {
            end = k;
            break;
          }
        }
      }
      const call = js.slice(open, end + 1);
      if (WRITE_METHOD.test(call)) return true;
    }
    pos = js.indexOf('/api/data/', pos + 1);
  }
  return false;
}

/**
 * 静态校验（全栈生成物）：
 * - 文件齐全与体积上限
 * - public/index.html 主容器、样式与脚本引用
 * - public/styles.css 花括号配对
 * - public/app.js 普通浏览器脚本语法（允许模块化 IIFE，不强制禁止 import）
 * - server.js 语法 + 必须监听 process.env.PORT 并提供 /api/health
 * - db/schema.sql 必须含 CREATE TABLE 且无明显的注入式分号拼接
 */
export function validateFiles(files: Record<string, string>): ValidationIssue[] {
  const issues: ValidationIssue[] = [];

  for (const f of APP_FILES) {
    const content = files[f];
    if (typeof content !== 'string' || content.trim().length === 0) {
      issues.push({ file: f, message: `缺少或为空：${f}` });
      continue;
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) {
      issues.push({ file: f, message: `${f} 超过大小上限（200KB）` });
    }
  }

  // 不允许出现白名单之外的文件
  for (const path of Object.keys(files)) {
    if (!isAllowedFilePath(path)) {
      issues.push({ file: path, message: `不允许的文件路径：${path}（只允许 ${APP_FILES.join(' / ')}）` });
    }
  }

  const html = files['public/index.html'];
  if (typeof html === 'string' && html.trim()) {
    if (!/id=["']app["']/.test(html)) issues.push({ file: 'public/index.html', message: '缺少主容器 id="app"' });
    if (!/<script[^>]+src=["'][^"']*app\.js["']/i.test(html)) {
      issues.push({ file: 'public/index.html', message: '缺少 <script src="app.js"></script> 引用' });
    }
    if (!/<link[^>]+href=["'][^"']*styles\.css["']/i.test(html)) {
      issues.push({ file: 'public/index.html', message: '缺少 styles.css 引用' });
    }
  }

  const css = files['public/styles.css'];
  if (typeof css === 'string' && css.trim()) {
    const opens = (css.match(/{/g) ?? []).length;
    const closes = (css.match(/}/g) ?? []).length;
    if (opens !== closes) {
      issues.push({ file: 'public/styles.css', message: `花括号不配对（{ ${opens} 个 vs } ${closes} 个）` });
    }
  }

  const js = files['public/app.js'];
  if (typeof js === 'string' && js.trim()) {
    try {
      new vm.Script(js, { filename: 'app.js' });
    } catch (err) {
      issues.push({
        file: 'public/app.js',
        message: `语法错误：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    if (/^\s*export\s+/m.test(js) || /\bimport\s+[\w{*]/.test(js)) {
      issues.push({ file: 'public/app.js', message: '浏览器脚本不能使用 import/export（请用 IIFE 普通脚本）' });
    }
    // 前台是公开页面（未登录）：调用需登录的写接口必然 401，公开表单必须走 /api/public/:collection。
    // 只看「同一次调用」里的路径与 method，避免把别处出现的 POST（如 /api/public/reservations）误判。
    if (hasWriteCallToDataApi(js)) {
      issues.push({
        file: 'public/app.js',
        message: '前台页面不应调用需要登录的写接口 POST/PUT/DELETE /api/data/<collection>（未登录会 401）；公开表单提交请改用 POST /api/public/<collection>，增删改只在后台 /admin 做',
      });
    }
  }

  const adminHtml = files['public/admin.html'];
  if (typeof adminHtml === 'string' && adminHtml.trim()) {
    if (!/admin\.js/i.test(adminHtml)) {
      issues.push({ file: 'public/admin.html', message: '后台页面应引用 admin.js' });
    }
    if (/type=["']?password/i.test(adminHtml) === false) {
      issues.push({ file: 'public/admin.html', message: '后台页面应包含口令输入框（type="password"）' });
    }
  }

  const adminJs = files['public/admin.js'];
  if (typeof adminJs === 'string' && adminJs.trim()) {
    try {
      new vm.Script(adminJs, { filename: 'admin.js' });
    } catch (err) {
      issues.push({
        file: 'public/admin.js',
        message: `语法错误：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    if (!/\/api\/auth\/login/.test(adminJs)) {
      issues.push({ file: 'public/admin.js', message: '后台脚本应调用 POST /api/auth/login 完成登录' });
    }
    if (/ADMIN_PASSWORD/.test(adminJs)) {
      issues.push({ file: 'public/admin.js', message: '不得在前端代码中引用或写死管理员口令' });
    }
  }

  const server = files['server.js'];
  if (typeof server === 'string' && server.trim()) {
    try {
      new vm.Script(server, { filename: 'server.js' });
    } catch (err) {
      issues.push({
        file: 'server.js',
        message: `语法错误：${err instanceof Error ? err.message : String(err)}`,
      });
    }
    if (!/process\.env\.PORT/.test(server)) {
      issues.push({ file: 'server.js', message: '必须监听 process.env.PORT（容器通过环境变量注入端口）' });
    }
    if (!/\/api\/health/.test(server)) {
      issues.push({ file: 'server.js', message: '必须提供 GET /api/health 健康检查接口' });
    }
    if (!/require\(["']express["']\)|from\s+["']express["']/.test(server)) {
      issues.push({ file: 'server.js', message: '服务端应使用 express（require(\'express\')）' });
    }
    if (!/\/api\/auth\/login/.test(server)) {
      issues.push({ file: 'server.js', message: '服务端应提供 POST /api/auth/login 后台登录接口' });
    }
    if (!/ADMIN_PASSWORD/.test(server)) {
      issues.push({ file: 'server.js', message: '后台登录口令必须从环境变量 ADMIN_PASSWORD 读取' });
    }
    if (/\b(ADMIN_PASSWORD|SESSION_SECRET)\s*=\s*["'][^"']+["']\s*;/.test(server.replace(/process\.env\.(ADMIN_PASSWORD|SESSION_SECRET)/g, 'ENV'))) {
      issues.push({ file: 'server.js', message: '不得在代码中写死管理员口令或会话密钥' });
    }
    // 主键 id 是 uuid 字符串：把 :id 按 /^\d+$/ 之类的数字规则校验会让 PUT/DELETE 永远 400
    if (/function\s+parseId[\s\S]{0,300}?\^\\d/.test(server)) {
      issues.push({
        file: 'server.js',
        message: '主键 id 是 uuid 字符串，不能按数字校验（parseId 里的 /^\\d+$/ 会让 PUT/DELETE 永远拒绝）；直接把 :id 作为 SQL 参数 WHERE "id" = $1',
      });
    }
  }

  const sql = files['db/schema.sql'];
  if (typeof sql === 'string' && sql.trim()) {
    if (!/create\s+table/i.test(sql)) {
      issues.push({ file: 'db/schema.sql', message: '至少需要一条 CREATE TABLE 语句' });
    }
    // NOT NULL 但无 DEFAULT 的普通列：接口未传该列时 INSERT 会报 23502（缺少必填字段）
    for (const line of sql.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!/not\s+null/i.test(trimmed) || /default/i.test(trimmed) || /primary\s+key/i.test(trimmed)) continue;
      const m = trimmed.match(/^["']?([a-z_][a-z0-9_]*)["']?\s+/i);
      if (m) {
        issues.push({
          file: 'db/schema.sql',
          message: `列 ${m[1]} 声明为 NOT NULL 但没有 DEFAULT：接口未传该列时 INSERT 会报 23502；请加 DEFAULT（如 title text NOT NULL DEFAULT ''）`,
        });
      }
    }
  }

  return issues;
}
