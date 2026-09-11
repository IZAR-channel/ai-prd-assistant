# AI PRD 助手

面向产品经理的 **AI PRD 生成助手**：上传需求材料 → AI 自动分析 → 生成结构化 PRD / 立项报告 → 在线编辑 → 导出 Word / PDF / Markdown。

内置企业级医疗器械文档模板体系，可直接产出符合《BDMB-YF》文件规范的正式文档。

---

## 功能

| 模块 | 说明 |
|---|---|
| AI 自动分析 | 输入产品名称、需求描述或上传文档，自动提炼要点并生成章节内容 |
| 结构化 PRD 生成 | 按模板章节树逐节生成，保持标题层级与多级编号 |
| 知识库解析 | 上传 `.doc` / `.docx` / `.pdf`，服务端提取纯文本供 AI 引用 |
| 在线编辑 | 生成结果逐节可编辑，支持重新生成单节 |
| 多格式导出 | Word（高保真，继承模板样式）、PDF（html2pdf.js）、Markdown |
| 多模型接入 | 支持 OpenAI-Compatible / DeepSeek / 自定义端点，配置存于浏览器 localStorage |

## 内置模板

| 模板 ID | 文件 | 用途 |
|---|---|---|
| `urs` | BDMB-YF-001_V1.0_XX用户需求说明书 | 用户需求说明书 |
| `srs` | BDMB-YF-002_V1.0_产品需求规格说明书 | 产品需求规格说明书 |
| `charter` | BDMB-YF-162_V1.0_立项报告模板（新） | 医疗器械立项报告（8 章节） |

模板以两种形态存在：

- `templates-embedded.js` —— 模板 docx 的 **base64 内嵌**（运行时优先使用，规避本机 DLP 透明加密导致磁盘 docx 变密文的问题）
- `templates/src/*.docx` —— 原始模板文件（兜底）

## 快速开始

### 环境要求

- Node.js ≥ 18（需原生 `fetch`）
- Python 3（**仅 Word 导出需要**，依赖 `python-docx`）

### 启动

**Windows 一键启动：**

```
双击 启动应用.bat
```

`启动应用.bat` 会自动检测并安装 Node 依赖，然后启动服务并打开浏览器。

**手动启动：**

```bash
npm install
node server.js
```

访问 <http://localhost:8787>

端口可通过环境变量覆盖：`PORT=9000 node server.js`

> 说明：`.docx` 解析为**零依赖**（内置 ZIP + zlib 实现）；`.doc` / `.pdf` 解析依赖可选包 `word-extractor` / `pdf-parse`（懒加载，缺失时仅对应格式不可用）。

## 目录结构

```
├── server.js                 本地服务：静态托管 + 代理 + 文档提取 + Word 导出
├── index.html                单页 UI 入口
├── app.js                    前端主逻辑：配置、AI 调用、生成、编辑、导出
├── kb.js                     知识库上传与文档解析模块
├── templates-enterprise.js   企业模板定义（章节结构、样式映射）
├── templates-embedded.js     模板 docx 的 base64 内嵌数据
├── templates/src/*.docx      原始模板（兜底）
├── tools/export_docx.py      Word 高保真导出器（唯一被服务端调用的 Python 脚本）
├── package.json              依赖声明
├── 启动应用.bat              Windows 一键启动脚本
└── .workbuddy/memory/        开发工作日志
```

## 服务端接口

| 接口 | 方法 | 说明 |
|---|---|---|
| `/` | GET | 静态页面托管 |
| `/api/proxy` | POST | 转发大模型 API 请求，**解决浏览器跨域（CORS）限制**；上游超时 900s |
| `/api/extract` | POST | 提取 `.doc` / `.docx` / `.pdf` 文本，`?ext=` 提示扩展名 |
| `/api/export-docx` | POST | 调用 `tools/export_docx.py` 产出高保真 docx，返回 base64 与版式检查结果 |

### `/api/export-docx` 请求体

```json
{
  "template_type": "charter",
  "product_name": "示例产品",
  "sections": [
    { "key": "1", "no": "1", "title": "项目概述", "html": "<p>...</p>" }
  ]
}
```

响应：`{ ok, filename, docx_base64, checks[], structure }`

## 模型配置

页面内「设置」可配置：

| 项 | 默认值 |
|---|---|
| API Base | `https://api.hcnsec.cn/v1` |
| 协议 | `openai-compatible` |
| 模型 | `glm-5.3-flash` / `DeepSeek-V4-Pro` |

配置存于浏览器 `localStorage`，键含 `cfgVersion`。**升级默认值时只需递增 `DEFAULT_CONFIG.cfgVersion`**，所有浏览器会自动丢弃旧配置并回归新默认。

静态资源引用携带版本查询串（如 `app.js?v=20260910j`）用于强制刷新缓存。

## 已知约束

- 浏览器无法直连多数模型服务商（CORS 限制），**必须经 `/api/proxy` 中转**。
- Word 导出依赖本机 Python 3 + `python-docx`；服务端按候选路径探测 Python 解释器，失败时回退到 `python`。
- 模板 `.docx` 含企业文件编号与密级标识，**本仓库为私有仓库，请勿外传**。
