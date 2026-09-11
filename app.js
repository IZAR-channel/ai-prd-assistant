/* ============================================================
   AI PRD 助手 - 应用逻辑
   模块划分：utils / store / llm / prompts / render / export / ui
   ============================================================ */
'use strict';

/* ============ utils ============ */
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
const todayStr = () => {
  const d = new Date();
  return d.getFullYear() + String(d.getMonth() + 1).padStart(2, '0') + String(d.getDate()).padStart(2, '0');
};
const fmtDate = (iso) => {
  if (!iso) return '-';
  const d = new Date(iso);
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
};
function toast(msg, type, duration) {
  const t = document.createElement('div');
  t.className = 'toast' + (type ? ' ' + type : '');
  t.textContent = msg;
  $('toasts').appendChild(t);
  setTimeout(() => { t.style.opacity = '0'; t.style.transition = 'opacity .3s'; setTimeout(() => t.remove(), 350); }, duration || 3600);
}
function safeName(s) { return String(s || '未命名产品').replace(/[\\/:*?"<>|\s]+/g, '_').slice(0, 40); }

/* 将 待确认/AI推测/AI分析/AI建议/用户提供/外部信息/【待补充…】 标记为高亮徽章（DOM 文本节点级处理，覆盖完整） */
const TAG_MARKERS = { '待确认': 'wait', 'AI推测': 'guess', 'AI分析': 'ai', 'AI建议': 'suggest', '用户提供': 'user', '外部信息': 'ext' };
const TAG_RX = /(待确认|AI推测|AI分析|AI建议|用户提供|外部信息|【待补充[^】]{0,80}】)/g;
function tagClass(m) { return m.indexOf('【待补充') === 0 ? 'wait' : (TAG_MARKERS[m] || 'wait'); }
function highlightTagsIn(root) {
  const rx = new RegExp(TAG_RX.source, 'g');
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach(node => {
    const text = node.nodeValue || '';
    rx.lastIndex = 0;
    if (!rx.test(text)) return;
    rx.lastIndex = 0;
    const frag = document.createDocumentFragment();
    let last = 0, m;
    while ((m = rx.exec(text))) {
      if (m.index > last) frag.appendChild(document.createTextNode(text.slice(last, m.index)));
      const span = document.createElement('span');
      span.className = 'tag ' + tagClass(m[1]);
      span.textContent = m[1];
      frag.appendChild(span);
      last = m.index + m[1].length;
    }
    if (last < text.length) frag.appendChild(document.createTextNode(text.slice(last)));
    node.parentNode.replaceChild(frag, node);
  });
}
function finalizeSectionHtml(inner) {
  const tmp = document.createElement('div');
  tmp.innerHTML = inner;
  highlightTagsIn(tmp);
  return tmp.innerHTML;
}

/* ============ store ============ */
/* 临时默认模型配置（当前阶段优先让其他用户体验使用）。
   恢复/替换方式：直接修改下方 DEFAULT_CONFIG，或删除 apiKey 等字段即回到"未配置"状态；
   用户在"模型设置"中保存的配置会覆盖此默认值，互不影响。 */
const DEFAULT_CONFIG = {
  cfgVersion: 3,
  provider: 'openai-compatible',
  baseUrl: 'https://api.hcnsec.cn/v1',
  apiKey: 'sk-FxKejupfnp3mNcanvJ8Xnnez4GRgVokYQFZYwfHALbFvxYia',
  model: 'auto',
  temperature: 0.7,
  qualityGate: 85,
  template: 'default', /* 默认模板：默认 PRD（12 章通用结构）；未选择过模板时初始显示与生成都用它 */
  /* 回收站保留期（天）：7 = 7 天，30 = 30 天，0 = 永久保留；到期的回收站条目自动清除 */
  trashRetention: 30
};

const Store = {
  cfgKey: 'prd_assistant_config',
  histKey: 'prd_assistant_history',
  draftKey: 'prd_assistant_draft',
  getConfig() {
    let stored = {};
    try { stored = JSON.parse(localStorage.getItem(this.cfgKey)) || {}; } catch (e) { stored = {}; }
    /* 版本迁移：localStorage 中旧版本配置（cfgVersion 不匹配）视为过期，直接丢弃并回归当前默认值。
       以后更新默认模型时，只需把 DEFAULT_CONFIG.cfgVersion +1，所有浏览器即自动切换到新默认。 */
    if (stored.cfgVersion !== DEFAULT_CONFIG.cfgVersion) {
      localStorage.removeItem(this.cfgKey);
      return Object.assign({}, DEFAULT_CONFIG);
    }
    return Object.assign({}, DEFAULT_CONFIG, stored);
  },
  saveConfig(c) { localStorage.setItem(this.cfgKey, JSON.stringify(Object.assign({ cfgVersion: DEFAULT_CONFIG.cfgVersion }, c))); },
  getHistory() { try { return JSON.parse(localStorage.getItem(this.histKey)) || []; } catch (e) { return []; } },
  saveHistory(list) { localStorage.setItem(this.histKey, JSON.stringify(list.slice(0, 50))); },
  upHistory(item) {
    const list = this.getHistory();
    const i = list.findIndex(x => x.id === item.id);
    if (i >= 0) list[i] = item; else list.unshift(item);
    this.saveHistory(list);
  },
  removeHistory(ids) {
    const set = new Set(ids);
    const list = this.getHistory();
    const remaining = list.filter(x => !set.has(x.id));
    this.saveHistory(remaining);
    return list.length - remaining.length;
  },

  /* ---- 回收站（方案 A：独立 Key 软删除，支持恢复与到期自动清理） ---- */
  trashKey: 'prd_assistant_trash',
  TRASH_CAP: 100, /* 回收站条目上限：超出时淘汰最旧条目（unshift 新条目自然淘汰） */
  getTrash() { try { return JSON.parse(localStorage.getItem(this.trashKey)) || []; } catch (e) { return []; } },
  saveTrash(list) { localStorage.setItem(this.trashKey, JSON.stringify(list.slice(0, this.TRASH_CAP))); },
  /* 保留期天数：0 = 永久；配置缺失/非法时回退默认 30 */
  retentionDays() {
    const r = Number(this.getConfig().trashRetention);
    return (r === 0 || r > 0) ? r : 30;
  },
  /* 到期清理：物理删除 expiresAt 已过期的条目（expiresAt 为 null 表示永久保留）；
     惰性触发（app 初始化 / 打开历史或回收站弹窗），返回本次清除条数 */
  sweepTrash() {
    const list = this.getTrash();
    const now = Date.now();
    const kept = list.filter(t => !t.expiresAt || t.expiresAt > now);
    if (kept.length === list.length) return 0;
    try { this.saveTrash(kept); } catch (e) { console.error('[回收站清理失败]', e); return 0; }
    return list.length - kept.length;
  },
  /* 移入回收站：从 history 摘除 + 包装为带删除元信息的条目写入 trash。
     history 与 trash 两次写入放在同一 try 内：任一失败即回滚 history，保证两边数据一致。 */
  moveToTrash(ids) {
    const set = new Set(ids);
    const list = this.getHistory();
    const removed = list.filter(x => set.has(x.id));
    if (!removed.length) return 0;
    const remaining = list.filter(x => !set.has(x.id));
    const days = this.retentionDays();
    const now = Date.now();
    const entries = removed.map(item => ({
      id: item.id,
      deletedAt: now,
      expiresAt: days > 0 ? now + days * 86400000 : null,
      retentionDays: days, /* 删除时刻的保留期快照，后续修改设置不影响已入站条目 */
      item: item
    }));
    const oldTrash = this.getTrash();
    try {
      this.saveHistory(remaining);
      this.saveTrash(entries.concat(oldTrash));
    } catch (e) {
      try { this.saveHistory(list); } catch (e2) { /* 回滚失败仅记录，保持抛出原错误 */ }
      throw e;
    }
    return removed.length;
  },
  /* 从回收站恢复：按回收站当前顺序放回历史列表头部；id 已存在于历史中的条目跳过（防重复） */
  restoreFromTrash(ids) {
    const set = new Set(ids);
    const trash = this.getTrash();
    const picked = trash.filter(t => set.has(t.id));
    if (!picked.length) return 0;
    const rest = trash.filter(t => !set.has(t.id));
    const hist = this.getHistory();
    const exist = new Set(hist.map(x => x.id));
    const back = picked.map(t => t.item).filter(x => !exist.has(x.id));
    try {
      this.saveHistory(back.concat(hist));
      this.saveTrash(rest);
    } catch (e) {
      throw e;
    }
    return picked.length;
  },
  /* 彻底删除：物理移除回收站条目（不可恢复） */
  purgeTrash(ids) {
    const set = new Set(ids);
    const trash = this.getTrash();
    const rest = trash.filter(t => !set.has(t.id));
    this.saveTrash(rest);
    return trash.length - rest.length;
  },
  clearTrash() { const n = this.getTrash().length; this.saveTrash([]); return n; },
  getDraft() { try { return JSON.parse(localStorage.getItem(this.draftKey)) || null; } catch (e) { return null; } },
  saveDraft(d) { localStorage.setItem(this.draftKey, JSON.stringify(d)); },
  clearDraft() { localStorage.removeItem(this.draftKey); }
};

/* ============ llm 服务 ============ */
const PRESETS = {
  'openai-compatible': { baseUrl: '', model: '' },
  'openai': { baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  'deepseek': { baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  'custom': { baseUrl: '', model: '' }
};

/* 连接方式：先浏览器直连；若网络层失败（典型为 CORS 跨域拦截），自动降级走本地代理 /api/proxy（由 server.js 提供） */
let _proxyOk = null;
async function probeProxy() {
  if (_proxyOk !== null) return _proxyOk;
  try {
    const r = await fetch('/api/proxy');
    const j = await r.json().catch(() => null);
    _proxyOk = !!(r.ok && j && j.ok === true && j.service === 'prd-assistant-proxy');
  } catch (e) { _proxyOk = false; }
  return _proxyOk;
}

function friendlyHttpError(status, apiMsg) {
  if (status === 401 || status === 403) return 'API Key 无效或无权限，请检查 API Key。';
  if (status === 404) return '接口地址或模型名称不存在（404），请检查 Base URL 与模型名称。';
  if (status === 429) return '请求频率超限或额度不足（429）。';
  if (status >= 500) return '模型服务商服务异常（' + status + '），请稍后重试。';
  return '调用失败（HTTP ' + status + '）。' + (apiMsg ? '详情：' + apiMsg : '');
}

/* 解析 SSE 流式响应文本，组装 delta.content；非 SSE 内容返回 null（按非流式处理） */
function extractSseContent(text) {
  const t = String(text || '');
  if (!/(^|\n)\s*data:/.test(t)) return null;
  let content = '', reasoning = '', finish = null, sawDone = false;
  for (const line of t.split('\n')) {
    const l = line.trim();
    if (!l.startsWith('data:')) continue;
    const p = l.slice(5).trim();
    if (!p) continue;
    if (p === '[DONE]') { sawDone = true; continue; }
    try {
      const j = JSON.parse(p);
      const ch = j.choices && j.choices[0];
      const d = ch && (ch.delta || ch.message);
      if (d) {
        if (d.content) content += d.content;
        if (d.reasoning_content) reasoning += d.reasoning_content;
      }
      if (ch && ch.finish_reason) finish = ch.finish_reason;
    } catch (e) { /* 忽略无法解析的行 */ }
  }
  return { content: content, reasoning: reasoning, finish: finish || (sawDone ? 'done' : null) };
}

async function llmChatVia(config, messages, opts, viaProxy) {
  let base = (config.baseUrl || '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(base)) throw new Error('API Base URL 格式不正确，需以 http(s):// 开头，例如 https://api.deepseek.com/v1');
  const url = base + '/chat/completions';
  const body = {
    model: (config.model || '').trim(),
    messages: messages,
    temperature: typeof config.temperature === 'number' ? config.temperature : 0.7,
    /* 流式调用：思考型模型/长任务生成耗时可能超过网关（Cloudflare）约 120 秒的无响应超时，
       非流式会被 524 强制断开；流式首包秒级返回、连接持续保活，可稳定完成长任务。 */
    stream: true
  };
  const mt = parseInt(config.maxTokens, 10);
  if (mt && mt > 0) body.max_tokens = mt;
  if (opts.maxTokens) body.max_tokens = opts.maxTokens;

  let status, text;
  if (viaProxy) {
    /* 浏览器侧超时：旧实现完全无超时，若本地代理因故迟迟不返回，前端将无限等待。
       上限 = 2 × 单次调用预算 + 30s 缓冲（须大于 server.js 代理侧 600s 的上游超时，避免抢跑） */
    const pctrl = new AbortController();
    const ptimer = setTimeout(() => pctrl.abort(), (opts.timeout || 300000) * 2 + 30000);
    /* 用户取消信号接入：与代理超时共用同一 AbortController，取消后请求立即中断 */
    const pext = opts.signal;
    if (pext) {
      if (pext.aborted) pctrl.abort();
      else pext.addEventListener('abort', () => pctrl.abort(), { once: true });
    }
    let res;
    try {
      res = await fetch('/api/proxy', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: url,
          headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (config.apiKey || '').trim() },
          body: body
        }),
        signal: pctrl.signal
      });
    } catch (e) {
      clearTimeout(ptimer);
      throw e; // AbortError（代理整体超时）或 TypeError，交由上层处理
    }
    clearTimeout(ptimer);
    const data = await res.json().catch(() => null);
    if (!res.ok || !data || data.error) {
      const detail = data && data.error ? data.error : ('HTTP ' + res.status);
      throw new Error('本地代理调用失败：' + detail + '。请确认页面是通过 http://localhost:8787 打开（双击 启动应用.bat），而非内嵌预览或 file:// 方式。');
    }
    if (typeof data.status !== 'number' || typeof data.body !== 'string') {
      throw new Error('本地代理返回了无效的转发结果，请重启 启动应用.bat（server.js）后重试。');
    }
    status = data.status; text = data.body;
  } else {
    const ctrl = new AbortController();
    /* 用户取消信号接入：与超时/空闲看门狗共用同一 AbortController，
       取消后立即中断请求与流式读取（signal 由 _startGenerate 传入） */
    const ext = opts.signal;
    if (ext) {
      if (ext.aborted) ctrl.abort();
      else ext.addEventListener('abort', () => ctrl.abort(), { once: true });
    }
    const timers = [];
    const clearTimers = () => { timers.forEach(clearTimeout); timers.length = 0; };
    /* 两段式超时：
       ① 响应头阶段：opts.timeout 内未收到响应头 → 中止（快速失败，可自动重试）；
       ② 响应体阶段：放宽到 2×opts.timeout（大文档解析/长评审是合法长流，300s 会误杀；
          真正的连接停滞由 90s 空闲看门狗兜底，无需收紧整体上限） */
    const overall = setTimeout(() => ctrl.abort(), Math.max((opts.timeout || 300000) * 2, 600000));
    timers.push(overall);
    const headerTimer = setTimeout(() => ctrl.abort(), opts.timeout || 300000);
    timers.push(headerTimer);
    /* 空闲看门狗：连续 90 秒未收到任何数据（含流式分片）视为连接停滞，主动中止。
       中止产生 AbortError，可被上层 llmChat 识别并自动重试，而不是永久等待 */
    const IDLE_MS = 90000;
    let idle = null;
    const armIdle = () => { if (idle) clearTimeout(idle); idle = setTimeout(() => ctrl.abort(), IDLE_MS); timers.push(idle); };
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Authorization': 'Bearer ' + (config.apiKey || '').trim() },
        body: JSON.stringify(body),
        signal: ctrl.signal
      });
      clearTimeout(headerTimer); /* 响应头已到达，转入响应体阶段（由整体上限 + 空闲看门狗保护） */
      status = res.status;
      if (res.body && typeof res.body.getReader === 'function') {
        /* 分片读取：空闲看门狗在每个分片到达时重置，长时间正常生成的流不会被误杀 */
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          armIdle();
          const r = await reader.read();
          if (r.done) break;
          buf += dec.decode(r.value, { stream: true });
        }
        buf += dec.decode();
        text = buf;
      } else {
        text = await res.text(); /* 兜底：无 ReadableStream 的环境（整体超时仍生效） */
      }
      clearTimers();
    } catch (e) {
      clearTimers();
      throw e; // TypeError（网络/CORS）或 AbortError（整体超时/空闲停滞），交由上层处理
    }
  }

  /* 错误响应优先处理（错误体仍为标准 JSON） */
  let errData = null;
  try { errData = JSON.parse(text); } catch (e) { /* SSE 文本不是合法 JSON，属正常 */ }
  if (status >= 400) {
    const apiMsg = (errData && errData.error && errData.error.message) ? errData.error.message : '';
    throw new Error(friendlyHttpError(status, apiMsg));
  }

  /* 流式响应：SSE 文本组装内容 */
  const sse = extractSseContent(text);
  if (sse) {
    if (!sse.content) {
      if (sse.reasoning) throw new Error('该模型为思考型模型，max_tokens 额度被思考过程耗尽导致正文为空。请在「模型设置」中调大 Max Tokens 或留空后重试。');
      throw new Error('模型返回内容为空，请检查模型名称是否正确。');
    }
    /* 未收到正常结束标记（finish_reason/[DONE]）说明流被中途切断，内容可能不完整 —— 可重试 */
    if (!sse.finish) throw new Error('流式响应中断：内容可能不完整，请重试。');
    return { content: sse.content, via: viaProxy ? 'proxy' : 'direct' };
  }

  /* 非流式响应（兼容不支持 stream 的服务商） */
  let data;
  try { data = (errData !== null && typeof errData === 'object') ? errData : JSON.parse(text); }
  catch (e) {
    throw new Error('服务返回了非 JSON 内容，请检查 Base URL 是否正确（通常需以 /v1 结尾）。返回片段：' + String(text).slice(0, 120));
  }
  const content = data && data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  if (!content) {
    /* 思考型（reasoning）模型：max_tokens 被 reasoning_content 耗尽时 content 为空、finish_reason=length */
    const msg = data && data.choices && data.choices[0] && data.choices[0].message;
    if (msg && msg.reasoning_content) {
      throw new Error('该模型为思考型模型，max_tokens 额度被思考过程耗尽导致正文为空。请在「模型设置」中调大 Max Tokens 或留空后重试。');
    }
    throw new Error('模型返回内容为空，请检查模型名称是否正确。');
  }
  return { content: content, via: viaProxy ? 'proxy' : 'direct' };
}

