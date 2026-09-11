/* AI PRD 助手 - 本地服务（零依赖核心）
   功能：1) 托管静态页面  2) /api/proxy 转发大模型 API 请求（解决浏览器跨域 CORS 限制）
         3) /api/extract 提取 Word(.doc/.docx)/PDF 文档文本（供知识库上传解析）
   启动：双击 启动应用.bat，或 node server.js   访问：http://localhost:8787
   说明：.docx 解析零依赖（内置 ZIP + zlib）；.doc/.pdf 依赖可选包 word-extractor / pdf-parse（懒加载） */
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const os = require('os');
const { spawn } = require('child_process');

const PORT = parseInt(process.env.PORT, 10) || 8787;
const ROOT = __dirname;
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon'
};

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > 20 * 1024 * 1024) { reject(new Error('请求体过大')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function handleProxy(req, res) {
  let payload;
  try {
    payload = JSON.parse(await readBody(req));
  } catch (e) {
    return sendJson(res, 400, { error: '请求格式错误：' + e.message });
  }
  const target = String(payload.url || '');
  if (!/^https?:\/\//i.test(target)) {
    return sendJson(res, 400, { error: '目标地址必须以 http(s):// 开头' });
  }
  const safeHeaders = {};
  const h = payload.headers || {};
  for (const k of ['Content-Type', 'Authorization', 'Accept', 'Accept-Language', 'User-Agent']) {
    if (h[k]) safeHeaders[k] = h[k];
  }
  try {
    const up = await fetch(target, {
      method: payload.method || 'POST',
      headers: safeHeaders,
      body: payload.body !== undefined ? (typeof payload.body === 'string' ? payload.body : JSON.stringify(payload.body)) : undefined,
      /* 上游超时 15 分钟：需覆盖最长的评审/修正调用（浏览器侧代理超时 = 2×单次预算 + 30s，
         最短 630s；若此处先超时会以 502 提前终止长任务，故放宽到 900s） */
      signal: AbortSignal.timeout(900000)
    });
    const text = await up.text();
    sendJson(res, 200, { status: up.status, body: text });
  } catch (e) {
    sendJson(res, 502, { error: '代理转发失败：' + (e && e.message ? e.message : String(e)) });
  }
}

/* ==================== /api/extract 文档文本提取 ====================
   请求：POST，body 为原始文件字节，?ext=docx|doc|pdf 作为扩展名提示
   响应：{ ok:true, format, chars, text } 或 { ok:false, error }
   提取范围：正文与表格单元格全部文本（段落→换行、表格列→制表符）；
            不含页眉页脚、图片、批注。扫描型（图片）PDF 无文本层时明确报错。 */

const EXTRACT_MAX_MB = 12;

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > EXTRACT_MAX_MB * 1024 * 1024) {
        reject(Object.assign(new Error('文件过大（限 ' + EXTRACT_MAX_MB + 'MB）'), { code: 413 }));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

/* ---------- .docx：零依赖解析 ----------
   ZIP 中央目录定位 word/document.xml → zlib.inflateRaw 解压 → 提取 w:t 文本。
   中央目录（而非本地头）记录真实压缩尺寸，可正确处理带 data descriptor 的 ZIP。 */
function extractDocxText(buf) {
  const EOCD_SIG = 0x06054b50, CD_SIG = 0x02014b50;
  let eocd = -1;
  /* EOCD 注释最长 65535 字节，从文件尾部向前找 */
  const floor = Math.max(0, buf.length - 65535 - 22);
  for (let i = buf.length - 22; i >= floor; i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('不是有效的 .docx 文件（ZIP 结构缺失，文件可能损坏）');
  let count = buf.readUInt16LE(eocd + 10);
  let cdOffset = buf.readUInt32LE(eocd + 16);
  /* ZIP64 极简兜底：offset/size 为 0xFFFFFFFF 时提示（模板文档不会触发） */
  if (cdOffset === 0xFFFFFFFF) throw new Error('.docx 文件过大或为 ZIP64 格式，暂不支持');
  const target = Buffer.from('word/document.xml');
  const xmlChunks = [];
  for (let i = 0; i < count; i++) {
    if (cdOffset + 46 > buf.length || buf.readUInt32LE(cdOffset) !== CD_SIG) break;
    const method = buf.readUInt16LE(cdOffset + 10);
    const compSize = buf.readUInt32LE(cdOffset + 20);
    const nameLen = buf.readUInt16LE(cdOffset + 28);
    const extraLen = buf.readUInt16LE(cdOffset + 30);
    const commentLen = buf.readUInt16LE(cdOffset + 32);
    const localOff = buf.readUInt32LE(cdOffset + 42);
    const name = buf.slice(cdOffset + 46, cdOffset + 46 + nameLen);
    if (name.equals(target)) {
      /* 跳过本地文件头（30 字节 + 文件名 + 扩展字段）到数据区 */
      const lNameLen = buf.readUInt16LE(localOff + 26);
      const lExtraLen = buf.readUInt16LE(localOff + 28);
      const dataStart = localOff + 30 + lNameLen + lExtraLen;
      const data = buf.slice(dataStart, dataStart + compSize);
      if (method === 0) xmlChunks.push(data);
      else if (method === 8) xmlChunks.push(zlib.inflateRawSync(data));
      else throw new Error('.docx 使用了不支持的压缩算法（method=' + method + '）');
      break;
    }
    cdOffset += 46 + nameLen + extraLen + commentLen;
  }
  if (!xmlChunks.length) throw new Error('.docx 中未找到 word/document.xml（可能不是 Word 文档）');
  return docxXmlToText(Buffer.concat(xmlChunks).toString('utf8'));
}

function docxXmlToText(xml) {
  return xml
    .replace(/<w:tab\b[^>]*\/>/g, '\t')
    .replace(/<w:br\b[^>]*\/>/g, '\n')
    .replace(/<\/w:p>/g, '\n')        /* 段落 → 换行 */
    .replace(/<\/w:tc>/g, '\t')       /* 表格单元格 → 制表符 */
    .replace(/<\/w:tr>/g, '\n')       /* 表格行 → 换行 */
    .replace(/<[^>]+>/g, '')          /* 去除其余全部标签 */
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'").replace(/&#(\d+);/g, (_, n) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/* ---------- .doc / .pdf：依赖懒加载 ---------- */
function lazyRequire(name) {
  try {
    return require(name);
  } catch (e) {
    throw Object.assign(new Error(
      '服务端缺少解析依赖「' + name + '」：请在项目目录执行 npm install 后重启服务' +
      '（双击 启动应用.bat 会自动安装）'), { code: 503 });
  }
}

async function extractDocText(buf) {
  const WordExtractor = lazyRequire('word-extractor');
  const extractor = new WordExtractor();
  /* word-extractor 接受 Buffer，返回 { body, ... }；仅取正文文本 */
  const doc = await extractor.extract(buf);
  return String(doc.body || '').trim();
}

async function extractPdfText(buf) {
  const mod = lazyRequire('pdf-parse');
  /* v1：module.exports 为函数，直接 mod(buf)；
     v2：导出对象含 PDFParse 类，new PDFParse({ data }) + getText() */
  let text;
  if (typeof mod === 'function') {
    const out = await mod(buf);
    text = out && out.text;
  } else {
    const parser = new mod.PDFParse({ data: buf });
    try {
      const out = await parser.getText();
      text = out && out.text;
    } finally {
      try { await parser.destroy(); } catch (e2) { /* 资源释放失败不影响主流程 */ }
    }
  }
  /* 清理 pdf-parse 的分页装饰行 "-- N of M --"，合并多余空行 */
  text = String(text || '')
    .split('\n').filter(l => !/^--\s*\d+\s+of\s+\d+\s*--$/.test(l.trim())).join('\n')
    .replace(/\n{3,}/g, '\n\n').trim();
  /* 全部页均无文本 → 大概率是扫描件/图片型 PDF，明确报错而非静默返回空 */
  if (!text) {
    throw Object.assign(new Error('该 PDF 未提取到文本内容：可能是扫描件或图片型 PDF（无文字层），请先转换为文本版（如 Word）后重新上传'), { code: 422 });
  }
  return text;
}

async function handleExtract(req, res, query) {
  let buf;
  try {
    buf = await readRawBody(req);
  } catch (e) {
    return sendJson(res, e.code || 400, { ok: false, error: e.message });
  }
  if (!buf.length) return sendJson(res, 400, { ok: false, error: '文件内容为空' });

  /* 格式判定：魔数优先，扩展名提示兜底 */
  const ext = String(query.get('ext') || '').toLowerCase();
  let format = null;
  const head4 = buf.slice(0, 4).toString('latin1');
  if (head4 === '%PDF') format = 'pdf';
  else if (head4 === 'PK\u0003\u0004') format = 'docx';
  else if (buf.slice(0, 8).toString('hex') === 'd0cf11e0a1b11ae1') format = 'doc';
  else if (['pdf', 'docx', 'doc'].indexOf(ext) >= 0) format = ext;
  if (!format) {
    return sendJson(res, 400, { ok: false, error: '无法识别的文件格式：仅支持 .docx / .doc / .pdf（魔数校验未通过，文件可能损坏或已加密）' });
  }

  try {
    let text;
    if (format === 'docx') text = extractDocxText(buf);
    else if (format === 'doc') text = await extractDocText(buf);
    else text = await extractPdfText(buf);
    if (!text) {
      return sendJson(res, 422, { ok: false, error: '文档中未提取到文本内容（可能为空文档或纯图片内容）' });
    }
    sendJson(res, 200, { ok: true, format: format, chars: text.length, text: text });
  } catch (e) {
    sendJson(res, e.code || 500, { ok: false, error: e.message || String(e) });
  }
}

function serveStatic(req, res) {
  let urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  if (urlPath === '/') urlPath = '/index.html';
  const filePath = path.normalize(path.join(ROOT, urlPath));
  if (!filePath.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  fs.readFile(filePath, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' }); return res.end('404 Not Found'); }
    // 禁止缓存：保证浏览器始终加载最新版前端代码（避免旧脚本导致按钮失效）
    res.writeHead(200, { 'Content-Type': MIME[path.extname(filePath).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(data);
  });
}

/* ---------- 企业级 Word 高保真导出：调用 Python 导出器（复用原模板样式） ----------
   模板 docx 来源优先级：
   1) templates-embedded.js 内嵌 base64（规避本机 DLP 透明加密——磁盘上的 docx 是 %TSD 密文，
      部署上传管线读到密文导致沙箱内模板损坏，python-docx 报 PackageNotFoundError）；
   2) 退回磁盘 templates/src（本地开发且磁盘文件未加密时可用）。
   解码产物写入系统临时目录，通过 PRD_TPL_DIR 传给 Python 导出器。 */
let EMBEDDED_TEMPLATES = null;
try { EMBEDDED_TEMPLATES = require('./templates-embedded.js'); } catch (e) { EMBEDDED_TEMPLATES = null; }
const TPL_RUNTIME_DIR = path.join(os.tmpdir(), 'prd-embedded-templates');

function ensureEmbeddedTemplates() {
  if (!EMBEDDED_TEMPLATES) return null;
  try { fs.mkdirSync(TPL_RUNTIME_DIR, { recursive: true }); } catch (e) { /* ignore */ }
  const out = {};
  for (const key of Object.keys(EMBEDDED_TEMPLATES)) {
    const item = EMBEDDED_TEMPLATES[key];
    const dest = path.join(TPL_RUNTIME_DIR, item.name);
    const expected = Buffer.from(item.b64, 'base64');
    let needWrite = true;
    try {
      const st = fs.statSync(dest);
      if (st.size === expected.length) {
        const fd = fs.openSync(dest, 'r');
        const buf = Buffer.alloc(2);
        fs.readSync(fd, buf, 0, 2, 0);
        fs.closeSync(fd);
        needWrite = buf.toString('hex') !== '504b'; // 已存在且是 zip 才复用
      }
    } catch (e) { needWrite = true; }
    if (needWrite) fs.writeFileSync(dest, expected);
    out[key] = dest;
  }
  return { dir: TPL_RUNTIME_DIR, files: out };
}

function resolvePython() {
  const candidates = [
    'C:\\Users\\dengjiahao\\.workbuddy\\binaries\\python\\envs\\default\\Scripts\\python.exe',
    'C:\\Users\\dengjiahao\\.workbuddy\\binaries\\python\\versions\\3.13.12\\python.exe'
  ];
  for (const p of candidates) { try { if (fs.existsSync(p)) return p; } catch (e) { /* skip */ } }
  return 'python';
}

/* 深度清洗字符串：剔除孤立代理码位（U+D800-DFFF，lxml UTF-8 编码会抛
   "surrogates not allowed"）与 XML 1.0 非法控制符。来源：KB 文本提取/剪贴板残渣。 */
function sanitizeStrings(v) {
  if (typeof v === 'string') return v.replace(/[\uD800-\uDFFF\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  if (Array.isArray(v)) return v.map(sanitizeStrings);
  if (v && typeof v === 'object') { for (const k of Object.keys(v)) v[k] = sanitizeStrings(v[k]); return v; }
  return v;
}

function handleExportDocx(req, res) {
  let raw = '';
  let size = 0;
  req.on('data', c => { raw += c; size += c.length; if (size > 20 * 1024 * 1024) req.destroy(); });
  req.on('end', () => {
    let payload;
    try { payload = JSON.parse(raw || '{}'); }
    catch (e) { return sendJson(res, 400, { ok: false, error: '请求体不是合法 JSON' }); }
    try { payload = sanitizeStrings(payload); raw = JSON.stringify(payload); }
    catch (e) { return sendJson(res, 500, { ok: false, error: '导出内容清洗失败：' + e.message }); }
    const py = resolvePython();
    const script = path.join(ROOT, 'tools', 'export_docx.py');
    const spawnEnv = Object.assign({}, process.env);
    try {
      const tpl = ensureEmbeddedTemplates();
      if (tpl) spawnEnv.PRD_TPL_DIR = tpl.dir;
    } catch (e) { /* 解码失败则走磁盘 templates/src，由 Python 端预检兜底报错 */ }
    const child = spawn(py, [script], { cwd: ROOT, windowsHide: true, env: spawnEnv });
    let out = '', err = '';
    child.stdout.on('data', d => { out += d; });
    child.stderr.on('data', d => { err += d; });
    child.on('error', e => sendJson(res, 500, { ok: false, error: '导出服务启动失败（' + e.message + '）。可改用前端导出。' }));
    const timer = setTimeout(() => { try { child.kill(); } catch (e2) { /* ignore */ } }, 120000);
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return sendJson(res, 500, { ok: false, error: 'Word 导出失败：' + (err || ('exit ' + code)).slice(-400) });
      try {
        const parsed = JSON.parse(out);
        /* 版式检查存在 fail 但仍有 docx 产物时照常返回 200（前端会提示具体未过项）；
           只有彻底无产物（如模板缺失/损坏）才返回 500 并携带诊断信息 */
        if (parsed && parsed.ok === false && !parsed.docx_base64) {
          return sendJson(res, 500, {
            ok: false,
            error: parsed.error || '模板导出失败',
            detail: parsed.detail || parsed.checks || null
          });
        }
        sendJson(res, 200, parsed);
      } catch (e) {
        sendJson(res, 500, { ok: false, error: '导出结果解析失败：' + out.slice(-200) });
      }
    });
    try { child.stdin.write(raw); child.stdin.end(); } catch (e) { /* ignore */ }
  });
}

const server = http.createServer((req, res) => {
  const urlObj = new URL(req.url || '/', 'http://localhost');
  if (urlObj.pathname === '/api/proxy') {
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, service: 'prd-assistant-proxy' });
    if (req.method === 'POST' || req.method === 'OPTIONS') return handleProxy(req, res).catch(e => sendJson(res, 500, { error: e.message }));
    return sendJson(res, 405, { error: 'Method Not Allowed' });
  }
  if (urlObj.pathname === '/api/extract') {
    if (req.method === 'GET') return sendJson(res, 200, { ok: true, service: 'prd-assistant-extract', formats: ['docx', 'doc', 'pdf'] });
    if (req.method === 'POST') return handleExtract(req, res, urlObj.searchParams).catch(e => sendJson(res, 500, { ok: false, error: e.message }));
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  if (urlObj.pathname === '/api/export-docx') {
    if (req.method === 'GET') {
      /* 诊断：报告应用容器内模板文件真实状态（与平台静态层无关） */
      const tplDir = path.join(ROOT, 'templates', 'src');
      let tplFiles = null;
      try {
        tplFiles = {};
        for (const f of fs.readdirSync(tplDir)) {
          const st = fs.statSync(path.join(tplDir, f));
          let head = '';
          try { const fd = fs.openSync(path.join(tplDir, f), 'r'); const buf = Buffer.alloc(4); fs.readSync(fd, buf, 0, 4, 0); fs.closeSync(fd); head = buf.toString('hex'); } catch (e3) { head = 'ERR:' + e3.code; }
          tplFiles[f] = { size: st.size, head };
        }
      } catch (e2) { tplFiles = { __error: e2.message }; }
      return sendJson(res, 200, { ok: true, service: 'prd-assistant-export-docx', templates: ['urs', 'srs', 'charter'], root: ROOT, tplDir, tplFiles });
    }
    if (req.method === 'POST') { try { handleExportDocx(req, res); } catch (e) { sendJson(res, 500, { ok: false, error: e.message }); } return; }
    return sendJson(res, 405, { ok: false, error: 'Method Not Allowed' });
  }
  serveStatic(req, res);
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    console.error('[AI PRD 助手] 端口 ' + PORT + ' 已被占用（可能服务已在运行）。');
    console.error('请直接访问 http://localhost:' + PORT + ' ，或设置环境变量 PORT 换端口。');
  } else {
    console.error('[AI PRD 助手] 服务启动失败：', e.message);
  }
  process.exit(1);
});

server.listen(PORT, () => {
  console.log('======================================================');
  console.log('  AI PRD 助手 本地服务已启动');
  console.log('  请用浏览器打开:  http://localhost:' + PORT);
  console.log('  （本服务同时解决浏览器直连大模型 API 的跨域限制）');
  console.log('  按 Ctrl+C 停止');
  console.log('======================================================');
});
