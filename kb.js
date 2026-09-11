/* ============================================================
   AI PRD 助手 - Phase 2：企业PRD知识库与质量闭环
   模块：KBStore / 解析 / 生成管线 / 质量评分 / 自动修正
   依赖（运行时由 app.js 提供）：$ / esc / toast / Store / llmChat /
        parseJsonLoose / buildSystemPrompt / buildUserPrompt /
        getSections / getSectionTitle / getTemplateRenderers /
        finalizeSectionHtml / openModal / closeModal
   ============================================================ */
'use strict';

/* ============ 编码自动检测 ============ */
/* 文件可能是 UTF-8 或 GBK/ANSI（Windows 记事本另存常见）。
   先按 UTF-8 严格模式解码（非法字节序列会抛错），失败则回落 GBK，最后兜底宽松 UTF-8。 */
function decodeSmart(buf) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); }
  catch (e) { /* 非 UTF-8，继续尝试 */ }
  try { return new TextDecoder('gbk').decode(buf); } catch (e) { /* 浏览器不支持 GBK 时走兜底 */ }
  return new TextDecoder('utf-8').decode(buf);
}

/* ============ 知识库存储 ============ */
const KBStore = {
  docsKey: 'prd_kb_docs_v1',
  getDocs() { try { return JSON.parse(localStorage.getItem(this.docsKey)) || []; } catch (e) { return []; } },
  saveDocs(list) {
    try { localStorage.setItem(this.docsKey, JSON.stringify(list)); return true; }
    catch (e) { toast('知识库保存失败（浏览器存储空间不足）：请删除部分旧 PRD 或文档后重试。', 'err'); return false; }
  },
  getDoc(id) { return this.getDocs().find(d => d.id === id) || null; },
  addDoc(doc) {
    const list = this.getDocs();
    list.push(doc);
    return this.saveDocs(list);
  },
  updateDoc(id, patch) {
    const list = this.getDocs();
    const i = list.findIndex(d => d.id === id);
    if (i < 0) return false;
    Object.assign(list[i], patch);
    return this.saveDocs(list);
  },
  removeDoc(id) { return this.saveDocs(this.getDocs().filter(d => d.id !== id)); },
  /* 同名同类型替换视为升级版本 V1.0 -> V1.1 */
  bumpVersion(v) {
    const m = /^V(\d+)\.(\d+)$/.exec(String(v || 'V1.0'));
    if (!m) return 'V1.1';
    return 'V' + m[1] + '.' + (parseInt(m[2], 10) + 1);
  },
  activeDoc(type) { return this.getDocs().find(d => d.type === type && d.active && d.parseStatus === 'ok') || null; },
  activeExamples() { return this.getDocs().filter(d => d.type === 'example' && d.active && d.parseStatus === 'ok'); },
  clearAll() { localStorage.removeItem(this.docsKey); }
};

const DOC_TYPES = {
  charter: { label: '立项报告模板', hint: '决定立项报告章节结构与填写要求（渲染沿用系统内置 8 章结构，模板写作要点将注入生成过程）' },
  prd: { label: '用户需求PRD模板', hint: '决定 PRD 章节结构，生成时严格按此模板结构输出' },
  example: { label: 'PRD示例 / 优秀案例', hint: '仅用于学习颗粒度、表达方式与需求拆解方法，严禁复制案例内容' }
};

/* 按文件名自动识别文档类型（原上传类型下拉框已移除）
   含「立项」→ 立项报告模板；含 PRD/需求说明书 → 用户需求PRD模板；其余 → 优秀案例 */
function inferDocType(name) {
  const n = String(name || '');
  if (n.indexOf('立项') >= 0) return 'charter';
  if (/prd|需求说明书|需求文档/i.test(n)) return 'prd';
  return 'example';
}

/* ============ 解析 Prompt ============ */
const PARSE_MARKER = '【输出要求】输出严格 JSON，不要输出任何其他文字，不要用 markdown 代码块。';

function templateParsePrompt(docType) {
  const typeTxt = docType === 'charter'
    ? '这是一份企业《立项报告》模板'
    : '这是一份企业《用户需求说明书 / PRD》模板';
  return [
    typeTxt + '。请对其进行结构化解析，形成机器可理解的模板规范。提取要求：',
    '1. document_structure：完整章节树（保留原文编号与标题、原始顺序，不得增删改）；每节含 id（如 s1、s1_1）、no（编号）、title（标题）、required（是否必填）、writing_points（原文中的写作要点/说明，没有则空字符串）、tables（该节包含的表格结构，含 columns 列名数组与 id_prefix 如 UNF/UNP，没有则空数组）。',
    '2. required_sections / optional_sections：必填与选填章节 id 列表（依据模板结构判断；正文含固定表格或固定勾选项的为必填）。',
    '3. field_definitions：模板中的字段/勾选项定义（如项目类别、产品类型等，含 options 选项数组、multi 是否多选）。',
    '4. table_structures：所有固定表格的列结构（section 关联章节 id、name、columns、id_prefix、示例行信息）。',
    '5. writing_rules：从模板写作要点中提炼的填写规则（数组，每条一句话）。',
    '6. quality_rules：从评审要点中提炼的质量要求（数组）。',
    '7. terminology：模板中的固定术语与枚举值（数组）。',
    '8. style_rules：文风与格式要求（数组）。',
    '9. granularity_rules：模板对各章节内容颗粒度的要求（数组，如"功能需求需按模块分列"）。',
    PARSE_MARKER,
    '输出 JSON 结构：{"document_type":"' + (docType === 'charter' ? 'charter_template' : 'prd_template') + '","title":"模板标题","document_structure":[...],"required_sections":[],"optional_sections":[],"field_definitions":[],"table_structures":[],"writing_rules":[],"quality_rules":[],"terminology":[],"style_rules":[],"granularity_rules":[]}'
  ].join('\n');
}

function exampleParsePrompt() {
  return [
    '这是一份企业历史上被认可的优秀 PRD/立项报告案例。你的任务不是复制内容，而是学习"写法"。严禁在输出中保留案例中的具体产品名称、公司名称、用户数据、业务数据、功能名称、市场数据等事实信息。',
    '请分析并输出：',
    '1. example_summary：一句话概括文档类型与整体结构方法（不含具体业务信息）。',
    '2. document_structure：章节结构树（id/no/title/children），用于理解组织方式。',
    '3. granularity_rules：该案例各部分写到什么颗粒度（例如：每个功能需求包含哪些要素：背景/流程/输入/处理/输出/异常/验收标准；每条验收标准是否可测试等）。这是最重要的输出。',
    '4. writing_rules：需求拆解方式、功能描述方式、用户故事写法、异常场景写法（数组，每条一句话，描述"怎么写"而非"写了什么"）。',
    '5. user_story_style：用户故事的表达句式范式（不含具体内容）。',
    '6. acceptance_style：验收标准的表达范式（如"可验证的条件 + 观察方法 + 通过判据"）。',
    '7. risk_style：风险的描述与分级方式。',
    '8. table_usage：表格的使用方式（哪些信息用表格承载、典型列语义）。',
    '9. terminology：该团队使用的专业术语与固定表达（如优先级枚举 Must have/Should have/Nice to have）。',
    '10. style_rules：标题风格、章节命名、句式、语气特征（数组）。',
    '11. length_characteristics：内容长度特征（如章节平均段落量、表格行数量级）。',
    PARSE_MARKER,
    '输出 JSON 结构：{"document_type":"example","title":"...","example_summary":"...","document_structure":[...],"granularity_rules":[],"writing_rules":[],"user_story_style":"...","acceptance_style":"...","risk_style":"...","table_usage":[],"terminology":[],"style_rules":[],"length_characteristics":"..."}'
  ].join('\n');
}