/* 用户主动取消生成的专用错误：带 cancelled 标记，上层据此与超时/网络错误区分 */
function cancelledError() {
  const e = new Error('已取消生成');
  e.cancelled = true;
  return e;
}

/* 端点熔断状态：同一端点连续网络类失败达到阈值后直接跳过，避免在坏端点上反复超时重试拖垮整条管线。
   仅统计网络类失败（超时/断流/5xx/TypeError），业务错误（401/404/429）不计入；
   成功即复位；在「设置」中重新保存配置时复位（bindSettings）。 */
const endpointHealth = { directFails: 0, proxyFails: 0 };
const ENDPOINT_FAIL_LIMIT = 2;

async function llmChat(config, messages, opts) {
  opts = opts || {};
  /* 用户已取消：立即抛出，不做任何调用 */
  if (opts.signal && opts.signal.aborted) throw cancelledError();
  const proxyOk = await probeProxy();
  const directAllowed = endpointHealth.directFails < ENDPOINT_FAIL_LIMIT;
  const isNetFail = (e) => e.name === 'AbortError' || e instanceof TypeError || /服务异常（5\d\d）|流式响应中断|思考过程耗尽/.test(e.message || '');

  /* ---- 直连（未熔断时） ---- */
  if (directAllowed) {
    let typeErr = null;
    try {
      const r = await llmChatVia(config, messages, opts, false);
      endpointHealth.directFails = 0; // 成功即复位
      return r;
    } catch (err) {
      if (opts.signal && opts.signal.aborted) throw cancelledError();
      const retriable = isNetFail(err);
      if (retriable) endpointHealth.directFails++;
      if (retriable && !opts._retried) {
        await new Promise(r2 => setTimeout(r2, 3000));
        try {
          const rr = await llmChatVia(config, messages, Object.assign({}, opts, { _retried: true }), false);
          endpointHealth.directFails = 0;
          return rr;
        } catch (errRetry) {
          if (opts.signal && opts.signal.aborted) throw cancelledError();
          if (isNetFail(errRetry)) endpointHealth.directFails++;
          if (!(errRetry instanceof TypeError)) throw errRetry;
          typeErr = errRetry; // 网络层失败（CORS 等）→ 落到本地代理
        }
      } else if (!(err instanceof TypeError)) {
        throw err; // 业务类错误（401/404/429 等）直接抛出，不进入代理
      } else {
        typeErr = err;
      }
    }
    if (typeErr && !proxyOk) {
      throw new Error('浏览器直连该 API 地址失败（通常是跨域 CORS 限制）。解决方式：双击本目录下的「启动应用.bat」，通过本地服务 http://localhost:8787 打开本页面后重试（本地代理可无视跨域限制）。');
    }
  }

  /* ---- 本地代理（直连被熔断/失败回退时） ---- */
  if (!proxyOk) {
    throw new Error('直连端点已连续失败 ' + endpointHealth.directFails + ' 次触发熔断，且本地代理不可用。请检查 API 服务与网络状况；在「设置」中重新保存配置可复位熔断。');
  }
  if (endpointHealth.proxyFails >= ENDPOINT_FAIL_LIMIT) {
    throw new Error('本地代理已连续失败 ' + endpointHealth.proxyFails + ' 次触发熔断。请确认 启动应用.bat 正在运行、API 服务可用；在「设置」中重新保存配置可复位熔断。');
  }
  try {
    const r = await llmChatVia(config, messages, opts, true);
    endpointHealth.proxyFails = 0;
    return r;
  } catch (err2) {
    if (opts.signal && opts.signal.aborted) throw cancelledError();
    if (err2.name === 'AbortError' || err2 instanceof TypeError) endpointHealth.proxyFails++;
    if (err2.name === 'AbortError') throw new Error('请求超时或已取消。若生成内容较长，请在模型设置中增大 Max Tokens 或稍后重试。');
    if (err2 instanceof TypeError) throw new Error('直连与本地代理均无法完成网络请求，请检查本机网络后重试。');
    throw err2;
  }
}

/* 带解析重试的 JSON 调用：模型偶发返回无法解析的内容时自动再要一次，避免一次解析失败判死整条管线 */
async function llmJson(config, messages, opts) {
  let lastErr = null;
  for (let attempt = 1; attempt <= 2; attempt++) {
    const r = await llmChat(config, messages, opts);
    try {
      return parseJsonLoose(r.content);
    } catch (e) {
      lastErr = e;
      console.warn('[JSON解析失败] 第 ' + attempt + ' 次尝试，内容前 200 字：', String(r.content || '').slice(0, 200));
      if (attempt < 2) await new Promise(rs => setTimeout(rs, 1500));
    }
  }
  throw new Error(lastErr.message + '（已自动重试仍失败；若反复出现，请在「模型设置」调大 Max Tokens，或换用 JSON 输出更稳定的模型）');
}

/* 修复模型输出 JSON 中未转义的内嵌引号（如：偏向"制造"层面的组成件）。
   策略：逐字符扫描，处于字符串内遇到引号时，看其后第一个非空白字符——
   若为 , } ] : 或文本结束，视为字符串正常闭合；否则视为内容引号，转义之。 */
function repairJsonQuotes(s) {
  let out = '';
  let inStr = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (!inStr) {
      if (c === '"') inStr = true;
      out += c;
      continue;
    }
    if (c === '\\') { out += c + (s[i + 1] || ''); i++; continue; }
    if (c === '"') {
      let j = i + 1;
      while (j < s.length && /\s/.test(s[j])) j++;
      const nxt = s[j];
      if (nxt === undefined || ',}]:'.indexOf(nxt) >= 0) { inStr = false; out += c; }
      else { out += '\\"'; }
      continue;
    }
    out += c;
  }
  return out;
}

/* 修复 JSON 字符串内的裸控制字符（换行/制表符等未转义直接输出 —— 常见于部分模型的 JSON） */
function repairJsonControlChars(s) {
  let out = '';
  let inStr = false, esc = false;
  for (const ch of s) {
    if (inStr) {
      if (esc) { out += ch; esc = false; continue; }
      if (ch === '\\') { out += ch; esc = true; continue; }
      if (ch === '"') { inStr = false; out += ch; continue; }
      const c = ch.charCodeAt(0);
      if (c < 0x20) {
        out += c === 10 ? '\\n' : c === 13 ? '\\r' : c === 9 ? '\\t' : '\\u' + c.toString(16).padStart(4, '0');
        continue;
      }
      out += ch;
      continue;
    }
    if (ch === '"') inStr = true;
    out += ch;
  }
  return out;
}

function parseJsonLoose(text) {
  let t = String(text).trim();
  t = t.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
  try { return JSON.parse(t); } catch (e) { /* continue */ }
  const s = t.indexOf('{'); const e2 = t.lastIndexOf('}');
  if (s >= 0 && e2 > s) {
    const c = t.slice(s, e2 + 1);
    const fixed = repairJsonControlChars(c);
    const q = repairJsonQuotes(fixed);
    const tc = fixed.replace(/,\s*([}\]])/g, '$1');
    /* 宽松修复链：裸控制字符 / 未转义内嵌引号 / 尾逗号，及其组合（部分模型 JSON 严谨性差） */
    try { return JSON.parse(fixed); } catch (e3) { /* continue */ }
    try { return JSON.parse(q); } catch (e4) { /* continue */ }
    try { return JSON.parse(tc); } catch (e5) { /* continue */ }
    try { return JSON.parse(q.replace(/,\s*([}\]])/g, '$1')); } catch (e6) { /* continue */ }
  }
  throw new Error('AI 返回内容无法解析为结构化数据，请重试。建议使用支持 JSON 输出的模型（如 deepseek-chat / gpt-4o-mini）。');
}

/* ============ prompts ============ */
const SCHEMA_HINT = `输出严格 JSON（不要输出任何其他文字、不要用 markdown代码块），结构如下：
{
  "product_name": "产品名称",
  "project_overview": {"positioning":"产品定位","background":"项目背景","goals":["项目目标"],"value":["产品价值"],"scope":["项目范围"]},
  "user_analysis": {"target_users":"目标用户","personas":[{"name":"画像名","desc":"描述"}],"pain_points":["痛点"],"needs":["需求"],"scenarios":["使用场景"],"flow":["步骤1","步骤2"]},
  "product_positioning": {"core_users":"核心用户","core_problem":"核心问题","core_value":"核心价值","positioning":"一句话定位","differentiation":["差异化方向"]},
  "product_requirements": [{"name":"一级功能","children":[{"name":"二级功能","desc":"功能说明"}]}],
  "functional_requirements": [{"feature":"功能名","description":"功能描述","user_story":"作为…我希望…以便…","input":"输入","output":"输出","acceptance":["验收标准"]}],
  "market_opportunity": {"demand":"市场需求","trends":["行业趋势"],"opportunity":"市场机会","growth":"用户增长机会","business":"商业机会"},
  "competitor_analysis": [{"name":"竞品","features":"核心功能","strengths":"优势","weaknesses":"劣势","users":"用户群","differentiation":"差异化机会"}],
  "technical_requirements": {"frontend":["前端需求"],"backend":["后端需求"],"database":["数据库需求"],"api":["API需求"],"ai":["AI能力需求"],"third_party":["第三方服务"],"security":["安全要求"],"performance":["性能要求"],"permission":["权限要求"]},
  "non_functional_requirements": {"performance":"性能","security":"安全","stability":"稳定性","scalability":"可扩展性","permission":"权限","data_security":"数据安全","logging":"日志","audit":"审计"},
  "compliance_risks": [{"type":"风险类型","desc":"说明","level":"高/中/低","note":"备注"}],
  "risk_analysis": [{"risk":"风险","level":"高/中/低","desc":"风险描述","mitigation":"应对建议"}],
  "mvp_plan": {"p0":["P0 必须实现"],"p1":["P1 建议实现"],"p2":["P2 后续实现"],"summary":"MVP功能范围建议"}
}`;

const CHARTER_SCHEMA = `输出严格 JSON（不要输出任何其他文字、不要用 markdown代码块），固定结构如下（键名不可更改，模板章节不可增删、不可调整顺序）：
{
  "product_name": "产品/项目名称",
  "doc_info": {"project_category":"新产品/在线产品改进升级/其它","product_type":"整机/模块/附件/部件/其它","sales_regions":["中国"],"market_access":"医疗器械注册/医疗器械备案/电子电气产品认证/非医疗产品合规评估/不涉及外部准入/其它","dev_mode":"自主研发/联合开发/委托研发/技术引进许可/二次开发/其它","concurrent_dev":"无/招标专用版本/OEM客户定制版本","online_relation":"不替代/并行后替代/立即替代/其它","product_name":"已确定：XX 或 暂未确定","product_model":"已确定：XX 或 暂未确定","project_code":"已确定：XX 或 暂未确定"},
  "overview": {"summary":"产品概述：基本功能、组成形态、名称和型号","functions":["功能需求，可按子系统/模块或软硬件分开"],"non_functions":["非功能需求：使用环境、性能、可靠性、安全性等"],"background":"项目背景","dev_type":"核心技术类/预研产品类/重点产品类/升级产品类/技术支持类","dev_type_note":"分类补充说明"},
  "competition": {"positioning":"市场定位","key_factors":[{"factor":"市场价位/功能指标/人机界面/工业设计/质量可靠性","desc":"关键点说明","priority":"高/中/低"}],"competitors":[{"name":"竞品名或 待调研竞品","overview":"核心功能与优劣势分析","differentiation":"差异化策略"}],"opportunity_risks":[{"risk_type":"政策/需求/市场/竞争/实施/进度/兼容性/知识产权/人员流失/器件供应","point":"具体风险点","mitigation":"规避措施"}],"capacity":"市场容量与份额分析"},
  "feasibility": {"standards":[{"code":"标准编号","name":"标准名称"}],"features":"产品特点","hardware":"硬件设计思路","software":"软件设计思路","structure":"结构设计思路","difficulties":"重点与难点技术"},
  "dev_plan": {"phases":[{"phase":"Charter开发阶段/策划阶段/设计输入/设计开发阶段/验证与确认阶段/注册与发布阶段","time":"起始完成时间","content":"主要工作内容及完成标志"}],"quality_goals":["质量目标"],"staffing":[{"role":"岗位","count":1,"load":"12"}]},
  "cost_budget": {"total":"合计金额（万元）","items":[{"no":"01","category":"预算支出类别","amount":"金额","note":"说明"}]},
  "risk_control": {"market":[{"risk":"风险点","mitigation":"防控措施"}],"technical":[...],"registration":[...],"implementation":[...]},
  "proposal": {"benefits":"对产品线/技术积累/竞争力/品牌形象的益处综合描述","priority":"高/中/低","start_condition":"项目启动条件","start_date":"建议启动日期"},
  "conclusion": [{"item":"本项目与公司发展方向的一致","checked":false},{"item":"市场分析准确","checked":false},{"item":"关键技术可以实现","checked":false},{"item":"开发进度的合理可行","checked":false},{"item":"项目资源可以保证","checked":false},{"item":"开发完成的时间可以满足市场要求","checked":false},{"item":"项目验收标准明确","checked":false}]
}`;

function buildSystemPrompt(template) {
  const common = [
    '你必须：',
    '1. 严格区分信息来源：用户描述中明确提供的信息可直接使用；由你推导的内容属于 AI 分析；无法确认的信息必须标注「待确认」；属于你的推测必须标注「AI推测」。',
    '2. 严禁编造以下内容：市场规模、用户数量、市场增长率、竞品营收、竞品价格、法规条款、真实企业数据、成本金额、人员工作量。没有可靠依据时以占位符标注，不要给出具体数字。'
  ];
  if (template === 'charter') {
    return [
      '你是一名资深研发项目管理专家，负责根据产品描述撰写《立项报告》初稿。',
      '文档结构模板（医疗/硬件产品立项报告，共 8 章）固定如下，必须严格按此章节标题、层级与顺序输出，不得增删章节或调整顺序：',
      '1 项目简介（首页信息勾选表 + 1.1 产品概述 / 1.2 功能需求 / 1.3 非功能需求 / 1.4 项目背景 / 1.5 开发类型）',
      '2 竞争分析（2.1 市场定位 / 2.2 关键竞争要素说明 / 2.3 主要竞争对手分析 / 2.4 市场机遇与风险分析 / 2.5 市场容量与份额分析）',
      '3 技术可行性分析（3.1 参考法规及标准 / 3.2 产品特点 / 3.3 硬件设计思路 / 3.4 软件设计思路 / 3.5 结构设计思路 / 3.6 重点与难点技术）',
      '4 开发计划（4.1 总体目标 / 4.2 质量目标 / 4.3 项目人员）',
      '5 成本预算',
      '6 风险分析及风险防控（6.1 市场 / 6.2 技术 / 6.3 产品注册 / 6.4 实施风险及防控）',
      '7 立项建议',
      '8 立项结论（固定 7 个勾选项）',
      ...common,
      '3. 模板中暂缺的信息：以「【待补充：需补充的内容说明】」占位，明确说明需要用户补充什么；禁止虚构填充。',
      '4. 竞争分析：无可靠竞品信息时输出竞品分析框架/待调研竞品并标注「AI推测」；市场容量与份额无可靠来源时写「待确认」。',
      '5. 参考法规及标准：须与产品实际类别匹配。示例：医用电气产品可参考 GB 9706.1-2020（安全通用要求）、YY 9706.102-2021（电磁兼容）、GB/T 42062-2022（风险管理）、GB/T 16886 系列（生物学评价）等；非医疗产品按其领域给出或以【待补充】占位，不得虚构标准编号。',
      '6. 成本预算：预算科目为基础：' + BUDGET_CATEGORIES.join('、') + '；用户未提供金额时 amount 以【待补充】占位，不得编造。',
      '7. 项目人员：可参考岗位：项目经理、系统设计、硬件设计、软件测试、机械结构设计、工业设计、法规工程师、临床工程师、整机测试、风险管理、设计转换工程师、文控、生产代表、财务代表、市场业务代表、用户服务业务代表、采购代表、质检工程师；按产品实际调整，人数/工作量无法确定时以【待补充】标注。',
      '8. 开发阶段固定为：' + CHARTER_PHASES.join('、') + '。',
      '9. conclusion 必须包含固定 7 项且文字一字不改，仅当用户描述明确支持某项时才置 checked:true，默认全部 false。',
      '10. 内容专业、结构完整、语言简练，表格字段填字符串或数组。',
      '11. ' + CHARTER_SCHEMA
    ].join('\n');
  }
  const ent = getEnterpriseTemplate(template);
  if (ent) {
    return [
      '你是一名资深研发产品经理，负责根据产品描述撰写《' + ent.name.replace(/（.*）/, '') + '》初稿（企业标准模板 ' + ent.doc_number + ' ' + ent.version + '）。',
      '文档结构模板固定如下，必须严格按此章节标题、层级与顺序输出，不得增删章节、不得调整顺序、不得修改标题名称：',
      ent.structureText,
      ...common,
      ...ent.rules,
      '8. 需求覆盖：不适用的小节填写「不适用」或「暂无」并说明原因，禁止留空；无法确认的信息以「【待补充：说明】」占位，禁止虚构。',
      '9. 内容专业、结构完整、语言简练，表格字段填字符串或数组。',
      '10. ' + ent.schema
    ].join('\n');
  }
  return [
    '你是一名资深产品经理，负责根据产品描述撰写专业的 PRD（产品需求文档）初稿。',
    ...common,
    '3. 竞争分析：如果没有可靠的竞品信息，可给出「竞品分析框架 / 待调研竞品」并标注「AI推测」，不得编造真实企业的经营数据。',
    '4. 法规与合规：只做方向性风险提示，不得虚构具体法规条款编号；无法判断时写「待人工确认」。',
    '5. 技术方案均属建议，正文请自然包含「AI建议，需研发确认」的口径。',
    '6. 内容专业、结构完整、语言简练，表格字段填字符串，列表字段填字符串数组。',
    '7. ' + SCHEMA_HINT
  ].join('\n');
}

