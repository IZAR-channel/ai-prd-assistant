/* ==================================================================
 * 企业级 PRD 生成模板（第二、三套）
 * UserRequirementPRDTemplate  —— 用户需求PRD（BDMB-YF-001）
 * ProductRequirementPRDTemplate —— 产品需求PRD（BDMB-YF-002）
 * 结构/写作规范/字段映射来源：templates/*.json（由真实模板与
 * GF-2026001 撰写规范解析生成）。案例文件仅学习写法，禁止复制内容。
 * 依赖 app.js 中的工具函数：esc/para/h3/tbl/ul/secBadge/objVal/listVal/asList
 * ================================================================== */
(function () {
  'use strict';

  /* ---------- 企业写作规范（来源 GF-2026001 V1.0 产品需求撰写规范） ---------- */
  const URS_RULES = [
    '【用户需求说明书语言规范（GF-2026001）】',
    '1. 语言风格：业务化、场景化，用户视角。禁止出现 API接口、数据库、算法逻辑、代码实现等底层技术术语；使用「上传、查看、筛选、导出」等用户可直观理解的动作词汇。',
    '2. 场景化句式：每条用户需求必须符合「当[触发条件/前置状态]时，[用户角色]希望[执行操作]，以便[达成目标/获得价值]」的句式结构。',
    '3. 可追溯性：每条用户需求分配唯一标识符，格式为 UN 类别字符 3位数字编号（如 UN F 001），类别字符用大写英文字母（F=功能、P=性能、I=交互、G=包装、L=标贴、A=附件、C=兼容性、U=可用性、R=可靠性），编号按章节内顺序递增。',
    '4. 优先级固定使用三级：Must have / Should have / Nice to have（定义见 3.1 需求等级，逐字保留模板定义）。',
    '5. SMART原则：需求描述必须具体、可衡量，避免「快速响应」类模糊词。',
    '6. 医疗器械语境：预期使用人群应为专业临床医护人员或在专业临床医护人员指导下使用。',
    '7. 结构锁定：不得增删章节、调整顺序、修改标题名称。如确需补充模板之外的内容，写入该章末尾「补充内容」小节，不得破坏企业模板结构。'
  ];
  const SRS_RULES = [
    '【产品需求规格说明书语言规范（GF-2026001）】',
    '1. 语言风格：结构化、技术化，面向开发与测试团队；每条需求是可开发、可测试、可追溯的技术指令。',
    '2. 结构化表达：每条产品需求包含唯一ID（PN-001 格式，按章节顺序递增）、需求描述、优先级（高/中/低）。',
    '3. SMART原则：需求描述必须具体、可衡量、可实现、相关、有时限。禁止「系统应快速响应」，应为「系统应在用户点击查询按钮后2秒内返回结果列表」。',
    '4. 可追溯性：用户需求说明书中的所有需求条款应在本说明书中逐一转化落实；输入来源可不写明，但不得与用户需求矛盾。',
    '5. 法规时效性：引用的所有标准及法规须注明现行有效版本号；无法确认版本时以【待确认版本】标注，不得虚构。',
    '6. 不限制具体设计方案或代码实现。',
    '7. UI规则：凡涉及UI界面的交互需求统一归入「界面需求」小节，不在「交互需求」中重复描述。',
    '8. 结构锁定：不得增删章节、调整顺序、修改标题名称。模板之外的补充内容写入该章末尾「补充内容」小节。'
  ];

  /* ---------- 固定文本（锁定，逐字保留模板原文） ---------- */
  const URS_LEVEL_DEF = [
    'Must have:设备基本属性和功能，该类需要在产品发布时必须完成，如果缺失，产品不能发布。',
    'Should have:该类需求可以为用户提供优质的服务，实现的越多，用户越满意，需尽可能多的完成。若果缺失，产品能发布，但不能达到预期目标。',
    'Nice to have：该类需求给用户提供出乎意料的产品属性，最好能够完成。'
  ];
  function ursAppendixHtml() {
    return '<p>用户需求ID编码规则：UN X XXX</p>' +
    '<p>UN 表示  User Need ；</p>' +
    '<p>X  表示用户需求类别，用大写英文字符表示；</p>' +
    '<p>XXX 表示需求的唯一数字编号，用3位数字表示；</p>' +
    '<p>用户需求类别字符定义：</p>' +
    tbl(['字符', '英文释义', '中文释义'], [
      ['F', 'Functional', '功能需求'], ['P', 'Performance', '性能需求'],
      ['I', 'Interaction', '交互需求'], ['G', 'packaGing', '包装需求'],
      ['L', 'LabeLing', '标贴需求'], ['A', 'Accessory', '附件需求'],
      ['C', 'Compatibility', '兼容性需求'], ['U', 'Usability', '可用性需求'],
      ['R', 'Reliability', '可靠性需求']
    ]);
  }

  /* ---------- 用户需求PRD：章节定义 ---------- */
  const URS_SECTIONS = [
    { key: 'overview', no: '1', title: '概述' },
    { key: 'user_env', no: '2', title: '用户环境' },
    { key: 'requirements', no: '3', title: '用户需求内容' },
    { key: 'appendix', no: '附录A', title: '附录A', fixed: true }
  ];

  const URS_SCHEMA = `输出严格 JSON（不要输出任何其他文字、不要用 markdown代码块），固定结构如下（键名不可更改，模板章节不可增删、不可调整顺序）：
{
  "product_name": "产品名称",
  "overview": {"purpose":"1.1 目的：本文档明确用户对XX产品的详细需求，并为研发人员进行产品开发及测试/临床人员提供产品确认依据","target_customers":"1.2 产品描述-目标客户、目标功能及达到的医疗效果概述","composition":"1.2 产品描述-产品的组成部分及各组成部分的功能","differentiation":"1.2 产品描述-产品的特点、功能、性能的差异点","intended_use":"1.3 预期用途：产品预期达到的治疗用途/适应症"},
  "user_env": {"use_environment":"2.1 使用环境：使用场所与环境条件（温湿度、电源等）","environment_table":[{"item":"环境要素","requirement":"要求"}],"user_segments":[{"segment":"用户划分（如操作者/受益者）","background":"专业背景","frequency":"使用频率","purpose":"主要用途"}],"operation_note":"固定句式：应由专业临床医护人员，或在专业临床医护人员的指导下使用","target_market":[{"region":"地区","population":"适用人群","indication":"适应症"}]},
  "requirements": {"categories":{"functional":[{"id":"UN F 001","need":"当…时，[用户角色]希望…，以便…","source":"需求来源","priority":"Must have/Should have/Nice to have","note":"备注"}],"performance":[同上结构],"interaction":[同上结构],"packaging":[同上结构],"labeling":[同上结构],"accessories":[同上结构],"compatibility":[同上结构],"usability":[同上结构],"reliability":[同上结构]},"supplement":"补充内容：模板之外确需补充的内容（可为空字符串）"}
}`;

  const URS_RENDERERS = {
    overview(d) {
      const o = d || {};
      return secBadge('本模板为企业用户需求说明书标准模板（BDMB-YF-001）；需求描述为场景化用户语言，不包含技术实现细节。') +
        h3('1.1 目的') + para(objVal(o, 'purpose', '本文档明确用户对' + esc(o.product_name || 'XXX') + '产品的详细需求，并为研发人员进行产品开发及测试/临床人员提供产品确认依据。')) +
        h3('1.2 产品描述') + para(objVal(o, 'target_customers', '【待补充：目标客户、目标功能及达到的医疗效果概述】')) +
        para(objVal(o, 'composition', '【待补充：产品的组成部分，及各组成部分的功能】')) +
        para(objVal(o, 'differentiation', '【待补充：产品的特点、功能、性能的差异点】')) +
        h3('1.3 预期用途') + para(objVal(o, 'intended_use', '【待补充：产品预期达到的治疗用途】'));
    },
    user_env(d) {
      const o = d || {};
      const env = asList(o.environment_table).map(r => [objVal(r, 'item', ''), objVal(r, 'requirement', '')]);
      const seg = asList(o.user_segments).map(r => [objVal(r, 'segment', ''), objVal(r, 'background', ''), objVal(r, 'frequency', ''), objVal(r, 'purpose', '')]);
      const mk = asList(o.target_market).map(r => [objVal(r, 'region', ''), objVal(r, 'population', ''), objVal(r, 'indication', '')]);
      return secBadge('预期使用人群为专业临床医护人员或在专业临床医护人员指导下使用（模板固定要求）。') +
        h3('2.1 使用环境') + para(objVal(o, 'use_environment', '【待补充：使用场所与环境条件】')) +
        (env.length ? tbl(['环境要素', '要求'], env) : '') +
        h3('2.2 预期使用人群') + (seg.length ? tbl(['用户划分', '专业背景', '使用频率', '主要用途'], seg) : para('【待补充：用户划分、专业背景、使用频率、主要用途】')) +
        para('应由专业临床医护人员，或在专业临床医护人员的指导下使用。') +
        h3('2.3 目标市场') + (mk.length ? tbl(['地区', '适用人群', '适应症'], mk) : para('【待补充：目标销售地区、适用人群与适应症】'));
    },
    requirements(d) {
      const o = (d || {});
      const cats = (o.categories || {});
      const catMeta = [
        ['functional', '3.2 功能需求', 'F'], ['performance', '3.3 性能需求', 'P'],
        ['interaction', '3.4 交互需求', 'I'], ['packaging', '3.5 包装需求', 'G'],
        ['labeling', '3.6 标贴需求', 'L'], ['accessories', '3.7 附件需求', 'A'],
        ['compatibility', '3.8 兼容性需求', 'C'], ['usability', '3.9 可用性需求', 'U'],
        ['reliability', '3.10 可靠性需求', 'R']
      ];
      let html = h3('3.1 需求等级') + URS_LEVEL_DEF.map(x => '<p>' + esc(x) + '</p>').join('');
      const prioOK = (v) => ['Must have', 'Should have', 'Nice to have'].indexOf(String(v || '').trim()) >= 0;
      catMeta.forEach(([key, title]) => {
        const arr = asList(cats[key]);
        html += h3(title);
        if (!arr.length) { html += para('【待补充：本类用户需求；不适用时填「暂无」】'); return; }
        const rows = arr.map(r => [
          objVal(r, 'id', ''), objVal(r, 'need', ''), objVal(r, 'source', ''),
          objVal(r, 'priority', '') + (prioOK(r && r.priority) ? '' : '（⚠优先级须为 Must have/Should have/Nice to have）'),
          objVal(r, 'note', '')
        ]);
        html += tbl(['ID', '用户需求', '来源', '优先级', '备注'], rows);
      });
      const sup = String(o.supplement || '').trim();
      if (sup) html += h3('3.11 补充内容') + para(sup);
      return secBadge('需求表为企业固定格式（ID/用户需求/来源/优先级/备注）；需求描述须符合「当…时…希望…以便…」场景化句式；ID 编码规则见附录A。') + html;
    },
    appendix() { return ursAppendixHtml(); }
  };
  URS_RENDERERS.appendix.fixed = true;

  /* ---------- 产品需求PRD：章节定义 ---------- */
  const SRS_SECTIONS = [
    { key: 'intro', no: '1', title: '引言' },
    { key: 'product_overview', no: '2', title: '产品概述' },
    { key: 'func_reqs', no: '3', title: '产品功能需求' },
    { key: 'applicability', no: '4', title: '适用性需求' },
    { key: 'legal', no: '5', title: '法律法规' },
    { key: 'env', no: '6', title: '环境要求' },
    { key: 'appendix', no: '7', title: '附件' }
  ];

  const SRS_SCHEMA = `输出严格 JSON（不要输出任何其他文字、不要用 markdown代码块），固定结构如下（键名不可更改，模板章节不可增删、不可调整顺序）：
{
  "product_name": "产品名称",
  "intro": {"purpose":"1.1 文档目的","terms":[{"term":"术语","definition":"解释"}],"related_docs":[{"code":"文件编号","name":"文件名称"}]},
  "product_overview": {"description":"2.1 产品描述","name_model":"2.2 产品名称（名称与型号）","composition":"2.3 基本组成（主机、附件、软件等及各部分功能）","intended_use":"2.4 预期用途","config":[{"item":"配置项","qty":"数量","note":"说明"}],"registration":"2.6 注册需求"},
  "func_reqs": {"appearance":[{"id":"PN-001","desc":"具体可衡量的需求描述","priority":"高/中/低"}],"probe":[同上],"accessories":[同上],"application":[同上],"interaction":[同上],"ui":[{"dimension":"界面维度","focus":"关注点","requirement":"具体需求"}],"spec":[{"category":"声学/物理/电气/数据与通信规格","item":"规格项","requirement":"硬性约束"}],"interface":[{"name":"接口名称","definition":"接口定义"}],"supplement":"补充内容（可为空字符串）"},
  "applicability": {"reliability":[需求项结构同func_reqs],"usability":[{"dimension":"可用性维度","focus":"关注点","requirement":"具体需求"}],"accompanying_files":[需求项],"packaging":[需求项],"labeling":[需求项],"upgrade":[需求项],"encryption":[需求项],"compatibility":[需求项],"others":[需求项]},
  "legal": {"classification":[{"basis":"产品分类依据","type":"产品类型"}],"safety_classification":"安全分类（如 I 类 BF 型应用部分）","standards":[{"code":"适用法规/标准编号（含现行有效版本号）","name":"适用法规/标准名称","note":"备注"}]},
  "env": {"storage":"储存环境要求（温度/湿度/大气压范围）","operation":"工作环境要求","transport":"运输环境要求"},
  "appendix": {"abbreviations":[{"abbr":"模块名称缩写","full":"英文全称","module":"模块"}]}
}`;

  const SRS_RENDERERS = {
    intro(d) {
      const o = d || {};
      const terms = asList(o.terms).map(r => [objVal(r, 'term', ''), objVal(r, 'definition', '')]);
      const docs = asList(o.related_docs).map(r => [objVal(r, 'code', ''), objVal(r, 'name', '')]);
      return secBadge('本模板为企业产品需求规格说明书标准模板（BDMB-YF-002）；每条需求为可开发、可测试、可追溯的技术指令，须满足SMART原则。') +
        h3('1.1 文档目的') + para(objVal(o, 'purpose', '【待补充：本文档将用户需求转化为可开发、可测试、可追溯的产品需求，作为设计输入依据】')) +
        h3('1.2 术语解释') + (terms.length ? tbl(['术语', '解释'], terms) : para('【待补充：本文档使用的术语】')) +
        h3('1.3 关联文档') + (docs.length ? tbl(['文件编号', '文件名称'], docs) : para('【待补充：关联文档清单，至少包含对应的用户需求说明书】'));
    },
    product_overview(d) {
      const o = d || {};
      const cfg = asList(o.config).map(r => [objVal(r, 'item', ''), objVal(r, 'qty', ''), objVal(r, 'note', '')]);
      return h3('2.1 产品描述') + para(objVal(o, 'description', '【待补充】')) +
        h3('2.2 产品名称') + para(objVal(o, 'name_model', '【待补充：产品名称与型号】')) +
        h3('2.3 基本组成') + para(objVal(o, 'composition', '【待补充：主机、附件、软件等组成部分及各部分功能】')) +
        h3('2.4 预期用途') + para(objVal(o, 'intended_use', '【待补充】')) +
        h3('2.5 产品配置') + (cfg.length ? tbl(['配置项', '数量', '说明'], cfg) : para('【待补充：标准配置与选配配置】')) +
        h3('2.6 注册需求') + para(objVal(o, 'registration', '【待补充：注册路径、注册单元与预期注册地区】'));
    },
    func_reqs(d) {
      const o = d || {};
      const req = (arr) => asList(arr).map(r => [objVal(r, 'id', ''), objVal(r, 'desc', ''), objVal(r, 'priority', '')]);
      const ui = asList(o.ui).map(r => [objVal(r, 'dimension', ''), objVal(r, 'focus', ''), objVal(r, 'requirement', '')]);
      const spec = asList(o.spec).map(r => [objVal(r, 'category', ''), objVal(r, 'item', ''), objVal(r, 'requirement', '')]);
      const itf = asList(o.interface).map(r => [objVal(r, 'name', ''), objVal(r, 'definition', '')]);
      let html =
        h3('3.1 外观需求') + (req(o.appearance).length ? tbl(['需求标识', '需求描述', '优先级'], req(o.appearance)) : para('【待补充】')) +
        h3('3.2 探头需求') + (req(o.probe).length ? tbl(['需求标识', '需求描述', '优先级'], req(o.probe)) : para('【待补充；不适用时填「不适用」】')) +
        h3('3.3 附件需求') + (req(o.accessories).length ? tbl(['需求标识', '需求描述', '优先级'], req(o.accessories)) : para('【待补充；不适用时填「不适用」】')) +
        h3('3.4 应用功能') + (req(o.application).length ? tbl(['需求标识', '需求描述', '优先级'], req(o.application)) : para('【待补充：按功能子系统/模块说明核心应用功能】')) +
        h3('3.5 交互需求') + secBadge('UI 相关交互需求统一归入「界面需求」，此处仅描述触觉/视觉/听觉/逻辑反馈的设备交互。') + (req(o.interaction).length ? tbl(['需求标识', '需求描述', '优先级'], req(o.interaction)) : para('【待补充】')) +
        h3('3.6 界面需求') + (ui.length ? tbl(['界面维度', '关注点', '需求描述'], ui) : para('【待补充：界面信息架构、功能布局与交互逻辑】')) +
        h3('3.7 规格需求') + (spec.length ? tbl(['规格类别', '规格项', '硬性约束'], spec) : para('【待补充：声学/物理/电气/数据与通信规格】')) +
        h3('3.8 接口需求') + (itf.length ? tbl(['接口名称', '接口定义'], itf) : para('【待补充】'));
      const sup = String(o.supplement || '').trim();
      if (sup) html += h3('3.9 补充内容') + para(sup);
      return secBadge('需求表为企业固定格式（需求标识/需求描述/优先级）；需求标识采用 PN-XXX 编码；描述须含可衡量指标。') + html;
    },
    applicability(d) {
      const o = d || {};
      const req = (arr) => asList(arr).map(r => [objVal(r, 'id', ''), objVal(r, 'desc', ''), objVal(r, 'priority', '')]);
      const usa = asList(o.usability).map(r => [objVal(r, 'dimension', ''), objVal(r, 'focus', ''), objVal(r, 'requirement', '')]);
      const show = (label, arr, note) => h3(label) + (req(arr).length ? tbl(['需求标识', '需求描述', '优先级'], req(arr)) : para(note || '【待补充；不适用时填「不适用」】'));
      return secBadge('可靠性关注寿命耐久/环境适应/电气稳定/安全冗余；可用性依据 GB 9706.1 与 IEC 62366，核心是防错与安全。') +
        show('4.1 可靠性需求', o.reliability) +
        h3('4.2 可用性需求') + (usa.length ? tbl(['可用性维度', '关注点', '需求描述'], usa) : para('【待补充】')) +
        show('4.3 随附文件需求', o.accompanying_files) +
        show('4.4 包装需求', o.packaging) +
        show('4.5 标签需求', o.labeling) +
        show('4.6 升级需求', o.upgrade) +
        show('4.7 加密需求', o.encryption) +
        show('4.8 兼容性需求', o.compatibility) +
        show('4.9 其他需求', o.others);
    },
    legal(d) {
      const o = d || {};
      const cls = asList(o.classification).map(r => [objVal(r, 'basis', ''), objVal(r, 'type', '')]);
      const std = asList(o.standards).map(r => [objVal(r, 'code', ''), objVal(r, 'name', ''), objVal(r, 'note', '')]);
      return secBadge('引用标准须为发布之日现行有效版本；无法确认版本号时标注【待确认版本】，不得虚构标准编号。') +
        h3('5.1 产品分类') + (cls.length ? tbl(['产品分类依据', '产品类型'], cls) : para('【待补充】')) +
        h3('5.2 安全分类') + para(objVal(o, 'safety_classification', '【待补充：电气安全类型】')) +
        h3('5.3 适用法规和标准清单') + (std.length ? tbl(['适用法规/标准编号', '适用法规/标准名称', '备注'], std) : para('【待补充】'));
    },
    env(d) {
      const o = d || {};
      return secBadge('环境要求须给出量化范围（温度/湿度/大气压），无可靠依据时以【待确认】占位。') +
        h3('6.1 储存环境要求') + para(objVal(o, 'storage', '【待确认：温度/湿度/大气压范围】')) +
        h3('6.2 工作环境要求') + para(objVal(o, 'operation', '【待确认：温度/湿度/大气压范围】')) +
        h3('6.3 运输环境要求') + para(objVal(o, 'transport', '【待确认：运输条件要求】'));
    },
    appendix(d) {
      const o = d || {};
      const abbr = asList(o.abbreviations).map(r => [objVal(r, 'abbr', ''), objVal(r, 'full', ''), objVal(r, 'module', '')]);
      return h3('7.1 模块名称缩写') + (abbr.length ? tbl(['模块名称缩写', '英文全称', '模块'], abbr) : para('【待补充；无缩写表时填「暂无」】'));
    }
  };

  /* ---------- 模板注册表（与 templates/*.json 对应） ---------- */
  const ENTERPRISE_TEMPLATES = {
    urs: {
      id: 'UserRequirementPRDTemplate', name: '用户需求PRD（企业标准模板）', version: 'V1.0',
      doc_number: 'BDMB-YF-001', suffix: ' 用户需求说明书', rules: URS_RULES,
      sections: URS_SECTIONS, schema: URS_SCHEMA, renderers: URS_RENDERERS,
      structureText: [
        '1 概述（1.1 目的 / 1.2 产品描述：目标客户与医疗效果、组成部分及功能、特点与差异点 / 1.3 预期用途）',
        '2 用户环境（2.1 使用环境 / 2.2 预期使用人群：用户划分/专业背景/使用频率/主要用途 / 2.3 目标市场：地区/适用人群/适应症）',
        '3 用户需求内容（3.1 需求等级：固定定义 / 3.2 功能需求 / 3.3 性能需求 / 3.4 交互需求 / 3.5 包装需求 / 3.6 标贴需求 / 3.7 附件需求 / 3.8 兼容性需求 / 3.9 可用性需求 / 3.10 可靠性需求，各小节为固定5列需求表：ID/用户需求/来源/优先级/备注）',
        '附录A（固定章节：用户需求ID编码规则，禁止改写）'
      ].join('\n'),
      titleHint: (name) => name + '用户需求说明书'
    },
    srs: {
      id: 'ProductRequirementPRDTemplate', name: '产品需求PRD（企业标准模板）', version: 'V1.0',
      doc_number: 'BDMB-YF-002', suffix: ' 产品需求规格说明书', rules: SRS_RULES,
      sections: SRS_SECTIONS, schema: SRS_SCHEMA, renderers: SRS_RENDERERS,
      structureText: [
        '1 引言（1.1 文档目的 / 1.2 术语解释：术语/解释表 / 1.3 关联文档：文件编号/文件名称表）',
        '2 产品概述（2.1 产品描述 / 2.2 产品名称 / 2.3 基本组成 / 2.4 预期用途 / 2.5 产品配置 / 2.6 注册需求）',
        '3 产品功能需求（3.1 外观需求 / 3.2 探头需求 / 3.3 附件需求 / 3.4 应用功能 / 3.5 交互需求 / 3.6 界面需求 / 3.7 规格需求 / 3.8 接口需求，需求小节为固定3列表：需求标识/需求描述/优先级）',
        '4 适用性需求（4.1 可靠性 / 4.2 可用性 / 4.3 随附文件 / 4.4 包装 / 4.5 标签 / 4.6 升级 / 4.7 加密 / 4.8 兼容性 / 4.9 其他需求）',
        '5 法律法规（5.1 产品分类 / 5.2 安全分类 / 5.3 适用法规和标准清单：编号/名称/备注表）',
        '6 环境要求（6.1 储存环境要求 / 6.2 工作环境要求 / 6.3 运输环境要求，须量化）',
        '7 附件（模块名称缩写表）'
      ].join('\n'),
      titleHint: (name) => name + '产品需求规格说明书'
    }
  };

  /* ---------- 模板符合度检查 ---------- */
  /* 依据 templates/*.json 的 quality_checks，对生成结果做本地静态检查。
     返回 {percent, items:[{name, status:'ok'|'warn'|'fail', detail}]} */
  function checkTemplateCompliance(prd, template) {
    const tpl = template === 'urs' ? ENTERPRISE_TEMPLATES.urs
      : template === 'srs' ? ENTERPRISE_TEMPLATES.srs
      : template === 'charter' ? { sections: (typeof CHARTER_SECTIONS !== 'undefined' ? CHARTER_SECTIONS : []), name: '立项报告（企业标准模板）' }
      : null;
    if (!tpl || !prd || !prd.sections) return null;
    const items = [];
    const secs = tpl.sections;
    let okCount = 0;
    secs.forEach(s => {
      const body = prd.sections[s.key];
      if (!body || !String(body).replace(/<[^>]+>/g, '').trim()) {
        items.push({ name: s.no + ' ' + s.title, status: 'fail', detail: '章节缺失或无内容' });
        return;
      }
      const text = String(body);
      const placeholder = /【待补充|待确认】|【待确认/.test(text);
      if (placeholder) { items.push({ name: s.no + ' ' + s.title, status: 'warn', detail: '章节已生成但存在待补充/待确认占位' }); }
      else { items.push({ name: s.no + ' ' + s.title, status: 'ok', detail: s.fixed ? '固定章节，内容与模板一致' : '章节完整' }); okCount++; }
    });
    /* ID 编码与优先级规则（urs/srs 适用） */
    if (template === 'urs') {
      const all = Object.values(prd.sections).join('');
      const ids = all.match(/UN\s+[A-Z]\s+\d{3}/g) || [];
      const uniq = new Set(ids);
      items.push({
        name: 'UN 编码规范', status: ids.length ? (uniq.size === ids.length ? 'ok' : 'warn') : 'fail',
        detail: ids.length ? ('共 ' + ids.length + ' 条需求ID' + (uniq.size !== ids.length ? '，存在重复编号' : '')) : '未检出 UN X XXX 格式需求ID'
      });
      if (ids.length && uniq.size === ids.length) okCount++;
      items.push({
        name: '优先级枚举', status: /Must have|Should have|Nice to have/.test(all) ? 'ok' : 'warn',
        detail: /Must have|Should have|Nice to have/.test(all) ? '使用 Must have / Should have / Nice to have 三级' : '未检出三级优先级表述'
      });
      if (/Must have|Should have|Nice to have/.test(all)) okCount++;
      items.push({
        name: '技术术语检查', status: /API接口|数据库|算法逻辑/.test(all) ? 'fail' : 'ok',
        detail: /API接口|数据库|算法逻辑/.test(all) ? '检出技术术语，用户需求说明书应为业务化语言' : '无 API/数据库/算法 等技术术语'
      });
      if (!/API接口|数据库|算法逻辑/.test(all)) okCount++;
      items.push({
        name: '需求等级固定文本', status: all.indexOf('Must have:设备基本属性和功能') >= 0 ? 'ok' : 'warn',
        detail: all.indexOf('Must have:设备基本属性和功能') >= 0 ? '3.1 需求等级为模板固定文本' : '3.1 需求等级未逐字保留模板定义'
      });
      if (all.indexOf('Must have:设备基本属性和功能') >= 0) okCount++;
    }
    if (template === 'srs') {
      const all = Object.values(prd.sections).join('');
      const ids = all.match(/PN-\d{3}/g) || [];
      const uniq = new Set(ids);
      items.push({
        name: 'PN 编码规范', status: ids.length ? (uniq.size === ids.length ? 'ok' : 'warn') : 'warn',
        detail: ids.length ? ('共 ' + ids.length + ' 条需求ID（PN-XXX）' + (uniq.size !== ids.length ? '，存在重复编号' : '')) : '未检出 PN-XXX 格式需求标识'
      });
      if (ids.length && uniq.size === ids.length) okCount++;
      items.push({
        name: 'SMART 可衡量性', status: /\d+(\.\d+)?\s*(s|秒|mm|cm|W|V|Hz|GHz|%|次|小时|分钟)/.test(all) ? 'ok' : 'warn',
        detail: /\d+(\.\d+)?\s*(s|秒|mm|cm|W|V|Hz|GHz|%|次|小时|分钟)/.test(all) ? '检出量化指标' : '未检出量化指标，需求可能存在模糊表述'
      });
      if (/\d+(\.\d+)?\s*(s|秒|mm|cm|W|V|Hz|GHz|%|次|小时|分钟)/.test(all)) okCount++;
    }
    if (template === 'charter') {
      const all = Object.values(prd.sections).join('');
      items.push({
        name: '开发类型结论句', status: /本项目属于.{1,8}类开发/.test(all) ? 'ok' : 'warn',
        detail: /本项目属于.{1,8}类开发/.test(all) ? '包含「本项目属于XXXX类开发。」结论句' : '未检出开发类型结论句'
      });
      if (/本项目属于.{1,8}类开发/.test(all)) okCount++;
    }
    const totalChecks = items.length;
    const percent = totalChecks ? Math.round((okCount / totalChecks) * 100) : 0;
    return { percent, items, template_name: tpl.name || template };
  }

  /* 挂载到全局 */
  window.ENTERPRISE_TEMPLATES = ENTERPRISE_TEMPLATES;
  window.URS_RULES = URS_RULES;
  window.SRS_RULES = SRS_RULES;
  window.checkTemplateCompliance = checkTemplateCompliance;
})();