/* ============ 生成 / 评审 Prompt ============ */
const PRIO_RULE = [
  '【信息优先级（必须严格执行）】',
  '1. 用户当前输入的信息 > 2. 当前启用的企业PRD模板 > 3. 企业PRD生成规则 > 4. 历史优秀PRD案例写法 > 5. 你的自身推理。',
  '如果用户输入与企业模板存在冲突：不得静默覆盖，按用户输入生成，并在相应位置标注「用户需求与当前企业模板存在差异，请确认」。'
].join('\n');

const FORBID_RULE = [
  '【严禁事项】',
  '- 把案例内容/企业信息/用户数据/市场数据/产品参数复制到新项目；案例只提供写法，不提供事实。',
  '- 为了填满模板而虚构信息；缺信息时以「待确认：需补充的内容」标注。',
  '- 把 AI 推断写成用户事实；把 AI 建议写成既定需求（技术方案须带「AI建议，需研发确认」口径）。',
  '- 自行改变模板章节结构与顺序、删除模板字段。',
  '- 需求与功能之间没有对应关系；功能描述过于笼统；验收标准无法验证。'
].join('\n');

const MARKER_RULE = '【信息来源标记】重要信息须区分来源：用户提供 / AI分析 / AI建议 / 外部信息 / 待确认。不得混淆。';

function templateStructureBlock(doc) {
  if (!doc || !doc.parsed) return '';
  const p = doc.parsed;
  const walk = (nodes, depth) => (nodes || []).map(n =>
    '  '.repeat(depth) + '- [' + (n.no || n.id) + '] ' + n.title + (n.required === false ? '（选填）' : '') +
    (n.writing_points ? '｜写作要点：' + String(n.writing_points).slice(0, 120) : '') +
    (n.tables && n.tables.length ? '｜表格列：' + n.tables.map(t => (t.name || '') + '(' + (t.columns || []).join('/') + ')').join('；') : '') +
    (n.children && n.children.length ? '\n' + walk(n.children, depth + 1) : '')
  ).join('\n');
  return '【当前启用模板：《' + (doc.name || p.title || '企业模板') + '》V' + (doc.version || '1.0') + '】\n' +
    '章节结构（必须严格遵循，不得增删、不得调整顺序）：\n' + walk(p.document_structure, 0);
}

function exampleBlock(docs) {
  const parts = (docs || []).map((d, i) => {
    const p = d.parsed || {};
    const items = [].concat(p.granularity_rules || [], p.writing_rules || []);
    return '案例' + (i + 1) + '《' + (d.name || '') + '》V' + (d.version || '') + ' 学习结果：\n' +
      (items.slice(0, 10).map(x => '- ' + (typeof x === 'string' ? x : JSON.stringify(x))).join('\n') || '- 无') +
      (p.acceptance_style ? '\n- 验收标准句式：' + p.acceptance_style : '') +
      (p.user_story_style ? '\n- 用户故事句式：' + p.user_story_style : '');
  });
  return '【历史优秀案例写法（仅学习写法，严禁复制内容）】\n' + parts.join('\n');
}

/* ---------- PRD 生成（企业模板结构 / 内置模板增强） ---------- */
function buildEnterpriseGenSystem(prdTplDoc, examples, detailLevel) {
  const sections = prdTplDoc && prdTplDoc.parsed ? prdTplDoc.parsed.document_structure : [];
  const flat = [];
  const walk = (nodes, path) => (nodes || []).forEach(n => {
    flat.push({ id: n.id, no: n.no || '', title: n.title, depth: path.length,
      writing: n.writing_points || '', tables: n.tables || [] });
    walk(n.children, path.concat(n.id));
  });
  walk(sections, []);
  return [
    '你是一名遵循PRD规范的资深产品经理，负责撰写符合企业《' + (prdTplDoc.name || 'PRD模板') + '》的用户需求文档初稿。',
    templateStructureBlock(prdTplDoc),
    exampleBlock(examples),
    PRIO_RULE, FORBID_RULE, MARKER_RULE,
    '【输出 JSON 结构（严格遵循，不要 markdown 代码块）】',
    '{"product_name":"产品名称",',
    ' "sections":{"<章节id>":<内容>},',
    ' "traceability":[{"problem_id":"P1","need_id":"N1","goal_id":"","feature_id":"F1","requirement_id":"R1","acceptance_id":"A1"}],',
    ' "unknowns":["待确认信息"],"assumptions":["AI假设"],"conflicts":[{"desc":"","severity":"","suggestion":""}]}',
    'sections 的键必须是模板章节 id（' + flat.map(s => s.id).join(', ') + '）；有子章节的父章节，其值为以子章节 id 为键的对象；叶子章节的值为：字符串（段落）或 字符串数组（列表）或 对象数组（表格，键为列名）或 含命名子段的对象。',
    '模板中有固定表格的章节（如需求表 ' + flat.filter(s => s.tables.length).map(s => s.tables.map(t => t.id_prefix).join('/')).filter(Boolean).join(', ') + '），必须以对象数组输出，每行含模板全部列（ID 列按模板前缀编号如 UNF 001）。',
    '每个用户需求（N*）必须能在功能/需求表中找到对应条目并出现在 traceability 中；traceability 覆盖所有 needs。',
    (detailLevel && detailLevel !== '标准' ? '【详细程度】本次要求：' + ({ '简洁': '内容精炼，每节抓核心要点', '详细': '内容充分展开，覆盖主要分支与异常场景', '深度': '内容全面深入，覆盖异常、边界、权限、数据等细节' }[detailLevel] || '') + '。但不得突破企业模板颗粒度要求。' : '')
  ].filter(Boolean).join('\n');
}

function buildRaSystem() {
  return [
    '你是一名需求分析专家（结构化需求分析）。请根据产品描述与表单信息，将用户需求结构化拆解。',
    '输出严格 JSON（不要 markdown 代码块）：',
    '{"needs":[{"id":"N1","desc":"需求描述","priority":"高/中/低"}],"unknowns":["待确认信息"],"conflicts":[{"desc":"矛盾描述","severity":"高/中/低","suggestion":"消解建议"}]}',
    '要求：需求拆分到可验证颗粒度并按 N1/N2… 编号；描述中信息不足之处列入 unknowns；自相矛盾的描述列入 conflicts；严禁编造用户未提及的需求。'
  ].join('\n');
}