function buildUserPrompt(desc, fields) {
  const parts = ['【产品描述】\n' + (desc || '').trim()];
  const map = { '产品名称': fields.name, '目标用户': fields.users, '使用场景': fields.scenes, '核心问题': fields.problem, '核心功能': fields.features, '商业模式/价格': fields.biz, '其他要求': fields.other };
  const extras = Object.keys(map).filter(k => (map[k] || '').trim());
  if (extras.length) {
    parts.push('【用户提供的结构化补充信息】\n' + extras.map(k => k + '：' + map[k].trim()).join('\n'));
  }
  parts.push('请基于以上信息生成完整 PRD JSON。用户提供的信息属于「用户提供」，你的分析不得与其矛盾。');
  return parts.join('\n\n');
}

const SECTION_KEYS = {
  'project_overview': '项目概述', 'user_analysis': '用户需求分析', 'product_positioning': '产品定位',
  'product_requirements': '产品需求', 'functional_requirements': '功能需求详细说明', 'market_opportunity': '市场机会',
  'competitor_analysis': '竞争分析', 'technical_requirements': '技术需求', 'non_functional_requirements': '非功能需求',
  'compliance_risks': '法规与合规风险', 'risk_analysis': '风险分析', 'mvp_plan': 'MVP版本规划'
};

function buildSectionPrompt(secKey, desc, fields, template) {
  const title = getSectionTitle(secKey, template) || secKey;
  let extra;
  if (template === 'charter') {
    extra = secKey === 'overview'
      ? '根对象包含 "doc_info"（首页信息勾选表，选项值须从模板选项中选取）与 "overview" 两个键（结构与整体 schema 一致）'
      : '根对象只包含键 "' + secKey + '"（结构与整体 schema 中该章节一致）';
    if (secKey === 'conclusion') extra += '，conclusion 数组必须包含固定 7 项且文字一字不改';
  } else {
    extra = '根对象只包含键 "' + secKey + '"（结构与整体 schema 中该章节一致）';
  }
  return buildUserPrompt(desc, fields) +
    '\n\n本次只需重新生成「' + title + '」章节。输出严格 JSON，' + extra + '，不要输出其他章节，不要用 markdown 代码块。';
}

/* ============ 分章并行生成 ============ */
/* 并发池：以 limit 并发度执行 tasks，任一任务抛错不中断其他任务；全部结束后若有过错则抛出第一个 */
async function runPool(items, limit, worker) {
  const results = new Array(items.length);
  let firstErr = null;
  let idx = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (idx < items.length) {
      const i = idx++;
      try {
        results[i] = await worker(items[i], i);
      } catch (e) {
        if (!firstErr) firstErr = e;
      }
    }
  });
  await Promise.all(runners);
  if (firstErr) throw firstErr;
  return results;
}

/* 分章并行生成整份 PRD JSON：每次调用只产出一个章节，单章失败独立重试一次、不影响其他章节。
   返回 { json, failed: [{key,title,error}] }；取消（signal 中止）时整体抛出取消错误。 */
async function generateChaptersParallel(cfg, desc, fields, template, opts) {
  opts = opts || {};
  const secs = getSections(template);
  const sys = opts.buildSystem ? opts.buildSystem() : buildSystemPrompt(template);
  const json = {};
  const failed = [];
  let done = 0;
  await runPool(secs, opts.concurrency || 3, async (sec) => {
    const key = sec.key;
    let data = null, lastErr = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        if (opts.onChapterStart) opts.onChapterStart(sec, attempt, done, secs.length);
        const r = await llmJson(cfg, [
          { role: 'system', content: sys },
          { role: 'user', content: buildSectionPrompt(key, desc, fields, template) + (opts.extraUser || '') }
        ], { timeout: 300000, signal: opts.signal });
        data = (template === 'charter' && key === 'overview') ? r : r[key];
        if (!data) throw new Error('AI 未返回该章节内容');
        break;
      } catch (e) {
        if (e.cancelled || (opts.signal && opts.signal.aborted)) throw e;
        lastErr = e;
      }
    }
    if (!data) {
      failed.push({ key: key, title: sec.title, error: lastErr ? lastErr.message : '' });
      return;
    }
    /* charter 的 overview 章节根对象含 doc_info + overview，合并到根级以对齐单次生成时的 buildSectionsFromJson 行为 */
    if (template === 'charter' && key === 'overview' && data && typeof data === 'object') {
      json.doc_info = data.doc_info || {};
      json.overview = data.overview || data;
      if (data.product_name) json.product_name = data.product_name;
    } else {
      json[key] = data;
    }
    done++;
    if (opts.onChapterDone) opts.onChapterDone(sec, done, secs.length);
  });
  return { json: json, failed: failed };
}

/* 检测 PRD 中缺失（生成失败）的章节键，供自动补齐使用；企业模板结构与内置不同，跳过 */
function getMissingSectionKeys(prd) {
  const template = prd.template || 'default';
  if (template === 'enterprise' || !prd.json) return [];
  return getSections(template).filter(s => !s.fixed && !prd.json[s.key]).map(s => s.key);
}

/* ============ PRD 渲染（JSON -> HTML） ============ */
const SECTIONS = [
  { key: 'project_overview', no: '01', title: '项目概述' },
  { key: 'user_analysis', no: '02', title: '用户需求分析' },
  { key: 'product_positioning', no: '03', title: '产品定位' },
  { key: 'product_requirements', no: '04', title: '产品需求' },
  { key: 'functional_requirements', no: '05', title: '功能需求详细说明' },
  { key: 'market_opportunity', no: '06', title: '市场机会' },
  { key: 'competitor_analysis', no: '07', title: '竞争分析' },
  { key: 'technical_requirements', no: '08', title: '技术需求' },
  { key: 'non_functional_requirements', no: '09', title: '非功能需求' },
  { key: 'compliance_risks', no: '10', title: '法规与合规风险' },
  { key: 'risk_analysis', no: '11', title: '风险分析' },
  { key: 'mvp_plan', no: '12', title: 'MVP版本规划' }
];

function h3(t) { return '<h3>' + esc(t) + '</h3>'; }
function para(t) { return '<p>' + esc(t) + '</p>'; }
function asList(v) {
  if (v == null || v === '') return [];
  if (Array.isArray(v)) return v.map(x => typeof x === 'string' ? x : Object.values(x || {}).filter(y => typeof y === 'string').join('：')).filter(Boolean);
  return [String(v)];
}
function ul(items) { if (!items.length) return ''; return '<ul>' + items.map(i => '<li>' + esc(i) + '</li>').join('') + '</ul>'; }
function ol(items) { if (!items.length) return ''; return '<ol>' + items.map(i => '<li>' + esc(i) + '</li>').join('') + '</ol>'; }
function tbl(headers, rows) {
  if (!rows.length) return para('待确认');
  const thead = '<tr>' + headers.map(x => '<th>' + esc(x) + '</th>').join('') + '</tr>';
  const tbody = rows.map(r => '<tr>' + r.map(c => '<td>' + esc(c == null || c === '' ? '待确认' : c) + '</td>').join('') + '</tr>').join('');
  return '<table><thead>' + thead + '</thead><tbody>' + tbody + '</tbody></table>';
}
function secBadge(text) { return '<div><span class="badge-note">' + esc(text) + '</span></div>'; }
function objVal(o, k, fb) { return (o && typeof o === 'object' && o[k] != null && o[k] !== '') ? o[k] : (fb || ''); }
function listVal(o, k) { return o && typeof o === 'object' ? asList(o[k]) : []; }

const RENDERERS = {
  project_overview(d) {
    const o = d || {};
    return h3('产品定位') + para(objVal(o, 'positioning', '待确认')) +
      h3('项目背景') + para(objVal(o, 'background', '待确认')) +
      h3('项目目标') + ul(listVal(o, 'goals')) +
      h3('产品价值') + ul(listVal(o, 'value')) +
      h3('项目范围') + ul(listVal(o, 'scope'));
  },
  user_analysis(d) {
    const o = d || {};
    let personas = Array.isArray(o.personas) ? o.personas : [];
    let ph = '';
    if (personas.length) ph = personas.map(p =>
      '<ul><li><strong>' + esc(objVal(p, 'name', '用户画像')) + '</strong>：' + esc(objVal(p, 'desc', '待确认')) + '</li></ul>').join('');
    return h3('目标用户') + para(objVal(o, 'target_users', '待确认')) +
      h3('用户画像') + (ph || para('待确认')) +
      h3('用户痛点') + ul(listVal(o, 'pain_points')) +
      h3('用户需求') + ul(listVal(o, 'needs')) +
      h3('使用场景') + ul(listVal(o, 'scenarios')) +
      h3('用户使用流程') + ol(listVal(o, 'flow'));
  },
  product_positioning(d) {
    const o = d || {};
    return h3('核心用户') + para(objVal(o, 'core_users', '待确认')) +
      h3('核心问题') + para(objVal(o, 'core_problem', '待确认')) +
      h3('核心价值') + para(objVal(o, 'core_value', '待确认')) +
      h3('产品定位') + para(objVal(o, 'positioning', '待确认')) +
      h3('差异化方向') + ul(listVal(o, 'differentiation'));
  },
  product_requirements(d) {
    const arr = Array.isArray(d) ? d : [];
    if (!arr.length) return para('待确认');
    return arr.map(g => {
      const kids = Array.isArray(g.children) ? g.children : [];
      const lines = kids.map(k => '<li><strong>' + esc(objVal(k, 'name', '')) + '</strong>' + (k.desc ? '：' + esc(k.desc) : '') + '</li>').join('');
      return '<h3>' + esc(objVal(g, 'name', '功能模块')) + '</h3><ul>' + (lines || '<li>待确认</li>') + '</ul>';
    }).join('');
  },
  functional_requirements(d) {
    const arr = Array.isArray(d) ? d : [];
    if (!arr.length) return para('待确认');
    const rows = arr.map(f => [
      objVal(f, 'feature', ''), objVal(f, 'description', ''), objVal(f, 'user_story', ''),
      objVal(f, 'input', ''), objVal(f, 'output', ''), asList(f.acceptance).join('；')
    ]);
    return tbl(['功能', '功能描述', '用户故事', '输入', '输出', '验收标准'], rows);
  },
  market_opportunity(d) {
    const o = d || {};
    return secBadge('本章节中涉及市场规模、增长率等数字若无可靠来源均已标注「待确认」，不得作为事实引用。') +
      h3('市场需求') + para(objVal(o, 'demand', '待确认')) +
      h3('行业趋势') + ul(listVal(o, 'trends')) +
      h3('市场机会') + para(objVal(o, 'opportunity', '待确认')) +
      h3('用户增长机会') + para(objVal(o, 'growth', '待确认')) +
      h3('商业机会') + para(objVal(o, 'business', '待确认'));
  },
  competitor_analysis(d) {
    const arr = Array.isArray(d) ? d : [];
    const head = secBadge('以下竞品信息若无可靠来源，均为基于产品描述推导的分析框架（AI推测），不构成对任何真实企业经营数据的描述，正式使用前请自行调研核实。');
    if (!arr.length) return head + para('暂无可靠竞品信息，建议开展竞品调研。待确认');
    const rows = arr.map(c => [
      objVal(c, 'name', '待调研竞品'), objVal(c, 'features', ''), objVal(c, 'strengths', ''),
      objVal(c, 'weaknesses', ''), objVal(c, 'users', ''), objVal(c, 'differentiation', '')
    ]);
    return head + tbl(['竞品', '核心功能', '优势', '劣势', '用户群', '差异化机会'], rows);
  },
  technical_requirements(d) {
    const o = d || {};
    const rows = [
      ['前端需求', listVal(o, 'frontend')], ['后端需求', listVal(o, 'backend')],
      ['数据库需求', listVal(o, 'database')], ['API需求', listVal(o, 'api')],
      ['AI能力需求', listVal(o, 'ai')], ['第三方服务', listVal(o, 'third_party')],
      ['安全要求', listVal(o, 'security')], ['性能要求', listVal(o, 'performance')],
      ['权限要求', listVal(o, 'permission')]
    ].map(r => [r[0], r[1].join('；') || '待确认']);
    return secBadge('以下技术方案均为 AI建议，需研发确认 后方可作为实施依据。') + tbl(['类别', '说明'], rows);
  },
  non_functional_requirements(d) {
    const o = d || {};
    const rows = [['性能', 'performance'], ['安全', 'security'], ['稳定性', 'stability'], ['可扩展性', 'scalability'],
    ['权限', 'permission'], ['数据安全', 'data_security'], ['日志', 'logging'], ['审计', 'audit']]
      .map(r => [r[0], objVal(o, r[1], '待确认')]);
    return tbl(['需求项', '要求说明'], rows);
  },
  compliance_risks(d) {
    const arr = Array.isArray(d) ? d : [];
    const head = secBadge('本章节仅为方向性提示，不构成法律意见；具体法规条款请咨询法务或专业人士（待人工确认）。');
    if (!arr.length) return head + para('暂未识别到明确合规风险，待人工确认。');
    const rows = arr.map(c => [objVal(c, 'type', ''), objVal(c, 'desc', ''), objVal(c, 'level', '待确认'), objVal(c, 'note', '')]);
    return head + tbl(['风险类型', '说明', '等级', '备注'], rows);
  },
  risk_analysis(d) {
    const arr = Array.isArray(d) ? d : [];
    if (!arr.length) return para('待确认');
    const rows = arr.map(c => [objVal(c, 'risk', ''), objVal(c, 'level', '待确认'), objVal(c, 'desc', ''), objVal(c, 'mitigation', '')]);
    return tbl(['风险', '风险等级', '风险描述', '应对建议'], rows);
  },
  mvp_plan(d) {
    const o = d || {};
    return h3('P0（必须实现）') + ul(listVal(o, 'p0')) +
      h3('P1（建议实现）') + ul(listVal(o, 'p1')) +
      h3('P2（后续实现）') + ul(listVal(o, 'p2')) +
      h3('MVP 功能范围建议') + para(objVal(o, 'summary', '待确认'));
  }
};

/* ============ 模板体系 ============ */
const DEFAULT_TEMPLATE = 'default'; // 「默认 PRD」12 章通用结构为默认模板（未选择过模板时初始显示与生成都用它）

/* 输入框「模板 / 详细程度」pill 菜单可选项元数据（name=菜单与 pill 显示名，desc=菜单内说明） */
const TPL_OPTIONS = [
  { v: 'charter', name: '立项报告', desc: 'BDMB-YF-162 · 固定 8 章结构' },
  { v: 'urs', name: '用户需求PRD', desc: 'BDMB-YF-001 · 用户需求说明书' },
  { v: 'srs', name: '产品需求PRD', desc: 'BDMB-YF-002 · 产品需求文档' },
  { v: 'default', name: '默认 PRD', desc: '12 章通用 PRD 结构' }
];
const DETAIL_OPTIONS = [
  { v: '简洁', name: '简洁', desc: '要点式输出，篇幅最短' },
  { v: '标准', name: '标准', desc: '均衡详略，推荐日常使用' },
  { v: '详细', name: '详细', desc: '展开论述，含示例与边界说明' },
  { v: '深度', name: '深度', desc: '逐章深入分析，篇幅最长' }
];