function reviewSchema() {
  return `输出严格 JSON（不要其他文字）：
{"scores":{"template_score":0,"completeness_score":0,"coverage_score":0,"function_score":0,"consistency_score":0,"acceptance_score":0,"factuality_score":0,"style_score":0},
 "section_compliance":[{"section":"章节名","status":"done|partial|missing","note":"说明"}],
 "completeness":[{"item":"检查项","status":"完整|部分完整|缺失|待确认","note":""}],
 "conflicts":[{"desc":"","severity":"高/中/低","suggestion":""}],
 "omissions":[{"need":"被遗漏的需求","note":""}],
 "traceability_gaps":["未映射到功能的需求/无对应需求的功能"],
 "issues":[{"type":"模板符合度|信息完整性|逻辑一致性|事实性|表达规范","section":"","desc":"","severity":"高/中/低"}],
 "suggestions":["改进建议"]}
评分标准（每维给 0 到满分之间的整数，评分必须真实反映问题，禁止人为提高）：template_score 满分20（模板符合度），completeness_score 满分20（需求完整度），coverage_score 满分15（用户需求覆盖度），function_score 满分15（功能完整度），consistency_score 满分10（逻辑一致性），acceptance_score 满分10（验收标准质量），factuality_score 满分5（事实可信度：有无编造、待确认标注是否充分），style_score 满分5（表达规范度）。`;
}

function buildReviewSystem(tplDesc) {
  return [
    '你是一名严格的企业 PRD 质量评审专家。请对给出的 PRD JSON 进行全面自检与评分。检查维度：模板符合度、结构完整性、信息完整性、用户需求覆盖率、需求→功能映射完整度、功能描述完整度、用户故事完整度、验收标准完整度、逻辑一致性、需求冲突、需求遗漏、重复需求、无依据事实、AI推断是否误标为事实、待确认信息、表述模糊、功能颗粒度一致性、与企业模板风格偏差。',
    tplDesc,
    '评审原则：一切以模板要求与用户原始输入为准；发现需求无功能对应、功能无验收标准、编造事实、与用户输入矛盾等问题必须如实扣分并列出；信息缺失标「缺失」，缺依据标「待确认」。' + reviewSchema()
  ].filter(Boolean).join('\n');
}

function buildCorrectSystem(tplDesc, gate, curScore) {
  return [
    '你负责根据质量评审结果修正 PRD JSON。只修复问题，不推倒重来；无法修复的事实缺失以「待确认：...」标注，严禁为提高分数而虚构信息。',
    '【目标】当前 PRD 质量评分为 ' + (curScore || 0) + '/100，质量门阈值为 ' + (gate || 85) + ' 分。请优先修复评审结果中扣分最严重的维度，确保修正后重新评分能达到 ' + (gate || 85) + ' 分及以上。',
    tplDesc,
    '修正重点：补齐缺失章节/字段、为无验收标准的功能补充可验证验收标准、修复需求→功能映射缺口、消除冲突或标注待确认、纠正来源标记。',
    '输出修正后的【完整】PRD JSON（结构与原 JSON 完全一致，所有章节键必须保留且内容不得为空，不要 markdown 代码块，不要附加说明）。'
  ].filter(Boolean).join('\n');
}

function truncate(s, n) { s = String(s || ''); return s.length > n ? s.slice(0, n) + '\n…(已截断)' : s; }

/* ============ 本地校验（不依赖 LLM 的硬检查） ============ */
function normalizeScores(scores) {
  const maxMap = { template_score: 20, completeness_score: 20, coverage_score: 15, function_score: 15, consistency_score: 10, acceptance_score: 10, factuality_score: 5, style_score: 5 };
  const out = {}; let sum = 0;
  Object.keys(maxMap).forEach(k => {
    let v = parseInt(scores && scores[k], 10);
    if (isNaN(v) || v < 0) v = 0;
    if (v > maxMap[k]) v = maxMap[k];
    out[k] = v; sum += v;
  });
  out.overall_score = sum;
  return out;
}

function localTraceabilityGaps(ra, prdJson) {
  const gaps = [];
  const needs = (ra && ra.needs) || [];
  const chains = (prdJson && prdJson.traceability) || [];
  if (!needs.length) return gaps;
  const covered = new Set(chains.map(c => c.need_id));
  needs.forEach(n => { if (n.id && !covered.has(n.id)) gaps.push('需求 ' + n.id + '「' + String(n.content).slice(0, 30) + '」未映射到任何功能'); });
  return gaps;
}

/* ============ 通用渲染（企业模板结构 JSON -> HTML） ============ */
function prettyKey(k) { return String(k).replace(/_/g, ' '); }

function renderGenericValue(v, depth) {
  depth = depth || 0;
  if (v == null || v === '') return '<p>待确认</p>';
  if (typeof v === 'string') return '<p>' + esc(v) + '</p>';
  if (typeof v === 'number' || typeof v === 'boolean') return '<p>' + esc(String(v)) + '</p>';
  if (Array.isArray(v)) {
    if (!v.length) return '<p>待确认</p>';
    if (v.every(x => x == null || typeof x !== 'object')) return '<ul>' + v.map(x => '<li>' + esc(x == null || x === '' ? '待确认' : x) + '</li>').join('') + '</ul>';
    const keys = [];
    v.slice(0, 6).forEach(o => Object.keys(o || {}).forEach(k => { if (keys.indexOf(k) < 0) keys.push(k); }));
    const rows = v.map(o => keys.map(k => { const val = (o || {})[k]; return Array.isArray(val) ? val.join('；') : (val == null || val === '' ? '待确认' : String(val)); }));
    const thead = '<tr>' + keys.map(k => '<th>' + esc(prettyKey(k)) + '</th>').join('') + '</tr>';
    const tbody = rows.map(r => '<tr>' + r.map(c => '<td>' + esc(c) + '</td>').join('') + '</tr>').join('');
    return '<table><thead>' + thead + '</thead><tbody>' + tbody + '</tbody></table>';
  }
  if (typeof v === 'object') {
    return Object.keys(v).map(k => {
      const title = prettyKey(k);
      return (depth < 3 ? '<h' + (depth === 0 ? '3' : '4') + '>' + esc(title) + '</h' + (depth === 0 ? '3' : '4') + '>' : '<p><strong>' + esc(title) + '：</strong></p>') + renderGenericValue(v[k], depth + 1);
    }).join('');
  }
  return '<p>' + esc(String(v)) + '</p>';
}