/* --- 立项报告模板（固定 8 章，顺序不可变） --- */
const CHARTER_SECTIONS = [
  { key: 'overview', no: '1', title: '项目简介' },
  { key: 'competition', no: '2', title: '竞争分析' },
  { key: 'feasibility', no: '3', title: '技术可行性分析' },
  { key: 'dev_plan', no: '4', title: '开发计划' },
  { key: 'cost_budget', no: '5', title: '成本预算' },
  { key: 'risk_control', no: '6', title: '风险分析及风险防控' },
  { key: 'proposal', no: '7', title: '立项建议' },
  { key: 'conclusion', no: '8', title: '立项结论' }
];
const SECTION_KEYS_CHARTER = {
  overview: '项目简介', competition: '竞争分析', feasibility: '技术可行性分析', dev_plan: '开发计划',
  cost_budget: '成本预算', risk_control: '风险分析及风险防控', proposal: '立项建议', conclusion: '立项结论'
};
const DOC_FORM_FIELDS = [
  { label: '1．项目类别', key: 'project_category', options: ['新产品', '在线产品改进升级', '其它'] },
  { label: '2．产品类型', key: 'product_type', options: ['整机', '模块', '附件', '部件', '其它'] },
  { label: '3．销售区域', key: 'sales_regions', multi: true, options: ['中国', '美国', '加拿大', '巴西', '阿根廷', '墨西哥', '澳大利亚', '日本', '韩国', '中国台湾', '泰国', '印度尼西亚', '马来西亚', '越南', '印度', '以色列', '阿联酋', '沙特', '俄罗斯', '其它'] },
  { label: '4．产品准入', key: 'market_access', options: ['医疗器械注册', '医疗器械备案', '电子电气产品认证', '非医疗产品合规评估', '不涉及外部准入', '其它'] },
  { label: '5．开发方式', key: 'dev_mode', options: ['自主研发', '联合开发', '委托研发', '技术引进/许可', '二次开发', '其它'] },
  { label: '6．同期开发需求', key: 'concurrent_dev', options: ['无', '招标专用版本', 'OEM客户定制版本'] },
  { label: '7．与在线关系', key: 'online_relation', options: ['不替代', '并行后替代', '立即替代', '其它'] },
  { label: '8．产品名称', key: 'product_name' },
  { label: '9．产品型号', key: 'product_model' },
  { label: '10．项目代码', key: 'project_code' }
];
const CONCLUSION_ITEMS = ['本项目与公司发展方向的一致', '市场分析准确', '关键技术可以实现', '开发进度的合理可行', '项目资源可以保证', '开发完成的时间可以满足市场要求', '项目验收标准明确'];
const DEV_TYPE_DEFS = [
  '（一）核心技术类：提升产品竞争力和公司技术影响力的产品技术。主要考核指标：完成时间、发明专利数、重要期刊文章数、标准化工作。',
  '（二）预研产品类：符合行业发展趋势的新技术或新产品。主要考核指标：完成时间、功能性能要求、关键指标领先性、市场推广工作、市场推广效益、费用控制要求、文档要求。',
  '（三）重点产品类：对公司事业板块市场开拓有重大战略意义的产品。主要考核指标：完成时间、功能性能要求、关键指标领先性、市场推广工作、市场推广效益、费用控制要求、文档要求。',
  '（四）升级产品类：在已有产品技术平台下的产品线延伸性新产品。主要考核指标：完成时间、功能性能要求、市场推广工作、市场推广效益、费用控制要求、当年投入产出比、文档要求。',
  '（五）技术支持类：对现有产品的功能更改、缺陷修正、性能升级等工作。主要考核指标：费用控制要求、效益评估指标、服务满意度、文档要求。'
];
const BUDGET_CATEGORIES = ['设备购置费', '材料费', '差旅费', '咨询服务费', '低值易耗品', '招待费', '培训费', '商标专利费', '设计费', '检验检测费', '委托开发费', '试模改模费', '临床试验费', '项目奖', '维修费', '工装夹具费', '其他'];
const CHARTER_PHASES = ['Charter开发阶段', '策划阶段', '设计输入', '设计开发阶段', '验证与确认阶段', '注册与发布阶段'];

function ckbRow(options, selected) {
  return options.map(o => (selected.indexOf(o) >= 0 ? '☑ ' : '□ ') + esc(o)).join('　');
}
function riskTable(pairs) {
  const rows = (Array.isArray(pairs) ? pairs : []).map(p => [objVal(p, 'risk', '待确认'), objVal(p, 'mitigation', '【待补充：防控措施】')]);
  return tbl(['风险点', '防控 / 规避措施'], rows);
}
const CHARTER_RENDERERS = {
  overview(json) {
    const di = (json && json.doc_info && typeof json.doc_info === 'object') ? json.doc_info : {};
    const ov = (json && json.overview && typeof json.overview === 'object') ? json.overview : {};
    const rows = DOC_FORM_FIELDS.map(f => {
      let val;
      if (f.multi) {
        const arr = asList(di[f.key]);
        val = ckbRow(f.options, arr) || '【待补充】';
      } else if (f.options) {
        const sel = String(di[f.key] || '').trim();
        if (sel && f.options.indexOf(sel) < 0) val = '☑ ' + esc(sel);
        else val = ckbRow(f.options, sel ? [sel] : []);
      } else {
        val = esc(di[f.key] || '【待补充：' + f.label.replace(/^\d+．/, '') + '】');
      }
      return '<tr><th style="white-space:nowrap">' + esc(f.label) + '</th><td>' + val + '</td></tr>';
    }).join('');
    const staffingIntro = '';
    return '<table><tbody>' + rows + '</tbody></table>' + staffingIntro +
      h3('1.1 产品概述') + para(objVal(ov, 'summary', '【待补充：产品基本功能、组成形态、名称和型号】')) +
      h3('1.2 功能需求') + (listVal(ov, 'functions').length ? ul(listVal(ov, 'functions')) : para('【待补充：主要功能定义】')) +
      h3('1.3 非功能需求') + (listVal(ov, 'non_functions').length ? ul(listVal(ov, 'non_functions')) : para('【待补充：使用环境、性能指标、可靠性等】')) +
      h3('1.4 项目背景') + para(objVal(ov, 'background', '【待补充：项目启动背景及与公司战略的关系】')) +
      h3('1.5 开发类型') +
      '<p>' + DEV_TYPE_DEFS.map(x => esc(x)).join('</p><p>') + '</p>' +
      '<p><strong>本项目属于' + esc(objVal(ov, 'dev_type', '【待补充：开发类型】')) + '类开发。</strong>' + (objVal(ov, 'dev_type_note') ? esc(ov.dev_type_note) : '') + '</p>';
  },
  competition(d) {
    const o = d || {};
    const kf = (Array.isArray(o.key_factors) ? o.key_factors : []).map(k => [objVal(k, 'factor', ''), objVal(k, 'desc', ''), objVal(k, 'priority', '待确认')]);
    const cp = (Array.isArray(o.competitors) ? o.competitors : []).map(c => [objVal(c, 'name', '待调研竞品'), objVal(c, 'overview', ''), objVal(c, 'differentiation', '')]);
    return secBadge('竞品信息若无可靠来源均为分析框架（AI推测），不得编造真实企业经营数据；市场容量数字无可靠来源时必须以【待确认】或【待补充】标注。') +
      h3('2.1 市场定位') + para(objVal(o, 'positioning', '【待补充：细分目标市场与预期地位】')) +
      h3('2.2 关键竞争要素说明') + (kf.length ? tbl(['竞争要素', '说明', '优先级'], kf) : para('【待补充：价位、功能指标、人机界面、工业设计、质量可靠性等要素及优先级】')) +
      h3('2.3 主要竞争对手分析') + (cp.length ? tbl(['竞争对手', '分析', '差异化策略'], cp) : para('【待补充：至少两家竞争对手及差异化策略；若无竞争性对手应说明原因】')) +
      h3('2.4 市场机遇与风险分析') + (Array.isArray(o.opportunity_risks) && o.opportunity_risks.length ? tbl(['风险类别', '风险点', '规避措施'], o.opportunity_risks.map(r => [objVal(r, 'risk_type', ''), objVal(r, 'point', ''), objVal(r, 'mitigation', '')])) : para('【待补充：政策/需求/竞争/知识产权等风险点及规避措施】')) +
      h3('2.5 市场容量与份额分析') + para(objVal(o, 'capacity', '【待补充：基础数据及来源；信息不足时此项可暂缺并说明】'));
  },
  feasibility(d) {
    const o = d || {};
    const std = (Array.isArray(o.standards) ? o.standards : []).map(s => [objVal(s, 'code', '待确认'), objVal(s, 'name', '')]);
    return secBadge('参考法规及标准需与产品实际类别匹配；示例标准（如 GB 9706.1-2020 医用电气设备安全通用要求）仅适用于医用电气产品，不适用时请按产品领域补充或标注【待补充】。') +
      h3('3.1 参考法规及标准') + (std.length ? tbl(['法规/标准编号', '法规/标准名称'], std) : para('【待补充：适用的法规及标准清单】')) +
      h3('3.2 产品特点') + para(objVal(o, 'features', '【待补充】')) +
      h3('3.3 硬件设计思路') + para(objVal(o, 'hardware', '【待补充】')) +
      h3('3.4 软件设计思路') + para(objVal(o, 'software', '【待补充】')) +
      h3('3.5 结构设计思路') + para(objVal(o, 'structure', '【待补充】')) +
      h3('3.6 重点与难点技术') + para(objVal(o, 'difficulties', '【待补充】'));
  },
  dev_plan(d) {
    const o = d || {};
    let phases = Array.isArray(o.phases) && o.phases.length ? o.phases : CHARTER_PHASES.map(p => ({ phase: p }));
    const ph = phases.map(p => [objVal(p, 'phase', ''), objVal(p, 'time', '【待补充：起始完成时间】'), objVal(p, 'content', '【待补充：主要工作内容及完成标志】')]);
    let staff = Array.isArray(o.staffing) ? o.staffing : [];
    let totalRow = '';
    if (staff.length) {
      let cnt = 0, load = 0, okC = true, okL = true;
      staff.forEach(s => {
        const c = parseInt(s.count, 10); if (isNaN(c)) okC = false; else cnt += c;
        const l = parseFloat(s.load); if (isNaN(l)) okL = false; else load += l;
      });
      totalRow = '<tr><th>合计：</th><th>' + (okC ? cnt : '待确认') + '</th><th>' + (okL ? load : '待确认') + '</th></tr>';
    }
    return secBadge('人员配置与工作量、阶段时间均为 AI 建议草案，需项目负责人与各专业模块确认；无法确定处已标注【待补充】。') +
      h3('4.1 总体目标') + tbl(['阶段', '起始完成时间', '主要工作内容及完成标志'], ph) +
      h3('4.2 质量目标') + (listVal(o, 'quality_goals').length ? ul(listVal(o, 'quality_goals')) : para('【待补充：结果质量目标与过程质量目标】')) +
      h3('4.3 项目人员') + (staff.length ? tbl(['人员', '人数（人）', '工作量(人.月)'], staff.map(s => [objVal(s, 'role', ''), objVal(s, 'count', '待确认'), objVal(s, 'load', '待确认')])).replace('</tbody></table>', totalRow + '</tbody></table>') : para('【待补充：人员配置计划】'));
  },
  cost_budget(d) {
    const o = d || {};
    let items = Array.isArray(o.items) ? o.items : [];
    const rows = items.map((it, i) => [objVal(it, 'no', String(i + 1).padStart(2, '0')), objVal(it, 'category', ''), objVal(it, 'amount', '【待补充】'), objVal(it, 'note', '')]);
    const total = objVal(o, 'total', '待确认');
    return secBadge('成本金额必须由用户提供或经财务评估，AI 不得编造具体金额；无法确认的科目金额以【待补充】标注（可填 0 表示暂不投入）。模板科目：' + BUDGET_CATEGORIES.join('、') + '。') +
      (rows.length ? tbl(['序号', '预算支出类别', '经费（万元）', '说明'], rows) : para('【待补充：按模板科目列支出预算】')) +
      '<p><strong>合计（直接费用+间接费用）：</strong>' + esc(total) + ' 万元</p>';
  },
  risk_control(d) {
    const o = d || {};
    return h3('6.1 市场风险及防控') + riskTable(o.market) +
      h3('6.2 技术风险及防控') + riskTable(o.technical) +
      h3('6.3 产品注册风险及防控') + riskTable(o.registration) +
      h3('6.4 实施风险及防控') + riskTable(o.implementation);
  },
  proposal(d) {
    const o = d || {};
    return h3('综合效益') + para(objVal(o, 'benefits', '【待补充：对产品线、技术积累、竞争力、品牌形象的益处】')) +
      '<p><strong>项目优先级：</strong>' + esc(objVal(o, 'priority', '待确认')) + '（高 / 中 / 低）</p>' +
      '<p><strong>启动条件：</strong>' + esc(objVal(o, 'start_condition', '【待补充】')) + '</p>' +
      '<p><strong>建议启动日期：</strong>' + esc(objVal(o, 'start_date', '【待补充】')) + '</p>';
  },
  conclusion(d) {
    const arr = Array.isArray(d) ? d : [];
    const checkedMap = {};
    arr.forEach(c => { if (c && c.item) checkedMap[c.item] = !!c.checked; });
    return secBadge('结论项为固定模板清单，由立项评审会议最终勾选确认；以下勾选状态为 AI 根据描述给出的建议（AI推测），需人工评审确认。') +
      '<ul>' + CONCLUSION_ITEMS.map(it => '<li>' + (checkedMap[it] ? '☑ ' : '□ ') + esc(it) + '</li>').join('') + '</ul>';
  }
};

/* 企业级模板（用户需求PRD urs / 产品需求PRD srs）由 templates-enterprise.js 提供 */
function getEnterpriseTemplate(template) {
  return (window.ENTERPRISE_TEMPLATES && window.ENTERPRISE_TEMPLATES[template]) || null;
}
function getSections(template) {
  const ent = getEnterpriseTemplate(template);
  if (ent) return ent.sections;
  return template === 'charter' ? CHARTER_SECTIONS : SECTIONS;
}
function getTemplateRenderers(template) {
  const ent = getEnterpriseTemplate(template);
  if (ent) return ent.renderers;
  return template === 'charter' ? CHARTER_RENDERERS : RENDERERS;
}
function getSectionTitle(key, template) {
  const secs = getSections(template);
  const hit = secs.find(s => s.key === key);
  if (hit) return hit.no + ' ' + hit.title;
  return template === 'charter' ? SECTION_KEYS_CHARTER[key] : SECTION_KEYS[key];
}

function docTitleSuffix(template) {
  const ent = getEnterpriseTemplate(template);
  if (ent) return ent.suffix;
  return template === 'charter' ? ' 立项报告' : (template === 'enterprise' ? ' —— 用户需求说明书' : ' —— PRD 产品需求文档');
}

function renderPrdHtml(prd) {
  const template = prd.template || 'default';
  const name = prd.product_name || prd.name || '未命名产品';
  let html = '<h1 id="docTitle">' + esc(name) + esc(docTitleSuffix(template)) + '</h1>';
  html += '<div class="doc-meta">生成日期：' + fmtDate(prd.createdAt) + '　·　最近修改：' + fmtDate(prd.updatedAt) + '　·　由 AI PRD 助手生成（初稿，请人工复核）</div>';
  for (const s of getSections(template)) {
    const renderers = getTemplateRenderers(template);
    let body = (prd.sections && prd.sections[s.key]) || '';
    if (!body && renderers[s.key] && renderers[s.key].fixed) body = renderers[s.key](null); /* 固定章节锁定文本 */
    if (!body) body = '<p>待确认</p>';
    html += '<section class="sec" id="sec-' + s.key + '" data-key="' + s.key + '">' +
      '<h2><span class="secno">' + s.no + '</span>' + esc(s.title) + '</h2>' +
      '<div class="sec-body">' + body + '</div></section>';
  }
  return html;
}

function buildSectionsFromJson(json, template) {
  const renderers = getTemplateRenderers(template);
  const sections = {};
  for (const s of getSections(template)) {
    let data = json ? (template === 'charter' && s.key === 'overview' ? json : json[s.key]) : null;
    let inner;
    if (!data && renderers[s.key] && renderers[s.key].fixed) {
      /* 固定章节：内容为模板锁定文本，不依赖 AI 输出 */
      inner = renderers[s.key](null);
    } else if (!data) inner = '<p>【待补充：本章节内容生成失败，请重新生成本章】</p>';
    else {
      try { inner = renderers[s.key](data); }
      catch (e) { inner = '<p>本章节渲染失败，请尝试重新生成本章。' + esc(e.message) + '</p>'; }
    }
    sections[s.key] = finalizeSectionHtml(inner);
  }
  return sections;
}

/* ============ 导出服务 ============ */
function getDocElement() { return $('prdDoc'); }

/* --- Markdown --- */
function inlineMd(node) {
  let out = '';
  node.childNodes.forEach(n => {
    if (n.nodeType === 3) { out += n.textContent; return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (tag === 'BR') { out += '\n'; return; }
    if (tag === 'STRONG' || tag === 'B') { out += '**' + inlineMd(n).trim() + '**'; return; }
    if (tag === 'EM' || tag === 'I') { out += '*' + inlineMd(n).trim() + '*'; return; }
    if (tag === 'CODE') { out += '`' + n.textContent + '`'; return; }
    if (tag === 'SPAN') { const c = n.classList.contains('tag'); out += (c ? '[' : '') + inlineMd(n) + (c ? ']' : ''); return; }
    out += inlineMd(n);
  });
  return out;
}
function htmlToMarkdown(root) {
  const lines = [];
  let olCounter = 0;
  root.childNodes.forEach(n => {
    if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) lines.push(t); return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (/^H[1-6]$/.test(tag)) { lines.push('#'.repeat(+tag[1]) + ' ' + inlineMd(n).trim()); }
    else if (tag === 'P') { lines.push(inlineMd(n).trim()); }
    else if (tag === 'UL') { n.querySelectorAll(':scope > li').forEach(li => lines.push('- ' + inlineMd(li).trim())); }
    else if (tag === 'OL') {
      olCounter = 0;
      n.querySelectorAll(':scope > li').forEach(li => { olCounter++; lines.push(olCounter + '. ' + inlineMd(li).trim()); });
    }
    else if (tag === 'DIV') { lines.push(htmlToMarkdown(n)); }
    else if (tag === 'TABLE') {
      const trs = Array.from(n.querySelectorAll('tr'));
      if (trs.length) {
        const cellTexts = tr => Array.from(tr.children).map(td => inlineMd(td).trim().replace(/\|/g, '\\|').replace(/\n/g, ' '));
        const hs = cellTexts(trs[0]);
        lines.push('| ' + hs.join(' | ') + ' |');
        lines.push('|' + hs.map(() => ' --- ').join('|') + '|');
        trs.slice(1).forEach(tr => lines.push('| ' + cellTexts(tr).join(' | ') + ' |'));
      }
    }
    else if (tag === 'SECTION') { lines.push(htmlToMarkdown(n)); }
  });
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n\n').replace(/\n{3,}/g, '\n\n') + '\n';
}
function exportMarkdown(prd) {
  const el = getDocElement().cloneNode(true);
  el.querySelectorAll('style,script').forEach(x => x.remove());
  const name = prd.product_name || '未命名产品';
  const md = '# ' + name + docTitleSuffix(prd.template || 'default') + '\n\n> 生成日期：' + fmtDate(prd.createdAt) + ' · 由 AI PRD 助手生成（初稿，请人工复核）\n\n' + htmlToMarkdown(el);
  downloadBlob(new Blob([md], { type: 'text/markdown;charset=utf-8' }), safeName(name) + '_PRD_' + todayStr() + '.md');
}

function downloadBlob(blob, filename) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
}

/* --- DOCX（零依赖生成：Stored ZIP + OOXML） --- */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xFFFFFFFF;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
  return (c ^ 0xFFFFFFFF) >>> 0;
}
function zipStore(files) { // files: [{name, data:Uint8Array}]
  const enc = new TextEncoder();
  const chunks = [], central = [];
  let offset = 0;
  const u16 = v => [v & 255, (v >> 8) & 255];
  const u32 = v => [v & 255, (v >>> 8) & 255, (v >>> 16) & 255, (v >>> 24) & 255];
  for (const f of files) {
    const nameB = enc.encode(f.name);
    const crc = crc32(f.data);
    const sz = f.data.length;
    const local = new Uint8Array([
      0x50, 0x4B, 0x03, 0x04, ...u16(20), ...u16(0x0800), ...u16(0),
      ...u16(0), ...u16(0x5821), ...u32(crc), ...u32(sz), ...u32(sz),
      ...u16(nameB.length), ...u16(0), ...nameB
    ]);
    chunks.push(local, f.data);
    central.push(new Uint8Array([
      0x50, 0x4B, 0x01, 0x02, ...u16(20), ...u16(20), ...u16(0x0800), ...u16(0),
      ...u16(0), ...u16(0x5821), ...u32(crc), ...u32(sz), ...u32(sz),
      ...u16(nameB.length), ...u16(0), ...u16(0), ...u16(0), ...u16(0),
      ...u32(0), ...u32(offset), ...nameB
    ]));
    offset += local.length + sz;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0);
  const eocd = new Uint8Array([
    0x50, 0x4B, 0x05, 0x06, ...u16(0), ...u16(0),
    ...u16(files.length), ...u16(files.length), ...u32(cdSize), ...u32(offset), ...u16(0)
  ]);
  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let p = 0;
  for (const c of [...chunks, ...central, eocd]) { out.set(c, p); p += c.length; }
  return out;
}
function xesc(s) {
  return String(s == null ? '' : s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/[\x00-\x08\x0B\x0C\x0E-\x1F]/g, '');
}
function dxRuns(node, fmt) {
  fmt = fmt || {};
  let out = '';
  node.childNodes.forEach(n => {
    if (n.nodeType === 3) {
      const t = n.textContent;
      if (!t) return;
      const rpr = (fmt.b ? '<w:b/>' : '') + (fmt.i ? '<w:i/>' : '');
      out += '<w:r>' + (rpr ? '<w:rPr>' + rpr + '</w:rPr>' : '') + '<w:t xml:space="preserve">' + xesc(t) + '</w:t></w:r>';
      return;
    }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (tag === 'BR') { out += '<w:r><w:br/></w:r>'; return; }
    const nf = {
      b: fmt.b || tag === 'STRONG' || tag === 'B' || tag === 'TH',
      i: fmt.i || tag === 'EM' || tag === 'I'
    };
    out += dxRuns(n, nf);
  });
  return out;
}
function dxPara(style, node, extraIndent) {
  let ppr = '';
  if (style || extraIndent) {
    ppr = '<w:pPr>' + (style ? '<w:pStyle w:val="' + style + '"/>' : '') +
      (extraIndent ? '<w:ind w:left="' + extraIndent + '"/>' : '') + '</w:pPr>';
  }
  const runs = dxRuns(node) || '<w:r><w:t xml:space="preserve"></w:t></w:r>';
  return '<w:p>' + ppr + runs + '</w:p>';
}
function dxTable(tableEl) {
  const trs = Array.from(tableEl.querySelectorAll('tr'));
  if (!trs.length) return '';
  const ncols = trs[0].children.length || 1;
  const borders = '<w:tblBorders>' + ['top', 'left', 'bottom', 'right', 'insideH', 'insideV']
    .map(s => '<w:' + s + ' w:val="single" w:sz="4" w:color="AAAAAA"/>').join('') + '</w:tblBorders>';
  let xml = '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/>' + borders + '</w:tblPr><w:tblGrid>' +
    Array(ncols).fill('<w:gridCol w:w="1200"/>').join('') + '</w:tblGrid>';
  for (const tr of trs) {
    xml += '<w:tr>';
    Array.from(tr.children).forEach(cell => {
      const isHead = cell.tagName === 'TH';
      const shd = isHead ? '<w:shd w:val="clear" w:fill="EEF0F8"/>' : '';
      xml += '<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>' + shd + '</w:tcPr>' + dxPara('', cell) + '</w:tc>';
    });
    xml += '</w:tr>';
  }
  return xml + '</w:tbl>';
}
function dxBlocks(container, out) {
  Array.from(container.childNodes).forEach(n => {
    if (n.nodeType === 3) { const t = n.textContent.trim(); if (t) out.push(dxPara('', { childNodes: [document.createTextNode(t)] })); return; }
    if (n.nodeType !== 1) return;
    const tag = n.tagName;
    if (tag === 'H1') out.push(dxPara('Heading1', n));
    else if (tag === 'H2') out.push(dxPara('Heading1', n));
    else if (tag === 'H3') out.push(dxPara('Heading2', n));
    else if (tag === 'H4') out.push(dxPara('Heading3', n));
    else if (tag === 'P') out.push(dxPara('', n));
    else if (tag === 'UL' || tag === 'OL') {
      let i = 0;
      n.querySelectorAll(':scope > li').forEach(li => {
        i++;
        const prefix = document.createTextNode((tag === 'OL' ? i + '. ' : '• '));
        const wrap = { childNodes: [prefix] };
        out.push(dxPara('', wrap, '360'));
      });
    }
    else if (tag === 'TABLE') out.push(dxTable(n));
    else if (tag === 'DIV' || tag === 'SECTION') dxBlocks(n, out);
    else if (tag === 'SPAN') { const t = n.textContent.trim(); if (t) out.push(dxPara('', { childNodes: [document.createTextNode(t)] })); }
    else { out.push(dxPara('', n)); }
  });
}
const DOCX_STYLES = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
  '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="微软雅黑"/><w:sz w:val="21"/><w:szCs w:val="21"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="0"/><w:spacing w:before="280" w:after="140"/></w:pPr><w:rPr><w:b/><w:sz w:val="32"/><w:color w:val="1F2937"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading2"><w:name w:val="heading 2"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="1"/><w:spacing w:before="240" w:after="120"/></w:pPr><w:rPr><w:b/><w:sz w:val="26"/><w:color w:val="3730A3"/></w:rPr></w:style>' +
  '<w:style w:type="paragraph" w:styleId="Heading3"><w:name w:val="heading 3"/><w:basedOn w:val="Normal"/><w:pPr><w:outlineLvl w:val="2"/><w:spacing w:before="180" w:after="90"/></w:pPr><w:rPr><w:b/><w:sz w:val="23"/><w:color w:val="1F2937"/></w:rPr></w:style>' +
  '</w:styles>';
/* 企业级高保真 Word 导出：优先调用本地服务 /api/export-docx（复制原模板 docx、
   保留封面/页眉页脚/样式/多级编号，替换正文内容），失败时回退前端零依赖生成。 */
function collectExportSections(prd) {
  const secs = getSections(prd.template || 'default');
  return secs.map(s => ({
    key: s.key, no: s.no, title: s.title, fixed: !!s.fixed,
    html: (prd.sections && prd.sections[s.key]) || ''
  }));
}
async function exportDocxServer(prd) {
  const payload = {
    template_type: prd.template === 'urs' ? 'urs' : prd.template === 'srs' ? 'srs' : 'charter',
    product_name: prd.product_name || '未命名产品',
    product_model: (prd.json && ((prd.json.doc_info && prd.json.doc_info.product_model) || prd.json.product_model)) || '',
    product_name_field: prd.product_name || '',
    sections: collectExportSections(prd)
  };
  const r = await fetch('/api/export-docx', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });
  /* 服务端异常必须可感知：非 JSON 响应（如旧版服务的 404 文本）直接给出可行动的提示，
     否则会静默回退前端通用样式导出，导致「无论选哪个模板，Word 样式都一样」的假象 */
  if (!r.ok) {
    let msg = 'HTTP ' + r.status;
    if (r.status === 404) msg = '本地服务未包含导出接口（正在运行旧版本进程），请关闭后重新运行「启动应用.bat」';
    else { try { const j = await r.json(); if (j && j.error) msg = j.error; } catch (e2) { /* 保留 HTTP 状态码提示 */ } }
    throw new Error(msg);
  }
  const data = await r.json();
  /* 只要有 docx 产物就采用：个别版式检查项 fail 不应整份丢弃（否则静默回退通用样式，模板样式全部丢失） */
  if (!data.docx_base64) throw new Error(data.error || '服务端未返回文档内容');
  /* 解码并触发浏览器下载——必须发生在 return 之前（此前 downloadBlob 位于 return 之后成死代码，
     导致提示「已生成」却无文件下载） */
  const bin = atob(data.docx_base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  downloadBlob(new Blob([bytes], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }), data.filename);
  return data; /* 供调用方展示版式检查结果 */
}

function exportDocx(prd) {
  const enc = new TextEncoder();
  const name = prd.product_name || '未命名产品';
  // 从当前 DOM 取最终内容（与页面所见一致）
  const clone = getDocElement().cloneNode(true);
  clone.querySelectorAll('style,script').forEach(x => x.remove());
  const blocks = [];
  // 封面
  blocks.push(dxPara('Heading1', { childNodes: [document.createTextNode(name)] }));
  blocks.push(dxPara('', { childNodes: [document.createTextNode(docTitleSuffix(prd.template || 'default').replace(/^ /, '').replace(/—— /, ''))] }));
  blocks.push(dxPara('', { childNodes: [document.createTextNode('生成日期：' + fmtDate(prd.createdAt) + '　最近修改：' + fmtDate(prd.updatedAt))] }));
  blocks.push(dxPara('', { childNodes: [document.createTextNode('由 AI PRD 助手生成，为初稿，请人工复核后使用。')] }));
  blocks.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
  dxBlocks(clone, blocks);
  const documentXml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
    blocks.join('') +
    '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:right="1440" w:bottom="1440" w:left="1440"/></w:sectPr>' +
    '</w:body></w:document>';
  const contentTypes = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
    '<Default Extension="xml" ContentType="application/xml"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>' +
    '</Types>';
  const rels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>' +
    '</Relationships>';
  const docRels = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
    '</Relationships>';
  const zip = zipStore([
    { name: '[Content_Types].xml', data: enc.encode(contentTypes) },
    { name: '_rels/.rels', data: enc.encode(rels) },
    { name: 'word/document.xml', data: enc.encode(documentXml) },
    { name: 'word/_rels/document.xml.rels', data: enc.encode(docRels) },
    { name: 'word/styles.xml', data: enc.encode(DOCX_STYLES) }
  ]);
  downloadBlob(new Blob([zip], { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' }),
    safeName(name) + '_PRD_' + todayStr() + '.docx');
}

/* --- PDF --- */
let html2pdfLoading = null;
function loadHtml2Pdf() {
  if (window.html2pdf) return Promise.resolve();
  if (html2pdfLoading) return html2pdfLoading;
  html2pdfLoading = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://cdn.jsdelivr.net/npm/html2pdf.js@0.10.1/dist/html2pdf.bundle.min.js';
    s.onload = resolve;
    s.onerror = () => reject(new Error('load-fail'));
    document.head.appendChild(s);
    setTimeout(() => reject(new Error('load-timeout')), 15000);
  });
  return html2pdfLoading;
}
async function exportPdf(prd) {
  const name = prd.product_name || '未命名产品';
  const filename = safeName(name) + '_PRD_' + todayStr() + '.pdf';
  try {
    await loadHtml2Pdf();
  } catch (e) {
    // 兜底：打印对话框另存为 PDF
    const pa = $('printArea');
    pa.innerHTML = '';
    pa.appendChild(getDocElement().cloneNode(true));
    pa.style.display = 'block';
    toast('PDF 组件加载失败，已打开打印对话框，请在"目标打印机"中选择"另存为 PDF"。', 'err');
    setTimeout(() => { window.print(); pa.style.display = 'none'; }, 300);
    return;
  }
  const container = document.createElement('div');
  container.style.cssText = 'position:fixed;left:-9999px;top:0;width:794px;background:#fff;';
  container.appendChild(getDocElement().cloneNode(true));
  container.querySelector('.doc').style.cssText += 'border:none;box-shadow:none;padding:24px;max-width:100%;';
  document.body.appendChild(container);
  try {
    await html2pdf().set({
      margin: [10, 10, 10, 10],
      filename: filename,
      image: { type: 'jpeg', quality: 0.95 },
      html2canvas: { scale: 2, useCORS: true, backgroundColor: '#ffffff' },
      jsPDF: { unit: 'mm', format: 'a4', orientation: 'portrait' },
      pagebreak: { mode: ['avoid-all', 'css', 'legacy'] }
    }).from(container).save();
    toast('PDF 已开始下载', 'ok');
  } catch (e) {
    toast('PDF 导出失败：' + e.message + '。可改用 Word / Markdown 导出。', 'err');
  } finally {
    container.remove();
  }
}