function renderEnterpriseSections(prd) {
  const doc = prd.enterpriseTemplate ? KBStore.getDoc(prd.enterpriseTemplate) : null;
  const struct = doc && doc.parsed ? doc.parsed.document_structure : [];
  const data = (prd.json && prd.json.sections) || {};
  const html = [];
  const renderNode = (n, idxPath) => {
    /* 用户编辑过的章节内容优先（与导出所见即所得一致），否则从结构化 JSON 渲染 */
    const edited = prd.sections && typeof prd.sections[n.id] === 'string' ? prd.sections[n.id] : null;
    const val = data[n.id];
    html.push('<section class="sec" id="sec-' + n.id + '" data-key="' + n.id + '"><h2><span class="secno">' + esc(n.no || '') + '</span>' + esc(n.title) + '</h2><div class="sec-body">' +
      (edited != null ? edited : (val == null ? '<p>【待补充：本章节缺失，可使用「AI重新生成」补充】</p>' : renderGenericValue(val, 0))) + '</div></section>');
    (n.children || []).forEach(c => renderNode(c, idxPath.concat(n.id)));
  };
  if (!struct.length) return '<p>企业模板结构丢失：对应模板文档已被删除，历史文档仅可查看与编辑。</p>';
  let no = 0;
  struct.forEach(n => { no++; renderNode(n, [String(no)]); });
  return html.join('');
}