/* ============ UI 控制器 ============ */
const App = {
  prd: null,          // {id, product_name, createdAt, updatedAt, productDesc, fields, sections}
  editing: false,
  generating: false,
  genAbort: null,
  genTimer: null,

  init() {
    // 全局错误安全网：任何未捕获异常均以 toast 呈现，避免"无反应"
    window.addEventListener('error', (e) => {
      console.error('[页面异常]', e.error || e.message);
      toast('页面发生异常：' + (e.message || '未知错误') + '。请按 Ctrl+F5 强制刷新后重试。', 'err');
    });
    window.addEventListener('unhandledrejection', (e) => {
      console.error('[未处理的Promise异常]', e.reason);
    });
    this.checkEnv();
    this.bindTopbar();
    this.bindHome();
    this.bindPrdView();
    this.bindSettings();
    this.bindModals();
    this.restoreDraft();
    this.refreshStatus();
    if (window.Phase2) Phase2.init();
    /* 回收站到期清理：启动时清一次 + 页面驻留期间每 10 分钟兜底一次（惰性清理为主，此处防长期挂机不刷新） */
    try { Store.sweepTrash(); } catch (e) { console.error('[回收站启动清理失败]', e); }
    if (!this._trashSweepTimer) {
      this._trashSweepTimer = setInterval(() => {
        try { Store.sweepTrash(); } catch (e) { /* 静默：下一次仍会重试 */ }
      }, 10 * 60 * 1000);
    }
    this.showView('home');
  },

  /* ---- 顶栏导航（方案B沉浸式：品牌即「新建 PRD」入口，历史/范例/设置收纳为胶囊） ---- */
  bindTopbar() {
    $('btnNew').onclick = () => {
      if (this.editing) { toast('请先保存或取消修改', 'err'); return; }
      /* 生成中跳转不中断任务：生成在后台继续，可随时点击右上角「生成中」状态回进度页 */
      if (this.generating) toast('PRD 正在后台生成，不会中断；点击右上角「生成中」可查看进度', 'ok');
      this.showView('home');
      window.scrollTo(0, 0);
    };
    $('btnHistory').onclick = () => { this.renderHistoryModal(); openModal('modalHistory'); };
    $('btnSettings').onclick = () => this.openSettings();
    /* 返回上一级：PRD 查看页 与 PRD范例页，回到进入该板块之前的视图 */
    const goBack = () => {
      if (this.editing) { toast('请先保存或取消修改', 'err'); return; }
      this.showView(this._prevView || 'home');
      window.scrollTo(0, 0);
    };
    const bkPrd = $('btnBackPrd'); if (bkPrd) bkPrd.onclick = goBack;
    const bkKb = $('btnBackKb'); if (bkKb) bkKb.onclick = goBack;
    this.bindTheme();
    this.syncNav('home');
  },

  /* 顶栏导航高亮：与当前视图同步（方案B：仅范例页常驻高亮，首页即工作台） */
  syncNav(name) {
    const map = { kb: 'btnKb' };
    ['btnKb', 'btnHistory', 'btnSettings'].forEach(id => {
      const el = $(id);
      if (el) el.classList.toggle('active', map[name] === id);
    });
  },

  /* 深浅主题切换：持久化到 localStorage，默认跟随系统 */
  bindTheme() {
    const btn = $('btnTheme');
    if (!btn) return;
    const label = () => {
      const dark = document.documentElement.getAttribute('data-theme') === 'dark';
      const tt = btn.querySelector('.tt-label');
      if (tt) tt.textContent = dark ? '浅色模式' : '深色模式';
      btn.title = dark ? '切换为浅色主题' : '切换为深色主题';
    };
    label();
    btn.onclick = () => {
      const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
      document.documentElement.setAttribute('data-theme', next);
      try { localStorage.setItem('prd_assistant_theme', next); } catch (e) {}
      label();
    };
  },

  /* 环境自检：file:// 或非本地服务端口时明确告知用户（避免生成按钮"看起来没反应"） */
  checkEnv() {
    const proto = location.protocol;
    const host = location.hostname;
    const port = location.port;
    let msg = '';
    if (proto === 'file:') {
      msg = '当前以 file:// 方式打开页面，无法连接本地代理与模型服务，点击「生成 PRD」无法工作。请双击「启动应用.bat」，并通过 http://localhost:8787 访问。';
    } else if ((host === 'localhost' || host === '127.0.0.1') && port && port !== '8787') {
      msg = '当前页面运行在内嵌预览环境（端口 ' + port + '），本地代理在此环境不可用，生成 PRD 将失败。请通过 http://localhost:8787 打开（双击「启动应用.bat」）。';
    }
    if (msg) {
      $('envBannerMsg').textContent = msg;
      $('envBanner').classList.add('show');
    }
  },

  refreshStatus() {
    const c = Store.getConfig();
    const ok = c.baseUrl && c.apiKey && c.model;
    const badge = $('statusBadge');
    badge.classList.toggle('ok', !!ok);
    $('statusText').textContent = ok ? ('已配置：' + c.model) : '未配置模型';
  },

  /* ---- 首页 ---- */
  /* 示例库：仅填充输入框与补充字段，不触发生成 */
  HOME_EXAMPLES: [
    { icon: '🦱', name: '专业级超声美容仪器', desc: '医美门店超声护理设备，租赁/分成模式',
      descText: '我想开发一款专业级超声美容仪器，主要帮助中小型美容门店提升护理效果与客户复购率。目标用户是社区美容院、皮肤管理中心及医美诊所，计划按疗程消耗收费，设备租赁模式（月租 2800 元）或按次分成。核心功能包括：多频超声深层导入（3MHz/10MHz 双频切换）、智能阻抗匹配（自动调节能量输出）、操作时长与温度安全监控、客户皮肤档案管理（每次治疗参数自动记录并生成效果对比报告），以及远程设备状态诊断与固件升级。通过标准化操作流程降低对技师经验的依赖，同时用数据化效果增强客户信任。',
      fields: { name: '专业级超声美容仪器', users: '社区美容院、皮肤管理中心、医美诊所', scenes: '门店超声护理项目（深层导入、塑形提升等）', problem: '护理效果依赖技师经验、客户复购率低', features: '多频超声深层导入、智能阻抗匹配、操作安全监控、客户皮肤档案管理、远程诊断与固件升级', biz: '按疗程消耗收费；设备月租 2800 元或按次分成', other: '标准化操作流程，降低对技师经验的依赖' } },
    { icon: '💬', name: 'AI 智能客服', desc: '电商/SaaS 多渠道智能客服，人机协同',
      descText: '我想做一个面向电商和 SaaS 企业的 AI 智能客服产品，核心解决人工客服成本高、响应慢的问题。支持全渠道接入（网站、APP、微信），AI 自动回复常见问题，复杂问题无缝转人工并附上下文摘要；内置知识库管理，回复可溯源；提供会话数据分析与客户满意度统计。商业模式为按月订阅，基础版 99 元/月，按坐席数量分档。',
      fields: { name: 'AI 智能客服', users: '电商和 SaaS 企业', scenes: '在线客服接待、售前咨询', problem: '人工客服成本高、响应慢', features: 'AI 自动回复、人工接管、知识库、会话数据分析', biz: '按月订阅，基础版 99 元/月', other: '需支持私有化部署、中文优先' } },
    { icon: '🏥', name: '医美客户管理系统', desc: '面向医美机构的客户管理与复购运营',
      descText: '我想做一个面向医美机构（美容院、皮肤管理中心、医美诊所）的客户管理系统。核心功能：客户档案与皮肤档案管理、疗程进度与到期提醒、复购召回（自动化营销触达）、库存与耗材管理、经营数据看板。目标是帮助门店把分散在微信和纸面的客户信息结构化，提升复购率与运营效率。按门店数量订阅收费。',
      fields: { name: '医美客户管理系统', users: '美容院、皮肤管理中心、医美诊所', scenes: '客户档案管理、疗程提醒、复购运营', problem: '客户信息分散、复购依赖员工个人经验', features: '客户/皮肤档案、疗程到期提醒、复购召回、经营看板', biz: '按门店数量订阅收费', other: '需符合医疗数据合规要求' } },
    { icon: '📊', name: '企业情报监控平台', desc: '多源采集 + 重要性排序的竞争情报看板',
      descText: '我想做一个企业竞争情报监控平台，面向市场与战略团队。支持配置监控对象（企业、产品、关键词），自动从多源渠道采集公开资讯，按重要性自动分级排序（L1/L2/L3/常规），生成每日/每周情报简报并支持订阅推送。强调数据新鲜度管控与来源可溯，SaaS 订阅 + 按监控对象数量计费。',
      fields: { name: '企业情报监控平台', users: '企业市场、战略与情报团队', scenes: '竞品动态跟踪、行业资讯监控、周报生成', problem: '信息分散、人工整理耗时、重要信号易遗漏', features: '多源采集、自动分级排序、日报/周报生成、订阅推送', biz: 'SaaS 订阅 + 按监控对象数量计费', other: '数据源需可溯源、支持自定义分级规则' } }
  ],

  bindHome() {
    /* 「＋」按钮：轻量菜单 → 补充需求信息（展开原补充信息折叠区） */
    $('btnPlus').onclick = (e) => { e.stopPropagation(); toggleMenu('menuPlus'); };
    $('miExtra').onclick = () => {
      closeMenus();
      const open = $('extraCollapse').classList.toggle('open');
      $('descInput').closest('.composer').classList.toggle('extra-open', open);
      if (open) $('fName').focus();
    };
    /* 「✨ 示例」按钮：弹出示例菜单，点击仅填充不生成 */
    const menuEx = $('menuExamples');
    menuEx.innerHTML = this.HOME_EXAMPLES.map((ex, i) =>
      '<button class="ex-item" data-ex="' + i + '"><span class="ex-name">' + ex.icon + ' ' + esc(ex.name) + '</span><span class="ex-desc">' + esc(ex.desc) + '</span></button>').join('');
    $('btnExample').onclick = (e) => { e.stopPropagation(); toggleMenu('menuExamples'); };
    menuEx.querySelectorAll('.ex-item').forEach(b => {
      b.onclick = () => {
        const ex = this.HOME_EXAMPLES[+b.getAttribute('data-ex')];
        closeMenus();
        $('descInput').value = ex.descText;
        Object.keys(ex.fields || {}).forEach(k => { const el = $('f' + k.charAt(0).toUpperCase() + k.slice(1)); if (el) el.value = ex.fields[k]; });
        this.saveDraft(); this.checkShort(); this.updateGenerateBtn(); this.growDesc();
        $('descInput').focus();
        toast('已填充示例，可继续编辑后生成', 'ok');
      };
    });
    $('btnGenerate').onclick = () => this.startGenerate();
    $('btnContinue').onclick = () => { $('shortWarn').classList.remove('show'); this.startGenerate(true); };
    $('btnGoConfig').onclick = () => this.openSettings();
    const draftFields = ['descInput', 'fName', 'fUsers', 'fScenes', 'fProblem', 'fFeatures', 'fBiz', 'fOther'];
    draftFields.forEach(id => {
      $(id).addEventListener('input', () => {
        this.saveDraft();
        if (id === 'descInput') { this.checkShort(); this.updateGenerateBtn(); this.growDesc(); }
      });
    });
    this.growDesc();
    this.updateGenerateBtn();
  },

  /* 输入框自适应高度：内容多时向下扩展，上限 420px 后内部滚动 */
  growDesc() {
    const ta = $('descInput');
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = Math.min(ta.scrollHeight, 420) + 'px';
  },

  /* 生成按钮状态机：空描述禁用；生成中显示「正在生成…」并禁止重复点击 */
  updateGenerateBtn() {
    const gb = $('btnGenerate');
    if (!gb) return;
    if (this.generating) { gb.disabled = true; gb.textContent = '正在生成…'; }
    else { gb.disabled = !$('descInput').value.trim(); gb.textContent = '生成 PRD →'; }
  },
  getFields() {
    return {
      name: $('fName').value.trim(), users: $('fUsers').value.trim(), scenes: $('fScenes').value.trim(),
      problem: $('fProblem').value.trim(), features: $('fFeatures').value.trim(),
      biz: $('fBiz').value.trim(), other: $('fOther').value.trim()
    };
  },
  saveDraft() {
    Store.saveDraft({ desc: $('descInput').value, fields: this.getFields() });
  },
  restoreDraft() {
    const d = Store.getDraft();
    if (!d) return;
    if (d.desc) $('descInput').value = d.desc;
    if (d.fields) {
      $('fName').value = d.fields.name || ''; $('fUsers').value = d.fields.users || '';
      $('fScenes').value = d.fields.scenes || ''; $('fProblem').value = d.fields.problem || '';
      $('fFeatures').value = d.fields.features || ''; $('fBiz').value = d.fields.biz || '';
      $('fOther').value = d.fields.other || '';
    }
    this.growDesc();
    this.checkShort();
  },
  checkShort() {
    const len = $('descInput').value.trim().length;
    $('shortWarn').classList.toggle('show', len > 0 && len < 40);
    this.updateFlow();
  },
  /* 方案B：首页流程指示联动（描述有内容 → 第一步点亮为已完成） */
  updateFlow() {
    const s1 = $('flowStep1');
    if (!s1) return;
    const has = $('descInput').value.trim().length > 0;
    s1.classList.toggle('done', has);
    s1.classList.toggle('active', !has);
  },
  /* 删除确认弹窗（单条 / 批量共用）：删除先移入回收站，到期前可恢复，防误删 */
  confirmDelete(ids) {
    const items = Store.getHistory().filter(x => ids.indexOf(x.id) >= 0);
    if (!items.length) { toast('所选记录不存在或已被删除', 'err'); return; }
    const days = Store.retentionDays();
    const keepTxt = days > 0 ? '删除后将在回收站保留 ' + days + ' 天，期间可恢复' : '删除后将移入回收站永久保留，期间可恢复';
    $('confirmTitle').textContent = '删除确认';
    $('confirmMsg').innerHTML = (items.length === 1
      ? '确定删除「' + esc(items[0].product_name || '未命名产品') + '」吗？'
      : '确定删除选中的 ' + items.length + ' 条历史记录吗？') +
      '<br><span style="color:var(--text-2)">' + keepTxt + '；超过保留期将自动清除。</span>';
    const foot = $('confirmFoot');
    foot.innerHTML = '';
    const mk = (label, cls, fn) => {
      const b = document.createElement('button');
      b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn;
      foot.appendChild(b);
    };
    mk('取消', 'ghost', () => closeModal('modalConfirm'));
    mk('删除', 'danger', () => {
      closeModal('modalConfirm');
      try {
        const n = Store.moveToTrash(ids);
        if (n !== ids.length) toast('部分记录已不存在，实际删除 ' + n + ' 条', 'err');
        else toast('已删除 ' + n + ' 条历史记录（已移入回收站' + (days > 0 ? '，' + days + ' 天内可恢复' : '') + '）', 'ok');
        if ($('modalHistory').classList.contains('open')) this.renderHistoryModal();
      } catch (e) {
        console.error('[删除历史记录失败]', e);
        toast('删除失败：' + (e && e.message ? e.message : '本地存储写入异常') + '。可能是浏览器存储空间不足，请清理回收站后重试。', 'err');
      }
    });
    openModal('modalConfirm');
  },

  /* ---- 生成 ---- */
  /* 安全网：任何异常都必须给用户可见反馈，禁止"点了没反应" */
  async startGenerate(force, templateOverride) {
    try {
      return await this._startGenerate(force, templateOverride);
    } catch (err) {
      console.error('[生成PRD异常]', err);
      if ($('viewGenerating').style.display !== 'none') this.showView('home');
      toast('生成过程发生异常：' + (err && err.message ? err.message : String(err)), 'err');
    }
  },

  async _startGenerate(force, templateOverride) {
    /* 终止上一轮可能仍在进行的自动补齐，避免新旧任务交叉写入 */
    this._backfillAbort = true;
    /* 并发防护：已有生成任务进行中时禁止重复发起，避免竞态覆盖 genAbort/prd/计时器导致任务"丢失" */
    if (this.generating) {
      toast('已有 PRD 正在生成，点击右上角「生成中」状态可查看进度', 'err');
      this.showView('generating');
      return;
    }
    const desc = $('descInput').value.trim();
    if (!desc) { toast('请先输入产品描述', 'err'); $('descInput').focus(); return; }
    const cfg = Store.getConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      $('apiWarn').classList.add('show');
      toast('请先配置大模型 API', 'err');
      return;
    }
    $('apiWarn').classList.remove('show');
    if (!force && desc.length < 40) {
      $('shortWarn').classList.add('show');
      return; // 展示提示，由用户点击"继续生成"
    }
    $('shortWarn').classList.remove('show');
    const template = templateOverride || cfg.template || DEFAULT_TEMPLATE;

    const fields = this.getFields();
    this.generating = true;
    this.updateGenerateBtn(); /* 立即进入 Loading 态，防止双击重复提交 */
    this.showView('generating');
    /* 生成期间顶栏状态变为可点击入口：用户跳转到任意页面后都可一键回到生成进度页，
       生成在后台继续不受导航影响 */
    const badge = $('statusBadge');
    badge.classList.add('gen-live');
    $('statusText').textContent = 'PRD 生成中…（点击查看进度）';
    badge.onclick = () => { if (this.generating) this.showView('generating'); };
    const usePhase2 = !!window.Phase2;

    /* 进度步骤 UI（Phase 2 管线按真实进度驱动） */
    let stepEls = [];
    const buildSteps = (names) => {
      $('genSteps').innerHTML = '';
      stepEls = names.map((s, i) => {
        const div = document.createElement('div');
        div.className = 'gstep' + (i === 0 ? ' active' : '');
        div.innerHTML = '<span class="gicon"></span><span>' + esc(s) + '</span>';
        $('genSteps').appendChild(div);
        return div;
      });
    };
    const ui = {
      setSteps: (names) => { buildSteps(names); },
      active: (i) => { if (stepEls[i]) stepEls[i].className = 'gstep active'; },
      done: (i) => { if (stepEls[i]) stepEls[i].className = 'gstep done'; },
      status: (t) => { this._statusBase = t; $('genStatus').textContent = t; }
    };
    buildSteps(usePhase2
      ? ['整理产品信息', '分析用户需求', '生成完整 PRD', 'AI自检与质量评分', '自动修正', '完成']
      : ['整理产品信息', '分析用户需求', '构建产品定位', '拆解产品功能', '分析市场与竞争', '生成完整 PRD']);
    this._statusBase = '正在分析产品需求...';
    $('genStatus').textContent = this._statusBase;

    /* 耗时实时显示：管线最长可能串行 7 次大模型调用，让用户知道"在等什么、等了多久"而非误以为卡死 */
    const genT0 = Date.now();
    this.genElapsedTimer = setInterval(() => {
      const s = Math.floor((Date.now() - genT0) / 1000);
      $('genStatus').textContent = (this._statusBase || '') + '（已耗时 ' + Math.floor(s / 60) + ' 分 ' + (s % 60) + ' 秒）';
    }, 1000);

    const ctrl = new AbortController();
    this.genAbort = ctrl;
    const cancelBtn = $('btnCancelGen');
    if (cancelBtn) {
      cancelBtn.disabled = false;
      cancelBtn.onclick = () => { ctrl.abort(); cancelBtn.disabled = true; };
    }
    try {
      let prd;
      if (usePhase2) {
        /* Phase 2 管线：需求结构化 → 结构化生成 → AI自检评分 → 自动修正闭环 */
        prd = await Phase2.runPipeline(desc, fields, ui, ctrl.signal);
      } else {
        /* Phase 1 原流程（PRD规范未启用时保持兼容）——分章并行生成 */
        let stepIdx = 0;
        this.genTimer = setInterval(() => {
          if (stepIdx < stepEls.length - 1) {
            stepEls[stepIdx].className = 'gstep done';
            stepIdx++;
            stepEls[stepIdx].className = 'gstep active';
            this._statusBase = stepEls[stepIdx].textContent + '中...';
            $('genStatus').textContent = this._statusBase;
          }
        }, 6000);
        const built = await generateChaptersParallel(cfg, desc, fields, template, {
          signal: ctrl.signal,
          concurrency: 3,
          onChapterStart: (sec, attempt) => {
            this._statusBase = (attempt > 1 ? '重试生成「' : '生成「') + sec.title + '」...';
          },
          onChapterDone: (sec, done, total) => {
            this._statusBase = '分章生成：已完成 ' + done + '/' + total + ' 章';
          }
        });
        const json = built.json;
        const now = new Date().toISOString();
        prd = {
          id: uid(),
          product_name: ((json.product_name || fields.name || '未命名产品') + '').trim() || '未命名产品',
          createdAt: now, updatedAt: now,
          template: template,
          productDesc: desc, fields: fields,
          sections: buildSectionsFromJson(json, template),
          json: json,
          failedSections: built.failed
        };
      }
      stepEls.forEach(el => el.className = 'gstep done');
      this.prd = prd;
      /* 模板符合度检查（内容维度，与 AI 质量评分相互独立） */
      try { prd.compliance = (window.checkTemplateCompliance ? checkTemplateCompliance(prd, template) : null); } catch (e) { /* 不阻塞 */ }
      Store.upHistory({ ...prd });
      toast('PRD 生成完成' + (prd.qualityReport ? '，质量评分 ' + prd.qualityReport.scores.overall_score + '/100' : '')
        + (prd.compliance ? '，模板符合度 ' + prd.compliance.percent + '%' : ''), 'ok');
      this.openPrd(prd);
      /* 自动补齐：检测缺失章节并后台逐章补齐（延迟到 finally 复位 generating 之后再启动；
         不 await、不阻塞主流程；企业模板结构不同跳过） */
      const missing = getMissingSectionKeys(prd);
      if (missing.length) setTimeout(() => this.backfillMissingSections(missing), 0);
    } catch (err) {
      if (err.cancelled || ctrl.signal.aborted) {
        toast('已取消生成', 'ok');
        this.showView('home');
      } else {
        /* 失败时不强制拽回首页：若用户正在浏览其他页面则保持原地，
           仅当仍停留在生成页时才回首页，避免转圈动画永久悬挂 */
        if ($('viewGenerating').style.display !== 'none') this.showView('home');
        toast('大模型调用失败：' + err.message, 'err');
      }
    } finally {
      clearInterval(this.genTimer);
      clearInterval(this.genElapsedTimer);
      this.generating = false;
      this.genAbort = null;
      const badge = $('statusBadge');
      badge.classList.remove('gen-live');
      badge.onclick = null;
      this.refreshStatus();
      this.updateGenerateBtn();
    }
  },

  /* ---- PRD 工作区 ---- */
  bindPrdView() {
    $('btnEdit').onclick = () => this.setEditing(true);
    $('btnSaveEdit').onclick = () => this.saveEditing();
    $('btnCancelEdit').onclick = () => { this.renderDoc(); this.setEditing(false); };
    $('btnRegenAll').onclick = () => this.confirmRegenAll();
    $('btnRegenSec').onclick = (e) => { e.stopPropagation(); toggleMenu('menuSection'); };
    $('btnDownload').onclick = (e) => { e.stopPropagation(); toggleMenu('menuDownload'); };
    const bb = $('btnBasis');
    if (bb) bb.onclick = () => { if (window.Phase2) Phase2.openBasis(this.prd); };
    const bc = $('btnCompliance');
    if (bc) bc.onclick = () => this.showCompliance();
    document.addEventListener('click', () => closeMenus());
    $('menuDownload').querySelectorAll('[data-dl]').forEach(b => {
      b.onclick = () => { closeMenus(); this.doDownload(b.getAttribute('data-dl')); };
    });
    // 章节重新生成菜单在 renderDoc 中按当前模板动态构建
    // 目录滚动 + scrollspy
    const obs = new IntersectionObserver(entries => {
      entries.forEach(en => {
        if (en.isIntersecting) {
          const key = en.target.getAttribute('data-key');
          document.querySelectorAll('#outline a').forEach(a => {
            a.classList.toggle('active', a.getAttribute('href') === '#sec-' + key);
          });
        }
      });
    }, { rootMargin: '-80px 0px -70% 0px' });
    this._spy = obs;
  },

  openPrd(prd) {
    this.prd = prd;
    if (!prd.template) prd.template = 'default'; // 历史数据无模板标记时按旧默认模板渲染
    this.setEditing(false);
    this.renderDoc();
    this.showView('prd');
  },
  renderDoc() {
    const template = this.prd.template || 'default';
    /* Phase 2：企业模板结构 PRD */
    let secs, docHtml;
    if (window.Phase2 && template === 'enterprise') {
      docHtml = Phase2.renderPrd(this.prd);
      secs = Phase2.getSectionsFor(this.prd) || [];
    } else {
      secs = getSections(template);
      docHtml = renderPrdHtml(this.prd);
    }
    $('prdDoc').innerHTML = docHtml;
    // 质量评分徽章 + 生成依据按钮
    const qw = $('qbadgeWrap');
    if (qw) {
      qw.innerHTML = (window.Phase2 && this.prd.qualityReport) ? Phase2.qualityBadge(this.prd.qualityReport) : '';
      const qb = $('qbadge');
      if (qb) qb.onclick = () => Phase2.openQualityReport(this.prd);
    }
    // 目录
    $('outline').innerHTML = '<div class="otitle">' + (template === 'charter' ? '报告目录' : (template === 'enterprise' ? '文档目录' : 'PRD 目录')) + '</div>' + secs.map(s =>
      '<a href="#sec-' + esc(s.key) + '" data-key="' + esc(s.key) + '"><span class="secno">' + esc(s.no) + '</span> ' + esc(s.title) + '</a>').join('');
    $('outline').querySelectorAll('a').forEach(a => {
      a.onclick = (e) => {
        e.preventDefault();
        const t = $('sec-' + a.getAttribute('data-key'));
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      };
    });
    // 章节重新生成菜单（随模板刷新）
    $('menuSection').innerHTML = secs.map(s =>
      '<button class="mi" data-sec="' + esc(s.key) + '">' + esc(s.no) + ' ' + esc(s.title) + '</button>').join('');
    $('menuSection').querySelectorAll('[data-sec]').forEach(b => {
      b.onclick = () => { closeMenus(); this.chooseRegenMode(b.getAttribute('data-sec')); };
    });
    // scrollspy
    if (this._spy) {
      document.querySelectorAll('#prdDoc .sec').forEach(sec => this._spy.observe(sec));
    }
  },

  /* Phase 2：选择章节重新生成方式（只修改当前章节，禁止覆盖整份 PRD） */
  chooseRegenMode(key) {
    const secs = (window.Phase2 && this.prd.template === 'enterprise') ? (Phase2.getSectionsFor(this.prd) || []) : getSections(this.prd.template || 'default');
    const sec = secs.find(s => s.key === key);
    const title = sec ? (sec.no + ' ' + sec.title) : key;
    const modes = [
      ['current', '按当前需求重新生成'],
      ['template', '按企业模板重新生成'],
      ['expand', '增强详细程度'],
      ['simplify', '精简内容'],
      ['fixlogic', '修正逻辑'],
      ['fillgap', '补充遗漏'],
      ['polish', '优化表达']
    ];
    $('confirmTitle').textContent = 'AI 重新生成章节';
    $('confirmMsg').innerHTML = '章节：<b>' + esc(title) + '</b><br><span class="regenerate-mode-note">仅修改当前章节，不会覆盖整份 PRD。请选择重新生成方式：</span>' +
      modes.map((m, i) => '<button class="btn sm" data-mode="' + m[0] + '" style="margin:3px 4px 3px 0">' + (i + 1) + '. ' + m[1] + '</button>').join('');
    const foot = $('confirmFoot');
    foot.innerHTML = '';
    const cancel = document.createElement('button');
    cancel.className = 'btn ghost'; cancel.textContent = '取消';
    cancel.onclick = () => closeModal('modalConfirm');
    foot.appendChild(cancel);
    openModal('modalConfirm');
    $('confirmMsg').querySelectorAll('[data-mode]').forEach(b => {
      b.onclick = () => { closeModal('modalConfirm'); this.regenSection(key, b.getAttribute('data-mode')); };
    });
  },
  setEditing(on) {
    this.editing = on;
    const doc = $('prdDoc');
    doc.classList.toggle('editing', on);
    doc.querySelectorAll('.sec-body').forEach(b => { b.contentEditable = on ? 'true' : 'false'; });
    $('btnEdit').style.display = on ? 'none' : '';
    $('btnSaveEdit').style.display = on ? '' : 'none';
    $('btnCancelEdit').style.display = on ? '' : 'none';
    $('btnRegenAll').disabled = on;
    $('btnRegenSec').disabled = on;
    $('btnDownload').disabled = on;
    if (on) {
      const first = doc.querySelector('.sec-body');
      if (first) first.focus();
      toast('已进入编辑模式：可直接修改标题、正文与表格', 'ok');
    }
  },
  saveEditing() {
    if (!this.editing) return;
    $('prdDoc').querySelectorAll('.sec').forEach(sec => {
      const key = sec.getAttribute('data-key');
      const body = sec.querySelector('.sec-body');
      if (body && this.prd.sections) this.prd.sections[key] = body.innerHTML;
    });
    // 标题修改
    const h1 = $('prdDoc').querySelector('#docTitle');
    if (h1) {
      let newName = h1.textContent.replace(/——.*$/, '').replace(/\s*(立项报告|用户需求说明书|产品需求规格说明书)\s*$/, '').trim();
      if (newName) this.prd.product_name = newName;
      h1.textContent = this.prd.product_name + docTitleSuffix(this.prd.template || 'default');
    }
    this.prd.updatedAt = new Date().toISOString();
    try { this.prd.compliance = (window.checkTemplateCompliance ? checkTemplateCompliance(this.prd, this.prd.template) : null); } catch (e) { /* 忽略 */ }
    Store.upHistory({ ...this.prd });
    this.setEditing(false);
    toast('修改已保存，导出将使用当前内容', 'ok');
  },

  /* 模板符合度检查报告（结构完整/编号规范/固定文本/禁用词等，与 AI 质量评分独立） */
  showCompliance() {
    if (!this.prd) return;
    const box = $('complianceBody');
    if (!box) return;
    let rep = this.prd.compliance;
    if (!rep && window.checkTemplateCompliance) {
      try { rep = checkTemplateCompliance(this.prd, this.prd.template); this.prd.compliance = rep; } catch (e) { /* 忽略 */ }
    }
    if (!rep) { box.innerHTML = '<p class="hint">当前模板不支持符合度检查。</p>'; openModal('modalCompliance'); return; }
    const icon = { ok: '✓', warn: '⚠', fail: '✕' };
    const color = { ok: 'var(--ok, #16a34a)', warn: '#d97706', fail: 'var(--danger, #dc2626)' };
    const rows = rep.items.map(it =>
      '<tr><td style="color:' + color[it.status] + ';font-weight:700;width:32px;text-align:center">' + icon[it.status] + '</td>' +
      '<td>' + esc(it.name) + '</td><td class="hint">' + esc(it.detail) + '</td></tr>').join('');
    box.innerHTML =
      '<div style="display:flex;align-items:baseline;gap:10px;margin-bottom:10px">' +
      '<span style="font-size:28px;font-weight:800">' + rep.percent + '%</span>' +
      '<span class="hint">模板符合度 · ' + esc(rep.template_name || '') + '（内容维度；Word 版式检查在导出时自动执行）</span></div>' +
      '<table><tbody>' + rows + '</tbody></table>';
    openModal('modalCompliance');
  },

  /* 重新生成整份 */
  confirmRegenAll() {
    if (!this.prd) return;
    const foot = $('confirmFoot');
    foot.innerHTML = '';
    const mk = (label, cls, fn) => {
      const b = document.createElement('button');
      b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn;
      foot.appendChild(b);
    };
    mk('保留当前版本', '', () => closeModal('modalConfirm'));
    mk('重新生成', 'primary', () => {
      closeModal('modalConfirm');
      $('descInput').value = this.prd.productDesc || '';
      const f = this.prd.fields || {};
      $('fName').value = f.name || ''; $('fUsers').value = f.users || '';
      $('fScenes').value = f.scenes || ''; $('fProblem').value = f.problem || '';
      $('fFeatures').value = f.features || ''; $('fBiz').value = f.biz || ''; $('fOther').value = f.other || '';
      this.saveDraft();
      this.startGenerate(true, this.prd.template || Store.getConfig().template || DEFAULT_TEMPLATE);
    });
    mk('取消', 'ghost', () => closeModal('modalConfirm'));
    openModal('modalConfirm');
  },

  /* 重新生成指定章节（mode：Phase 2 重新生成方式，见 chooseRegenMode；opts.silent：静默模式供自动补齐使用） */
  async regenSection(key, mode, opts) {
    const silent = opts && opts.silent;
    if (!this.prd) return;
    const cfg = Store.getConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
      if (silent) throw new Error('未配置大模型 API');
      toast('请先配置大模型 API', 'err'); this.openSettings(); return;
    }
    const template = this.prd.template || cfg.template || DEFAULT_TEMPLATE;
    const secs = (window.Phase2 && template === 'enterprise') ? (Phase2.getSectionsFor(this.prd) || []) : getSections(template);
    const sec = secs.find(s => s.key === key);
    const secTitle = sec ? sec.title : (getSectionTitle(key, template) || key);
    if (!silent) toast('正在重新生成「' + secTitle + '」...');
    try {
      if (window.Phase2 && template === 'enterprise') {
        await Phase2.regenSection(this.prd, key, mode || 'current');
      } else {
        const renderers = getTemplateRenderers(template);
        const r = await llmChat(cfg, [
          { role: 'system', content: buildSystemPrompt(template) },
          { role: 'user', content: buildSectionPrompt(key, this.prd.productDesc, this.prd.fields || {}, template) }
        ], { timeout: 180000 });
        const json = parseJsonLoose(r.content);
        const data = (template === 'charter' && key === 'overview') ? json : json[key];
        if (!data) throw new Error('AI 未返回该章节内容，请重试。');
        let inner;
        try { inner = renderers[key](data); }
        catch (e) { throw new Error('章节渲染失败：' + e.message); }
        this.prd.sections[key] = finalizeSectionHtml(inner);
        this.prd.json[key] = data;
      }
      this.prd.updatedAt = new Date().toISOString();
      try { this.prd.compliance = (window.checkTemplateCompliance ? checkTemplateCompliance(this.prd, this.prd.template) : null); } catch (e) { /* 忽略 */ }
      if (this.prd.qualityReport) this.prd.qualityReport.stale = true;
      Store.upHistory({ ...this.prd });
      if (!this.editing) this.renderDoc(); // 编辑中不重渲染（避免覆盖编辑区），保存编辑后会自然呈现
      if (!silent) {
        toast('「' + secTitle + '」已重新生成', 'ok');
        const t = $('sec-' + key);
        if (t) t.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    } catch (err) {
      if (silent) throw err;
      toast('重新生成失败：' + err.message, 'err');
    }
  },

  /* 自动补齐：分章生成中失败的章节，进入 PRD 工作区后逐章后台补齐（不阻塞、不打断用户操作；
     新一轮生成开始时通过 _backfillAbort 终止旧补齐） */
  _backfillAbort: false,
  async backfillMissingSections(keys) {
    if (!keys || !keys.length || !this.prd) return;
    const total = keys.length;
    toast('检测到 ' + total + ' 个章节生成失败，开始自动补齐…');
    this._backfillAbort = false;
    let ok = 0, fail = 0;
    for (const key of keys) {
      if (this._backfillAbort) return; // 新一轮生成开始时终止旧补齐（_startGenerate 开头置位）
      try {
        await this.regenSection(key, 'current', { silent: true });
        ok++;
      } catch (e) { fail++; }
    }
    if (!this._backfillAbort) {
      toast('自动补齐完成：成功 ' + ok + '/' + total + ' 章' + (fail ? '，失败 ' + fail + ' 章可稍后手动重试' : ''), ok ? 'ok' : 'err');
    }
  },

  /* ---- 下载 ---- */
  async doDownload(type) {
    if (!this.prd) return;
    if (this.editing) this.saveEditing(); // 保证导出 = 当前确认内容
    const el = getDocElement();
    if (!el || !el.innerHTML.trim()) { toast('暂无可下载的 PRD 内容', 'err'); return; }
    try {
      if (type === 'md') { exportMarkdown(this.prd); toast('Markdown 已开始下载', 'ok'); }
      else if (type === 'docx') {
        /* 企业模板（urs/srs/charter）优先走服务端高保真导出（复用原始 Word 模板样式） */
        let serverDone = false;
        if (['urs', 'srs', 'charter'].indexOf(this.prd.template || '') >= 0) {
          try {
            const rep = await exportDocxServer(this.prd);
            serverDone = true;
            this._lastWordChecks = rep.checks || [];
            const fails = (rep.checks || []).filter(c => c.status === 'fail');
            if (rep.ok) {
              toast('企业模板 Word 已生成（版式符合度 ' + rep.compliance + '%' + (rep.toc_updated ? '，目录页码已更新' : '') + '）', 'ok');
            } else {
              toast('企业模板 Word 已生成，但 ' + fails.length + ' 项版式检查未过（' + fails.map(f => f.item).join('、') + '），建议核对', 'warn', 6000);
            }
          } catch (e) {
            console.warn('[服务端Word导出失败]', e);
            /* 模板导出失败时不降级：宁可不产出，也不生成一份字体/颜色与所选模板不符的通用样式文档误导用户 */
            throw new Error('企业模板导出失败（' + e.message + '）。已中止下载，未生成通用样式文档；请稍后重试或检查导出服务。');
          }
        }
        if (!serverDone) { exportDocx(this.prd); toast('Word 文档已开始下载', 'ok'); }
      }
      else if (type === 'pdf') { await exportPdf(this.prd); }
    } catch (e) {
      toast('导出失败：' + e.message, 'err');
    }
  },

  /* ---- 模型设置 ---- */
  openSettings() {
    const c = Store.getConfig();
    $('cfgProvider').value = c.provider || 'openai-compatible';
    $('cfgBaseUrl').value = c.baseUrl || '';
    $('cfgApiKey').value = c.apiKey || '';
    $('cfgModel').value = c.model || '';
    $('cfgTemp').value = (typeof c.temperature === 'number') ? c.temperature : 0.7;
    $('cfgMaxTokens').value = c.maxTokens || '';
    $('cfgQualityGate').value = c.qualityGate || 85;
    $('cfgDetail').value = c.detailLevel || '标准';
    $('cfgTrashRetention').value = String(Store.retentionDays());
    $('testResult').className = 'test-result';
    probeProxy().then(ok => {
      const el = $('proxyState');
      if (!el) return;
      if (ok) {
        el.innerHTML = '本地代理服务：<span style="color:var(--ok);font-weight:600">已启动</span>（直连失败时将自动经代理转发，可无视跨域限制）';
      } else {
        el.innerHTML = '本地代理服务：<span style="color:#d97706;font-weight:600">未启动</span>（如遇跨域报错，请双击「启动应用.bat」并通过 http://localhost:8787 访问）';
      }
    });
    openModal('modalSettings');
  },
  /* 输入框 pill 下拉：构建菜单项（名称+描述+选中勾），绑定 pill 开合与选项点击。
     pill 上仅显示当前所选值（不带字段名前缀），与参考样式一致 */
  buildOptMenu(menuId, selectId, pillId, opts, onPick) {
    const sel = $(selectId), pill = $(pillId), menu = $(menuId);
    if (!sel || !pill || !menu) return;
    const render = () => {
      menu.innerHTML = opts.map(o => {
        const on = sel.value === o.v;
        return '<button class="mi-opt' + (on ? ' sel' : '') + '" data-v="' + esc(o.v) + '" type="button">' +
          '<span class="mi-name"><span class="ck">' + (on ? '✓' : '') + '</span>' + esc(o.name) + '</span>' +
          '<span class="mi-desc">' + esc(o.desc) + '</span></button>';
      }).join('');
      const cur = opts.find(o => o.v === sel.value);
      pill.innerHTML = esc(cur ? cur.name : sel.value) + ' <span class="pill-caret">▾</span>';
      menu.querySelectorAll('.mi-opt').forEach(b => {
        b.onclick = () => {
          const v = b.getAttribute('data-v');
          if (sel.value !== v) { sel.value = v; onPick(v); }
          closeMenus();
          render();
        };
      });
    };
    pill.onclick = (e) => { e.stopPropagation(); render(); toggleMenu(menuId); };
    render();
  },
  /* 模板变更：持久化 + toast 反馈「（模板名）已启用」 */
  applyTemplateChange() {
    const c = Store.getConfig();
    const v = $('cfgTemplate').value || DEFAULT_TEMPLATE;
    const opt = TPL_OPTIONS.find(o => o.v === v);
    c.template = v;
    Store.saveConfig(c);
    toast((opt ? opt.name : v) + ' 已启用', 'ok');
  },
  /* 详细程度变更：立即持久化 */
  applyDetailChange() {
    const c = Store.getConfig();
    c.detailLevel = $('cfgDetail').value || '标准';
    Store.saveConfig(c);
  },

  bindSettings() {
    const self = this;
    /* 「模板 / 详细程度」pill 按钮 + 上拉菜单（pill 仅显示所选值，点击展开全部可选项） */
    $('cfgTemplate').value = Store.getConfig().template || DEFAULT_TEMPLATE;
    $('cfgDetail').value = Store.getConfig().detailLevel || '标准';
    $('cfgTemplate').onchange = () => this.applyTemplateChange();
    $('cfgDetail').onchange = () => this.applyDetailChange();
    this.buildOptMenu('menuTpl', 'cfgTemplate', 'tplPill', TPL_OPTIONS, (v) => { $('cfgTemplate').value = v; this.applyTemplateChange(); });
    this.buildOptMenu('menuDetail', 'cfgDetail', 'detailPill', DETAIL_OPTIONS, (v) => { $('cfgDetail').value = v; this.applyDetailChange(); });
    $('cfgProvider').onchange = () => {
      const p = PRESETS[$('cfgProvider').value];
      if (p && p.baseUrl) { $('cfgBaseUrl').value = p.baseUrl; $('cfgModel').value = p.model; }
    };
    $('btnSaveCfg').onclick = () => {
      const tempVal = parseFloat($('cfgTemp').value);
      const cfg = {
        provider: $('cfgProvider').value,
        baseUrl: $('cfgBaseUrl').value.trim(),
        apiKey: $('cfgApiKey').value.trim(),
        model: $('cfgModel').value.trim(),
        temperature: isNaN(tempVal) ? 0.7 : Math.min(1, Math.max(0, tempVal)),
        maxTokens: $('cfgMaxTokens').value.trim(),
        /* 质量门阈值：Phase 2 评审总分低于该值才触发自动修正（50-100，默认 85） */
        qualityGate: (() => { const q = parseInt($('cfgQualityGate').value, 10); return isNaN(q) ? 85 : Math.min(100, Math.max(50, q)); })(),
        /* template 已迁移至首页 gen-actions（cfgTemplate onchange 即时持久化），此处保留原值避免整卡覆盖丢失 */
        template: $('cfgTemplate').value,
        detailLevel: $('cfgDetail').value || '标准',
        /* 回收站保留期：7/30 天或 0（永久）；仅影响此后新删除条目的到期时间 */
        trashRetention: (() => { const r = parseInt($('cfgTrashRetention').value, 10); return (r === 0 || r === 7 || r === 30) ? r : 30; })()
      };
      if (!cfg.baseUrl) { toast('请填写 API Base URL', 'err'); return; }
      if (!cfg.model) { toast('请填写模型名称', 'err'); return; }
      Store.saveConfig(cfg);
      endpointHealth.directFails = 0; // 保存配置视为人工介入，复位端点熔断
      endpointHealth.proxyFails = 0;
      this.refreshStatus();
      $('apiWarn').classList.remove('show');
      closeModal('modalSettings');
      toast('模型配置已保存（API Key 仅存储于本机浏览器）', 'ok');
    };
    $('btnTest').onclick = async () => {
      const cfg = {
        baseUrl: $('cfgBaseUrl').value.trim(),
        apiKey: $('cfgApiKey').value.trim(),
        model: $('cfgModel').value.trim(),
        temperature: 0.1, maxTokens: ''
      };
      const box = $('testResult');
      if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) {
        box.className = 'test-result show fail';
        box.textContent = '× 请先完整填写 API Base URL、API Key 和模型名称。';
        return;
      }
      box.className = 'test-result show';
      box.style.background = '#f3f4f6'; box.style.color = '#6b7280';
      box.textContent = '正在连接模型...';
      $('btnTest').disabled = true;
      try {
        const r = await llmChat(cfg, [{ role: 'user', content: '请只回复两个字：成功' }], { timeout: 120000, maxTokens: 2048 });
        box.className = 'test-result show ok';
        const viaTxt = r.via === 'proxy' ? '经本地代理（已解决跨域）' : '浏览器直连';
        box.textContent = '✓ 模型连接成功（' + viaTxt + '，模型：' + cfg.model + (r.content ? '，返回：' + r.content.trim().slice(0, 20) : '') + '）';
      } catch (err) {
        box.className = 'test-result show fail';
        box.textContent = '× 模型连接失败，请检查 API 地址、API Key 或模型名称。' + err.message;
      } finally {
        $('btnTest').disabled = false;
      }
    };
  },

  /* ---- 弹窗 & 历史 ---- */
  bindModals() {
    document.querySelectorAll('[data-close]').forEach(x => {
      x.onclick = () => closeModal(x.getAttribute('data-close'));
    });
    document.querySelectorAll('.modal-mask').forEach(m => {
      m.addEventListener('mousedown', e => { if (e.target === m) m.classList.remove('open'); });
    });
  },
  renderHistoryModal() {
    Store.sweepTrash(); /* 打开历史弹窗前先惰性清理过期回收站条目 */
    const list = Store.getHistory();
    const box = $('historyBody');
    if (!list.length) {
      const tn = Store.getTrash().length;
      box.innerHTML = '<div class="empty"><div class="big">还没有生成 PRD</div>输入产品描述后开始生成。' +
        (tn ? '<div style="margin-top:14px"><button class="btn sm" id="btnOpenTrashEmpty">♻ 回收站（' + tn + '）</button></div>' : '') + '</div>';
      const bte = $('btnOpenTrashEmpty');
      if (bte) bte.onclick = () => { this.renderTrashModal(); openModal('modalTrash'); };
      return;
    }
    const trashN = Store.getTrash().length;
    const trashDays = Store.retentionDays();
    let html = '<div class="batch-bar" style="border:1px solid var(--border);border-radius:8px;margin-bottom:12px"><label><input type="checkbox" id="histSelAll"> 全选</label>' +
      '<span class="spacer"></span><span id="histSelCount">已选 0 项</span>' +
      '<button class="btn sm danger" id="histDelSel" disabled>🗑 删除</button>' +
      '<button class="btn sm" id="btnOpenTrash" title="已删除的 PRD 在保留期内可从此处恢复">♻ 回收站' + (trashN ? '（' + trashN + '）' : '') + '</button>' +
      '<span class="dim" style="font-size:12px">保留期：' + (trashDays > 0 ? trashDays + ' 天' : '永久') + '</span></div>';
    html += '<table class="htable"><thead><tr><th><input type="checkbox" id="histHeadAll"></th><th>产品名称</th><th>质量评分</th><th>创建时间</th><th>最近修改</th><th>状态</th><th>操作</th></tr></thead><tbody>' +
      list.map(h => '<tr><td><input type="checkbox" class="hcheck" data-id="' + h.id + '"></td><td>' + esc(h.product_name || '未命名产品') + '</td>' +
        '<td>' + (h.qualityReport && h.qualityReport.scores ? (() => { const s = h.qualityReport.scores.overall_score; const c = s >= 85 ? 'var(--ok)' : (s >= 70 ? '#d97706' : 'var(--danger)'); return '<b style="color:' + c + '">' + s + '</b>/100'; })() : '—') + '</td>' +
        '<td>' + fmtDate(h.createdAt) + '</td><td>' + fmtDate(h.updatedAt) + '</td>' +
        '<td>已完成 · ' + (h.template === 'enterprise' ? '企业模板' : (h.template === 'charter' ? '立项报告' : (h.template === 'urs' ? '用户需求' : (h.template === 'srs' ? '产品需求' : 'v1')))) + '</td><td><span class="link" data-open="' + h.id + '">查看</span></td></tr>').join('') +
      '</tbody></table>';
    box.innerHTML = html;
    const checkedIds = () => Array.from(box.querySelectorAll('.hcheck:checked')).map(x => x.getAttribute('data-id'));
    const refreshBar = () => {
      const n = checkedIds().length;
      const all = box.querySelectorAll('.hcheck');
      $('histSelCount').textContent = '已选 ' + n + ' 项';
      $('histDelSel').disabled = n === 0;
      const allChecked = all.length > 0 && n === all.length;
      $('histSelAll').checked = allChecked;
      $('histHeadAll').checked = allChecked;
    };
    box.querySelectorAll('.hcheck').forEach(c => { c.onchange = refreshBar; });
    const toggleAll = (on) => {
      box.querySelectorAll('.hcheck').forEach(c => { c.checked = on; });
      refreshBar();
    };
    $('histSelAll').onchange = () => toggleAll($('histSelAll').checked);
    $('histHeadAll').onchange = () => toggleAll($('histHeadAll').checked);
    box.querySelectorAll('[data-open]').forEach(b => {
      b.onclick = () => {
        const item = Store.getHistory().find(x => x.id === b.getAttribute('data-open'));
        if (item) { closeModal('modalHistory'); this.openPrd(item); }
        else toast('该记录不存在或已被删除', 'err');
      };
    });
    $('histDelSel').onclick = () => {
      const ids = checkedIds();
      if (ids.length) this.confirmDelete(ids);
    };
    $('btnOpenTrash').onclick = () => { this.renderTrashModal(); openModal('modalTrash'); };
  },

  /* ---- 回收站弹窗：列表 / 恢复 / 彻底删除 / 清空 ---- */
  renderTrashModal() {
    Store.sweepTrash(); /* 打开时惰性清理过期条目 */
    const list = Store.getTrash();
    const box = $('trashBody');
    const days = Store.retentionDays();
    const head = '<div class="batch-bar" style="border:1px solid var(--border);border-radius:8px;margin-bottom:12px">' +
      '<span class="dim" style="font-size:12px">保留期：' + (days > 0 ? days + ' 天（可在「设置」中调整）' : '永久（可在「设置」中调整）') + '，到期自动清除</span>' +
      '<span class="spacer"></span>' +
      (list.length ? '<button class="btn sm danger" id="trashClearAll">🗑 清空回收站</button>' : '') + '</div>';
    if (!list.length) {
      box.innerHTML = head + '<div class="empty"><div class="big">回收站是空的</div>删除的 PRD 会先进入回收站，到期前可恢复。</div>';
      return;
    }
    let html = head + '<div class="batch-bar" style="border:1px solid var(--border);border-radius:8px;margin-bottom:12px"><label><input type="checkbox" id="trashSelAll"> 全选</label>' +
      '<span class="spacer"></span><span id="trashSelCount">已选 0 项</span>' +
      '<button class="btn sm" id="trashRestoreSel" disabled>♻ 恢复</button>' +
      '<button class="btn sm danger" id="trashPurgeSel" disabled>🗑 彻底删除</button></div>';
    html += '<table class="htable"><thead><tr><th><input type="checkbox" id="trashHeadAll"></th><th>产品名称</th><th>删除时间</th><th>到期时间</th><th>操作</th></tr></thead><tbody>' +
      list.map(t => '<tr><td><input type="checkbox" class="tcheck" data-id="' + t.id + '"></td><td>' + esc((t.item && t.item.product_name) || '未命名产品') + '</td>' +
        '<td>' + fmtDate(t.deletedAt) + '</td>' +
        '<td>' + (t.expiresAt ? fmtDate(t.expiresAt) : '<span class="dim">永久保留</span>') + '</td>' +
        '<td><span class="link" data-restore="' + t.id + '">恢复</span> <span class="link danger" data-purge="' + t.id + '">彻底删除</span></td></tr>').join('') +
      '</tbody></table>';
    box.innerHTML = html;
    const checkedIds = () => Array.from(box.querySelectorAll('.tcheck:checked')).map(x => x.getAttribute('data-id'));
    const refreshBar = () => {
      const n = checkedIds().length;
      const all = box.querySelectorAll('.tcheck');
      $('trashSelCount').textContent = '已选 ' + n + ' 项';
      $('trashRestoreSel').disabled = n === 0;
      $('trashPurgeSel').disabled = n === 0;
      const allChecked = all.length > 0 && n === all.length;
      $('trashSelAll').checked = allChecked;
      $('trashHeadAll').checked = allChecked;
    };
    box.querySelectorAll('.tcheck').forEach(c => { c.onchange = refreshBar; });
    const toggleAll = (on) => {
      box.querySelectorAll('.tcheck').forEach(c => { c.checked = on; });
      refreshBar();
    };
    $('trashSelAll').onchange = () => toggleAll($('trashSelAll').checked);
    $('trashHeadAll').onchange = () => toggleAll($('trashHeadAll').checked);
    box.querySelectorAll('[data-restore]').forEach(b => {
      b.onclick = () => this.restoreTrash([b.getAttribute('data-restore')]);
    });
    box.querySelectorAll('[data-purge]').forEach(b => {
      b.onclick = () => this.confirmPurgeTrash([b.getAttribute('data-purge')]);
    });
    $('trashRestoreSel').onclick = () => { const ids = checkedIds(); if (ids.length) this.restoreTrash(ids); };
    $('trashPurgeSel').onclick = () => { const ids = checkedIds(); if (ids.length) this.confirmPurgeTrash(ids); };
    const clearBtn = $('trashClearAll');
    if (clearBtn) clearBtn.onclick = () => this.confirmPurgeTrash(Store.getTrash().map(t => t.id), true);
  },
  /* 恢复：写回历史列表，关闭回收站弹窗并刷新历史 */
  restoreTrash(ids) {
    try {
      const n = Store.restoreFromTrash(ids);
      if (!n) { toast('所选记录不存在或已被恢复', 'err'); }
      else toast('已恢复 ' + n + ' 条 PRD 到历史记录', 'ok');
      this.renderTrashModal();
      if ($('modalHistory').classList.contains('open')) this.renderHistoryModal();
    } catch (e) {
      console.error('[恢复失败]', e);
      toast('恢复失败：' + (e && e.message ? e.message : '本地存储写入异常'), 'err');
    }
  },
  /* 彻底删除确认弹窗（clearAll=true 时为「清空回收站」）——不可恢复，需二次确认 */
  confirmPurgeTrash(ids, clearAll) {
    const list = Store.getTrash().filter(t => ids.indexOf(t.id) >= 0);
    if (!list.length) { toast('回收站中没有可删除的记录', 'err'); return; }
    $('confirmTitle').textContent = clearAll ? '清空回收站' : '彻底删除确认';
    $('confirmMsg').innerHTML = (clearAll
      ? '确定清空回收站全部 ' + list.length + ' 条记录吗？'
      : (list.length === 1
        ? '确定彻底删除「' + esc(list[0].item.product_name || '未命名产品') + '」吗？'
        : '确定彻底删除选中的 ' + list.length + ' 条记录吗？')) +
      '<br><span style="color:var(--danger);font-weight:600">彻底删除后不可恢复。</span>';
    const foot = $('confirmFoot');
    foot.innerHTML = '';
    const mk = (label, cls, fn) => {
      const b = document.createElement('button');
      b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn;
      foot.appendChild(b);
    };
    mk('取消', 'ghost', () => closeModal('modalConfirm'));
    mk('彻底删除', 'danger', () => {
      closeModal('modalConfirm');
      try {
        const n = Store.purgeTrash(ids);
        toast(clearAll ? '回收站已清空（共 ' + n + ' 条）' : '已彻底删除 ' + n + ' 条记录', 'ok');
        this.renderTrashModal();
        if ($('modalHistory').classList.contains('open')) this.renderHistoryModal();
      } catch (e) {
        console.error('[彻底删除失败]', e);
        toast('删除失败：' + (e && e.message ? e.message : '本地存储写入异常'), 'err');
      }
    });
    openModal('modalConfirm');
  },

  showView(name) {
    /* 记录来源视图供「返回上一级」使用：
       - 生成中过渡页(generating)不作为返回目标（生成结束/取消后应回到工作台而非已销毁的进度页） */
    const cur = this.currentView || 'home';
    if (name !== cur && cur !== 'generating') this._prevView = cur;
    this.currentView = name;
    $('viewHome').style.display = name === 'home' ? '' : 'none';
    $('viewGenerating').style.display = name === 'generating' ? '' : 'none';
    $('viewPrd').style.display = name === 'prd' ? '' : 'none';
    if ($('viewKb')) $('viewKb').style.display = name === 'kb' ? '' : 'none';
    this.syncNav(name);
    if (name === 'kb' && window.Phase2) Phase2.renderKb();
    /* 注意：此处不再清除 genTimer（生成进度驱动器）——
       旧逻辑在导航离开生成页时清掉它，导致进度条冻结、回到生成页看不到推进；
       genTimer 生命周期由 _startGenerate 的 finally 统一管理，与导航解耦 */
    if (name === 'home') { this.checkShort(); this.updateGenerateBtn(); this.growDesc(); }
  }
};

function openModal(id) { $(id).classList.add('open'); }
function closeModal(id) { $(id).classList.remove('open'); }
function toggleMenu(id) {
  const m = $(id);
  const was = m.classList.contains('open');
  closeMenus();
  if (!was) m.classList.add('open');
}
function closeMenus() { document.querySelectorAll('.menu.open').forEach(m => m.classList.remove('open')); }

document.addEventListener('DOMContentLoaded', () => App.init());