/* ============ Phase 2 主控制器 ============ */
const Phase2 = {
  parsing: false,

  init() {
    /* 内置模板与解析生成的PRD规范体系已移除：一次性清理历史遗留数据（文档/规范/历史规范），
       清理一次后不再重复执行，保证此后上传的文档正常持久化 */
    try {
      if (!localStorage.getItem('prd_kb_purge_v1')) {
        localStorage.removeItem('prd_kb_docs_v1');
        localStorage.removeItem('prd_kb_standard_v1');
        localStorage.removeItem('prd_kb_std_history_v1');
        localStorage.setItem('prd_kb_purge_v1', '1');
      }
    } catch (e) { /* 存储不可用时静默跳过 */ }
    /* 顶部导航按钮在 index.html 中静态存在，此处绑定 */
    const btn = document.getElementById('btnKb');
    if (btn) btn.onclick = () => { App.showView('kb'); };
    this.bindKbUi();
  },

  /* 生成依据快照：记录本次生成使用的知识文档与配置 */
  genBasisSnapshot() {
    const docs = [];
    const ct = KBStore.activeDoc('charter'); if (ct) docs.push({ id: ct.id, name: ct.name, type: 'charter', version: ct.version });
    const pt = KBStore.activeDoc('prd'); if (pt) docs.push({ id: pt.id, name: pt.name, type: 'prd', version: pt.version });
    KBStore.activeExamples().forEach(d => docs.push({ id: d.id, name: d.name, type: 'example', version: d.version }));
    const cfg = Store.getConfig();
    return {
      enabled: false, docs: docs,
      model: cfg.model || '', detailLevel: cfg.detailLevel || '标准',
      generatedAt: new Date().toISOString()
    };
  },

  /* 评审输入摘要：保留结构、截断字符串/收拢数组，避免把 60KB 全文塞进评审请求导致超时与截断 */
  digestForReview(json, strMax) {
    strMax = strMax || 300;
    const cut = (v) => {
      if (typeof v === 'string') return v.length > strMax ? v.slice(0, strMax) + '…' : v;
      if (Array.isArray(v)) return v.slice(0, 12).map(cut);
      if (v && typeof v === 'object') {
        const o = {};
        Object.keys(v).slice(0, 24).forEach(k => { o[k] = cut(v[k]); });
        return o;
      }
      return v;
    };
    return cut(json);
  },

  /* ---------- 完整生成管线 ----------
     signal：来自 _startGenerate 的 AbortController.signal，用户点击「取消」后：
     每个阶段开始前即时检查中止；进行中的 LLM 请求通过 llmChat/llmJson 的 opts.signal 立即中断。 */
  async runPipeline(desc, fields, ui, signal) {
    const chk = () => {
      if (signal && signal.aborted) {
        const e = new Error('已取消生成');
        e.cancelled = true;
        throw e;
      }
    };
    const cfg = Store.getConfig();
    /* 质量门阈值可配置（设置页「质量门阈值」，默认 85）：评审总分低于该值才触发自动修正循环 */
    const gate = Math.min(100, Math.max(50, parseInt(cfg.qualityGate, 10) || 85));
    const template = cfg.template || 'charter';
    const prdTpl = KBStore.activeDoc('prd');
    const charterTpl = KBStore.activeDoc('charter');
    const examples = KBStore.activeExamples();
    const basis = this.genBasisSnapshot();

    /* 步骤列表对齐真实管线：整理产品信息 → 分析用户需求 → 生成 → 评分 → 修正 → 完成 */
    const steps = ['整理产品信息', '分析用户需求', '生成完整 PRD', 'AI自检与质量评分', '自动修正', '完成'];
    ui.setSteps(steps);
    ui.status('整理产品信息...');
    ui.active(0);

    const tplDesc = (prdTpl ? templateStructureBlock(prdTpl) : (charterTpl ? templateStructureBlock(charterTpl) : ''));

    /* 1) 整理产品信息：真实执行——收集产品描述、表单字段、模板结构、知识库示例与生成依据快照，组装为本次生成的输入包 */
    const inputPack = {
      descChars: desc.length,
      fieldKeys: Object.keys(fields || {}),
      template: template,
      hasParsedTemplate: !!(prdTpl || charterTpl),
      exampleDocs: examples.length,
      basisDocs: basis.docs.length
    };
    console.info('[管线] 整理产品信息完成：', JSON.stringify(inputPack));
    /* 整理完成 → 分析用户需求 */
    ui.done(0); ui.active(1);
    ui.status('分析用户需求...');

    /* 2) 需求结构化分析：真实 LLM 调用产出 ra（needs/unknowns/conflicts），供评审与修正阶段作需求覆盖参照；
       解析失败或返回异常时优雅降级为 null，不阻塞后续流程 */
    let ra = null;
    try {
      ra = await llmJson(cfg, [
        { role: 'system', content: buildRaSystem() },
        { role: 'user', content: '【产品描述】\n' + truncate(desc, 6000) +
          '\n\n【表单信息】\n' + truncate(JSON.stringify(fields || {}), 3000) }
      ], { timeout: 300000, signal });
      if (!ra || !Array.isArray(ra.needs)) ra = null;
    } catch (e) {
      if (e.cancelled || (signal && signal.aborted)) throw e;
      ra = null; /* 需求分析失败不阻断生成，仅缺少需求覆盖参照 */
    }
    chk();
    /* 分析完成 → 生成完整 PRD */
    ui.done(1); ui.active(2);
    ui.status('生成完整 PRD...');

    /* 2) 生成结构化 PRD：内置模板（charter/default）+ 已解析模板结构注入 —— 分章并行生成，单章失败仅重试该章 */
    chk();
    let prdJson;
    let failedChapters = null;
    {
      const sys = buildSystemPrompt(template);
      const enhanced = tplDesc ? [sys, '', tplDesc, exampleBlock(examples), PRIO_RULE, FORBID_RULE, MARKER_RULE].join('\n') : sys;
      const built = await generateChaptersParallel(cfg, desc, fields, template, {
        signal: signal,
        concurrency: 3,
        buildSystem: () => enhanced,
        extraUser: '',
        onChapterStart: (sec, attempt) => {
          ui.status((attempt > 1 ? '重试生成「' : '生成「') + sec.title + '」...');
        },
        onChapterDone: (sec, done, total) => {
          ui.status('分章生成：已完成 ' + done + '/' + total + ' 章');
        }
      });
      prdJson = built.json;
      failedChapters = built.failed;
    }
    /* 分章生成完成 → AI自检与质量评分：显式推进步骤 */
    ui.done(2); ui.active(3);
    ui.status('AI自检与质量评分...');

    /* 3) AI 自检 + 评分 + 自动修正循环（最多 3 轮） */
    const tplDescFull = tplDesc || ('当前模板：' + (template === 'charter' ? '企业立项报告模板（BDMB-YF-162，8章固定结构）'
      : template === 'urs' ? '企业用户需求说明书模板（BDMB-YF-001）'
      : template === 'srs' ? '企业产品需求规格说明书模板（BDMB-YF-002）'
      : '系统默认 PRD 模板（12章）'));
    let review = null;
    let rounds = 0;
    const MAX_ROUNDS = 3;
    const doReview = async () => {
      chk();
      /* 评审输入放宽到 1200 字符/章节、总量 60KB：原 300 字符 + 18KB 截断使评审只看到文档头部，
         后半章节根本未被评审，评分失真导致阈值判定不可信 */
      const rev = await llmJson(cfg, [
        { role: 'system', content: buildReviewSystem(tplDescFull) },
        { role: 'user', content: '【用户原始输入】\n' + truncate(desc + '\n' + JSON.stringify(fields || {}), 3000) +
          (ra ? '\n\n【需求结构化分析】\n' + truncate(JSON.stringify(ra), 6000) : '') +
          '\n\n【待评审 PRD JSON（摘要）】\n' + truncate(JSON.stringify(this.digestForReview(prdJson, 1200)), 60000) }
      ], { timeout: 480000, signal });
      rev.scores = normalizeScores(rev.scores);
      return rev;
    };
    review = await doReview();
    let gateNote = '';
    while (review.scores.overall_score < gate && rounds < MAX_ROUNDS) {
      chk();
      const prevScore = review.scores.overall_score;
      rounds++;
      /* 进入自动修正：步骤列表与状态文字同步推进（修复上下进度不同步） */
      ui.done(3); ui.active(4);
      ui.status('自动修正（第 ' + rounds + '/' + MAX_ROUNDS + ' 轮）...');
      /* 修正输入使用完整 PRD JSON：原 digest(800 字符)+30KB 截断使模型拿到的章节内容支离破碎，
         无法产出有效的完整修正稿（解析失败或内容劣化），复评分数永远上不去 */
      const r = await llmChat(cfg, [
        { role: 'system', content: buildCorrectSystem(tplDescFull, gate, prevScore) },
        { role: 'user', content: '【当前完整 PRD JSON（修正时保留既有结构与键名，不得删除或清空任何章节）】\n' + truncate(JSON.stringify(prdJson), 150000) +
          '\n\n【质量评审结果（总分 ' + prevScore + '/100，质量门阈值 ' + gate + '，请优先修复扣分最重的维度）】\n' + truncate(JSON.stringify(review), 20000) +
          (ra ? '\n\n【需求结构化分析（需求覆盖参照）】\n' + truncate(JSON.stringify(ra), 6000) : '') }
      ], { timeout: 480000, signal });
      /* 键级安全合并：逐章节键接受非空修正内容，绝不整体替换 prdJson —— 
         旧逻辑 fixed.product_name 等单个键命中即整体覆盖，模型只回传部分章节时会造成全文数据丢失 */
      try {
        const fixed = parseJsonLoose(r.content);
        if (fixed && typeof fixed === 'object' && !Array.isArray(fixed)) {
          const nonEmpty = (v) => v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && v.length === 0);
          const META_KEYS = ['scores', 'issues', 'suggestions', 'section_compliance', 'completeness', 'omissions', 'traceability_gaps'];
          if (fixed.sections && typeof fixed.sections === 'object' && !Array.isArray(fixed.sections)) {
            prdJson.sections = prdJson.sections || {};
            Object.keys(fixed.sections).forEach(k => { if (nonEmpty(fixed.sections[k])) prdJson.sections[k] = fixed.sections[k]; });
          }
          Object.keys(fixed).forEach(k => {
            if (k === 'sections' || META_KEYS.indexOf(k) >= 0) return;
            if (nonEmpty(fixed[k])) prdJson[k] = fixed[k];
          });
        }
      } catch (e) { /* 修正失败则保留当前版本，进入下一轮重试 */ }
      ui.status('再次质量评分...');
      review = await doReview();
      /* 分数停滞熔断：修正后复评分数无提升，说明当前修正策略已无效，提前结束避免空转浪费调用 */
      if (review.scores.overall_score <= prevScore) break;
    }
    if (review.scores.overall_score < gate) {
      gateNote = 'AI生成质量未达到建议标准（' + gate + '分），需要人工审核。';
    }
    /* 本地硬校验：需求→功能映射缺口 */
    const localGaps = localTraceabilityGaps(ra, prdJson);
    if (localGaps.length) {
      review.traceability_gaps = (review.traceability_gaps || []).concat(localGaps);
    }
    chk();
    /* 步骤收尾：评分/修正循环结束，无论是否进入过修正轮，均推进至「完成」
       （未进入修正轮时「自动修正」直接标记完成，避免悬空） */
    ui.done(3);
    ui.done(4);
    ui.active(5);
    ui.status('完成');

    /* 4) 组装 PRD 对象 */
    const now = new Date().toISOString();
    const prd = {
      id: uid(),
      product_name: (prdJson.product_name || fields.name || '未命名产品').toString().trim() || '未命名产品',
      createdAt: now, updatedAt: now,
      template: template,
      enterpriseTemplate: '',
      productDesc: desc, fields: fields,
      json: prdJson,
      requirementAnalysis: ra,
      failedSections: failedChapters,
      qualityReport: Object.assign({}, review, { rounds: rounds, gate_note: gateNote, reviewedAt: now }),
      genBasis: basis
    };
    prd.sections = buildSectionsFromJson(prdJson, template);
    return prd;
  },

  /* ---------- 企业模板 PRD 渲染 ---------- */
  renderPrd(prd) {
    if (prd.template === 'enterprise') {
      const name = prd.product_name || '未命名产品';
      let html = '<h1 id="docTitle">' + esc(name) + ' —— 用户需求说明书</h1>';
      html += '<div class="doc-meta">生成日期：' + fmtDate(prd.createdAt) + '　·　最近修改：' + fmtDate(prd.updatedAt) + '　·　企业模板：' + esc((KBStore.getDoc(prd.enterpriseTemplate) || {}).name || '已删除模板') + '</div>';
      html += renderEnterpriseSections(prd);
      return html;
    }
    return null; /* 交回 app.js 内置渲染 */
  },

  getSectionsFor(prd) {
    if (prd.template !== 'enterprise') return null;
    const doc = KBStore.getDoc(prd.enterpriseTemplate);
    const out = [];
    const walk = (nodes) => (nodes || []).forEach(n => { out.push({ key: n.id, no: n.no || '', title: n.title }); walk(n.children); });
    if (doc && doc.parsed) walk(doc.parsed.document_structure);
    return out;
  },

  /* ---------- 章节重新生成（7 种方式） ---------- */
  async regenSection(prd, key, mode) {
    const cfg = Store.getConfig();
    const modeTxt = {
      current: '按当前需求重新生成本章节，保持与其他章节一致。',
      template: '严格按照企业模板对该章节的要求重新生成本章节。',
      expand: '增强本章节详细程度：补充分支场景、异常处理、边界条件。缺失事实仍以「待确认」标注。',
      simplify: '精简本章节内容：保留核心信息，去除冗余表述。',
      fixlogic: '修正本章节逻辑问题：消除前后矛盾、补全因果链。',
      fillgap: '检查并补充本章节遗漏的信息点（对照模板要求）。',
      polish: '优化本章节表达：对齐PRD规范的语言风格与术语。'
    }[mode] || '按当前需求重新生成本章节。';

    let newHtml = null;
    if (prd.template === 'enterprise') {
      const doc = KBStore.getDoc(prd.enterpriseTemplate);
      const sec = [];
      const find = (nodes) => (nodes || []).forEach(n => { if (n.id === key) sec.push(n); find(n.children); });
      if (doc && doc.parsed) find(doc.parsed.document_structure);
      if (!sec.length) throw new Error('未找到章节定义');
      const sys = buildEnterpriseGenSystem(doc, KBStore.activeExamples(), Store.getConfig().detailLevel) +
        '\n【本次任务】只重新生成章节 ' + (sec[0].no || '') + '「' + sec[0].title + '」：' + modeTxt +
        ' 输出 JSON：{"sections":{"' + key + '":<该章节内容>}}，不要输出其他章节。';
      const user = '【产品描述】\n' + (prd.productDesc || '') + '\n\n【当前完整 PRD JSON（供上下文参照，勿整体修改）】\n' + truncate(JSON.stringify(prd.json), 40000);
      const j = await llmJson(cfg, [{ role: 'system', content: sys }, { role: 'user', content: user }], { timeout: 480000 });
      const val = j && j.sections ? j.sections[key] : null;
      if (val == null) throw new Error('AI 未返回该章节内容，请重试。');
      prd.json.sections[key] = val;
      newHtml = finalizeSectionHtml(renderGenericValue(val, 0));
    } else {
      const template = prd.template || 'default';
      const renderers = getTemplateRenderers(template);
      const extra = modeTxt + ' 输出严格 JSON。';
      const r = await llmJson(cfg, [
        { role: 'system', content: buildSystemPrompt(template) },
        { role: 'user', content: buildSectionPrompt(key, prd.productDesc, prd.fields || {}, template) + '\n\n' + extra }
      ], { timeout: 480000 });
      const json = r;
      const data = (template === 'charter' && key === 'overview') ? json : json[key];
      if (!data) throw new Error('AI 未返回该章节内容，请重试。');
      newHtml = finalizeSectionHtml(renderers[key](data));
      prd.json[key] = data;
    }
    prd.sections[key] = newHtml;
    prd.updatedAt = new Date().toISOString();
    if (prd.qualityReport) prd.qualityReport.stale = true;
    Store.upHistory(Object.assign({}, prd));
    return newHtml;
  },

  bindKbUi() {
    const self = this;
    $('kbUploadBtn').onclick = () => $('kbFileInput').click();
    $('kbFileInput').onchange = async (e) => {
      const f = e.target.files[0];
      if (!f) return;
      const type = inferDocType(f.name);
      const extMatch = /\.(docx?|pdf)$/i.exec(f.name);
      if (extMatch) {
        /* Word/PDF 二进制格式：由本地服务 /api/extract 提取文本后入库（限 10MB） */
        if (f.size > 10 * 1024 * 1024) { toast('文件过大（Word/PDF 限 10MB），请拆分或压缩后重试', 'err'); e.target.value = ''; return; }
        await self.importBinaryDoc(f, type);
      } else {
        if (f.size > 2 * 1024 * 1024) { toast('文件过大（限 2MB），请上传 .md/.txt 文本文件', 'err'); e.target.value = ''; return; }
        try {
          /* 读 ArrayBuffer 后智能解码（UTF-8 / GBK 自动检测），避免固定编码导致乱码 */
          const buf = await f.arrayBuffer();
          self.importDoc(f.name, decodeSmart(buf), type);
        } catch (err) {
          toast('文件读取失败', 'err');
        }
      }
      e.target.value = '';
    };
  },

  /* ---------- Word/PDF 二进制文件：调用本地服务提取文本 ----------
     提取方式（服务端 /api/extract）：
     .docx 零依赖（ZIP+inflateRaw 解压 document.xml）；.doc 走 word-extractor；
     .pdf 走 pdf-parse 文本层（扫描件/图片型 PDF 无文字层时服务端明确报错）。
     提取范围：正文+表格文本（段落→换行、表格列→制表符），不含页眉页脚/图片/批注。 */
  async importBinaryDoc(file, type) {
    const ext = (/\.([a-z0-9]+)$/i.exec(file.name) || [])[1] || '';
    let resp = null;
    try {
      resp = await fetch('/api/extract?ext=' + encodeURIComponent(ext.toLowerCase()), {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: file
      });
    } catch (err) {
      toast('无法连接本地解析服务：请通过 http://localhost:8787 访问本页面（双击 启动应用.bat 启动）后再上传 Word/PDF', 'err');
      return false;
    }
    let data = null;
    try { data = await resp.json(); } catch (e2) { /* 非 JSON 响应（如旧服务 404） */ }
    if (!resp.ok || !data || data.ok === false) {
      const msg = data && data.error ? data.error : '提取服务响应异常（HTTP ' + resp.status + '，请重启本地服务后重试）';
      toast('「' + file.name + '」提取失败：' + msg, 'err');
      return false;
    }
    const text = String(data.text || '').trim();
    if (!text) {
      toast('「' + file.name + '」未提取到文本内容：可能为空文档或纯图片内容', 'err');
      return false;
    }
    return this.importDoc(file.name, text, type, false, data.format || ext.toLowerCase());
  },

  importDoc(name, content, type, silent, format) {
    const docs = KBStore.getDocs();
    const exist = docs.find(d => d.name === name && d.type === type);
    const now = new Date().toISOString();
    if (exist) {
      /* 替换内容 = 版本升级，需重新解析 */
      exist.content = content;
      if (format) exist.format = format;
      exist.version = KBStore.bumpVersion(exist.version);
      exist.uploadedAt = now;
      exist.parseStatus = 'pending';
      exist.parsed = null;
      if (!KBStore.saveDocs(docs)) return false;
      if (!silent) toast('已替换「' + name + '」并升级到 ' + exist.version + '，请重新解析', 'ok');
      this.renderKb();
      return true;
    }
    const doc = {
      id: uid(), name: name, type: type, content: content,
      format: format || (/\.md$|\.txt$|\.markdown$/i.test(name) ? 'text' : ''),
      uploadedAt: now, version: 'V1.0',
      active: true, parseStatus: 'pending', parsed: null
    };
    if (!KBStore.addDoc(doc)) return false;
    if (!silent) toast('已上传「' + name + '」（识别为：' + (DOC_TYPES[type] ? DOC_TYPES[type].label : type) + '），请点击「解析」', 'ok');
    this.renderKb();
    return true;
  },

  async parseDoc(id) {
    if (this.parsing) { toast('正在解析其他文档，请稍候', 'err'); return; }
    const doc = KBStore.getDoc(id);
    if (!doc) return;
    const cfg = Store.getConfig();
    if (!cfg.baseUrl || !cfg.apiKey || !cfg.model) { toast('请先配置大模型 API', 'err'); App.openSettings(); return; }
    this.parsing = true;
    KBStore.updateDoc(id, { parseStatus: 'parsing' });
    this.renderKb();
    try {
      const parsed = await llmJson(cfg, [
        { role: 'system', content: doc.type === 'example' ? '你是PRD规范分析引擎，擅长从优秀案例中提炼写作方法与颗粒度标准。' : '你是企业文档模板结构化解析引擎，擅长将模板文档转为机器可读规范。' },
        { role: 'user', content: (doc.type === 'example' ? exampleParsePrompt() : templateParsePrompt(doc.type)) + '\n\n【文档内容】\n' + truncate(doc.content, 60000) }
      ], { timeout: 300000 });
      KBStore.updateDoc(id, { parseStatus: 'ok', parsed: parsed, parsedAt: new Date().toISOString() });
      toast('「' + doc.name + '」解析成功', 'ok');
      if (doc.type === 'example') KBStore.updateDoc(id, { parseStatus: 'ok' });
    } catch (e) {
      KBStore.updateDoc(id, { parseStatus: 'fail', parseError: e.message });
      toast('解析失败：' + e.message, 'err');
    } finally {
      this.parsing = false;
      this.renderKb();
    }
  },

  renderKb() {
    const docs = KBStore.getDocs();
    const statusMap = { pending: '<span style="color:#d97706">待解析</span>', parsing: '<span style="color:var(--primary)">解析中…</span>', ok: '<span style="color:var(--ok)">解析成功</span>', fail: '<span style="color:var(--danger)">解析失败</span>' };
    /* 状态面板 */
    const tplDocs = docs.filter(d => d.type !== 'example');
    const exDocs = docs.filter(d => d.type === 'example');
    const tplOk = tplDocs.filter(d => d.parseStatus === 'ok').length;
    const exOk = exDocs.filter(d => d.parseStatus === 'ok').length;
    $('kbStatus').innerHTML =
      '<div class="kb-stat"><span class="kb-stat-num">已解析 ' + tplOk + ' 份</span><span>模板解析</span></div>' +
      '<div class="kb-stat"><span class="kb-stat-num">已学习 ' + exOk + ' 份</span><span>案例学习</span></div>';
    /* 文档表（最多展示 5 条，超出折叠，可展开/收起） */
    const MAX_VISIBLE = 5;
    const folded = docs.length > MAX_VISIBLE && !this.docsExpanded;
    const shownDocs = folded ? docs.slice(0, MAX_VISIBLE) : docs;
    const box = $('kbDocTable');
    if (!docs.length) {
      box.innerHTML = '<div class="empty"><div class="big">知识库为空</div>上传企业模板与优秀案例，解析后其结构与写法将注入 PRD 生成过程。</div>';
    } else {
      const foldRow = docs.length > MAX_VISIBLE
        ? (folded
          ? '<tr class="fold-row"><td colspan="7"><span class="link" data-act="fold">展开全部 ' + docs.length + ' 份文档 ▾（已折叠 ' + (docs.length - MAX_VISIBLE) + ' 份）</span></td></tr>'
          : '<tr class="fold-row"><td colspan="7"><span class="link" data-act="fold">收起 ▴</span></td></tr>')
        : '';
      const FMT_LABEL = { docx: 'DOCX', doc: 'DOC', pdf: 'PDF' };
      box.innerHTML = '<table class="htable"><thead><tr><th>文件名称</th><th>类型</th><th>版本</th><th>上传时间</th><th>状态</th><th>解析状态</th><th>操作</th></tr></thead><tbody>' +
        shownDocs.map(d => '<tr>' +
          '<td>' + esc(d.name) +
            (d.format && FMT_LABEL[d.format] ? ' <span class="tag ext">' + FMT_LABEL[d.format] + '</span>' : '') +
            (d.active ? ' <span class="tag user">当前使用</span>' : '') + '</td>' +
          '<td>' + esc(DOC_TYPES[d.type].label) + '</td>' +
          '<td>' + esc(d.version) + '</td>' +
          '<td>' + fmtDate(d.uploadedAt) + '</td>' +
          '<td>' + (d.active ? '<span style="color:var(--ok)">启用</span>' : '停用') + '</td>' +
          '<td>' + (statusMap[d.parseStatus] || d.parseStatus) + '</td>' +
          '<td class="kb-ops">' +
          '<span class="link" data-act="view" data-id="' + d.id + '">查看</span>' +
          (d.parseStatus === 'ok' ? '<span class="link" data-act="parsed" data-id="' + d.id + '">解析结果</span>' : '') +
          '<span class="link" data-act="parse" data-id="' + d.id + '">解析</span>' +
          '<span class="link" data-act="toggle" data-id="' + d.id + '">' + (d.active ? '停用' : '启用') + '</span>' +
          '<span class="link danger" data-act="del" data-id="' + d.id + '">删除</span>' +
          '</td></tr>').join('') + foldRow + '</tbody></table>';
      box.querySelectorAll('[data-act]').forEach(el => {
        el.onclick = () => {
          const act = el.getAttribute('data-act');
          if (act === 'fold') { this.docsExpanded = !this.docsExpanded; this.renderKb(); return; }
          const id = el.getAttribute('data-id');
          const d = KBStore.getDoc(id);
          if (!d) { toast('文档不存在', 'err'); return; }
          if (act === 'view') this.openDocView('文档内容：' + d.name, d.content);
          else if (act === 'parsed') this.openDocView('解析结果：' + d.name, JSON.stringify(d.parsed, null, 2));
          else if (act === 'parse') this.parseDoc(id);
          else if (act === 'toggle') { KBStore.updateDoc(id, { active: !d.active }); this.renderKb(); }
          else if (act === 'del') this.confirmDelDoc(id);
        };
      });
    }
  },

  confirmDelDoc(id) {
    const d = KBStore.getDoc(id);
    if (!d) return;
    $('confirmTitle').textContent = '删除确认';
    $('confirmMsg').innerHTML = '确定从知识库删除「' + esc(d.name) + '」吗？<br><span style="color:var(--danger);font-weight:600">删除后不可恢复。</span>';
    const foot = $('confirmFoot');
    foot.innerHTML = '';
    const mk = (label, cls, fn) => { const b = document.createElement('button'); b.className = 'btn ' + cls; b.textContent = label; b.onclick = fn; foot.appendChild(b); };
    mk('取消', 'ghost', () => closeModal('modalConfirm'));
    mk('删除', 'danger', () => { closeModal('modalConfirm'); KBStore.removeDoc(id); toast('已删除', 'ok'); this.renderKb(); });
    openModal('modalConfirm');
  },

  openDocView(title, content) {
    $('docViewTitle').textContent = title;
    $('docViewBody').innerHTML = '<pre class="doc-view-pre">' + esc(content) + '</pre>';
    openModal('modalDocView');
  },

  /* ============ 质量报告 / 生成依据 UI ============ */
  qualityBadge(qr) {
    if (!qr || !qr.scores) return '';
    const s = qr.scores.overall_score;
    const cls = s >= 85 ? 'ok' : (s >= 70 ? 'warn' : 'bad');
    return '<span class="qbadge qbadge-' + cls + '" id="qbadge" title="点击查看详细检查结果">质量评分 ' + s + '/100' + (qr.stale ? '（章节已修改，评分供参考）' : '') + '</span>';
  },

  openQualityReport(prd) {
    const qr = prd.qualityReport;
    if (!qr || !qr.scores) { toast('该 PRD 无质量报告（Phase 1 时期生成）', 'err'); return; }
    const sc = qr.scores;
    const dims = [
      ['模板符合度', sc.template_score, 20], ['需求完整度', sc.completeness_score, 20],
      ['需求覆盖度', sc.coverage_score, 15], ['功能完整度', sc.function_score, 15],
      ['逻辑一致性', sc.consistency_score, 10], ['验收标准质量', sc.acceptance_score, 10],
      ['事实可信度', sc.factuality_score, 5], ['表达规范度', sc.style_score, 5]
    ];
    let html = '<div class="qr-overall">总体评分 <b>' + sc.overall_score + '</b> / 100' +
      (qr.gate_note ? '<div class="alert err show" style="margin-top:8px">⚠ ' + esc(qr.gate_note) + '</div>' : '') +
      (qr.stale ? '<div class="alert warn show" style="margin-top:8px">部分章节经过手动/重新生成，评分仅供参考，可点击「重新检查」。</div>' : '') + '</div>';
    html += '<div class="qr-dims">' + dims.map(d => {
      const pct = Math.round(d[1] / d[2] * 100);
      const color = pct >= 85 ? 'var(--ok)' : (pct >= 70 ? '#d97706' : 'var(--danger)');
      return '<div class="qr-dim"><span class="qr-dim-name">' + d[0] + '</span><div class="qr-bar"><div class="qr-bar-fill" style="width:' + pct + '%;background:' + color + '"></div></div><span class="qr-dim-val">' + d[1] + '/' + d[2] + '</span></div>';
    }).join('') + '</div>';
    const listBlock = (title, items, fmt) => {
      if (!items || !items.length) return '';
      return '<h4>' + title + '（' + items.length + '）</h4><ul class="qr-list">' + items.map(x => '<li>' + fmt(x) + '</li>').join('') + '</ul>';
    };
    if (qr.section_compliance && qr.section_compliance.length) {
      html += '<h4>模板符合度</h4><table class="htable"><thead><tr><th>章节</th><th>状态</th><th>说明</th></tr></thead><tbody>' +
        qr.section_compliance.map(s => '<tr><td>' + esc(s.section || '') + '</td><td>' +
          ({ done: '<span style="color:var(--ok)">✓ 已完成</span>', partial: '<span style="color:#d97706">⚠ 内容不足</span>', missing: '<span style="color:var(--danger)">✕ 缺失</span>' }[s.status] || esc(s.status || '')) +
          '</td><td>' + esc(s.note || '') + '</td></tr>').join('') + '</tbody></table>';
    }
    if (qr.completeness && qr.completeness.length) {
      html += '<h4>信息完整性</h4><table class="htable"><thead><tr><th>检查项</th><th>状态</th><th>说明</th></tr></thead><tbody>' +
        qr.completeness.map(s => '<tr><td>' + esc(s.item || '') + '</td><td>' + esc(s.status || '') + '</td><td>' + esc(s.note || '') + '</td></tr>').join('') + '</tbody></table>';
    }
    html += listBlock('发现的问题', qr.issues, x => '<b>' + esc(x.type || '') + '</b>' + (x.section ? '［' + esc(x.section) + '］' : '') + '：' + esc(x.desc || '') + ' <span class="tag ' + (x.severity === '高' ? 'wait' : 'guess') + '">' + esc(x.severity || '') + '</span>');
    html += listBlock('需求冲突（不得自行取舍，请人工确认）', qr.conflicts, x => esc(x.desc || '') + (x.suggestion ? '｜建议：' + esc(x.suggestion) : ''));
    html += listBlock('需求遗漏', qr.omissions, x => esc(x.need || '') + (x.note ? '｜' + esc(x.note) : ''));
    html += listBlock('需求→功能映射缺口', qr.traceability_gaps, x => esc(x));
    html += listBlock('改进建议', qr.suggestions, x => esc(x));
    html += '<p class="hint">自动修正轮次：' + (qr.rounds || 0) + ' · 评审时间：' + fmtDate(qr.reviewedAt) + '</p>';
    $('qrBody').innerHTML = html;
    openModal('modalQuality');
  },

  openBasis(prd) {
    const b = prd.genBasis;
    if (!b) { toast('该 PRD 无生成依据记录（Phase 1 时期生成）', 'err'); return; }
    let html = '<p>本 PRD 基于以下知识与配置生成：</p><ul class="qr-list">';
    (b.docs || []).forEach(d => {
      const label = d.type === 'charter' ? '企业立项报告模板' : (d.type === 'prd' ? '企业用户需求PRD模板' : 'PRD优秀案例');
      html += '<li>✓ ' + label + '《' + esc(d.name) + '》' + esc(d.version || '') + '</li>';
    });
    if (!(b.docs || []).length) html += '<li>○ 未使用企业模板/案例</li>';
    html += '<li>模型：' + esc(b.model || '') + ' · 详细程度：' + esc(b.detailLevel || '标准') + '</li>';
    html += '<li>生成时间：' + fmtDate(b.generatedAt) + '</li></ul>';
    html += '<p class="hint">该内容基于企业PRD模板及历史优秀PRD案例生成；案例仅用于学习写法，其内容不构成新项目事实。</p>';
    $('basisBody').innerHTML = html;
    openModal('modalBasis');
  }
};
window.Phase2 = Phase2;
