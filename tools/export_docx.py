# -*- coding: utf-8 -*-
"""企业级 PRD 高保真 Word 导出器。
流程：复制原模板 docx -> 保留封面/页眉页脚/样式/编号 -> 删除正文示例 ->
按锁定章节结构写入生成内容（标题继承模板样式与多级编号）-> 版式检查。
输入：stdin JSON {template_type, product_name, product_model, sections:[{key,no,title,fixed,html}], title_suffix}
输出：stdout JSON {ok, filename, docx_base64, checks, structure}
"""
import sys, os, json, base64, re, io, zipfile

PROJ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# 模板目录：优先取服务端注入的运行时目录（templates-embedded.js 解码产物，
# 规避本机 DLP 透明加密把磁盘 docx 变密文的问题）；否则退回项目内 templates/src。
TPL_DIR = os.environ.get("PRD_TPL_DIR") or os.path.join(PROJ, "templates", "src")
OUT_DIR = os.path.join(PROJ, "output")
os.makedirs(OUT_DIR, exist_ok=True)

TPL_FILES = {
    "urs": "BDMB-YF-001_V1.0_XX用户需求说明书.docx",
    "srs": "BDMB-YF-002_V1.0_产品需求规格说明书.docx",
    "charter": "BDMB-YF-162_V1.0_立项报告模板（新）.docx",
}
HEADER_TEXT = {"urs": "文件编号：BDMB-YF-001", "srs": "文件编号：BDMB-YF-002", "charter": "文件编号：BDMB-YF-162"}
TITLE_KEYWORD = {"urs": "用户需求说明书", "srs": "产品需求规格说明书", "charter": "立项报告"}
HEADER_FILL = {"urs": "BEBEBE", "srs": "A6A6A6", "charter": "A4A4A4"}
BODY_FMT = {
    "urs": {"indent_pt": None, "line_spacing": None},
    "srs": {"indent_pt": 21.0, "line_spacing": 1.5},
    "charter": {"indent_pt": None, "line_spacing": None},
}

from docx import Document
from docx.shared import Pt, Twips
from docx.oxml.ns import qn
from docx.oxml import OxmlElement
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

from html.parser import HTMLParser

# UTF-8/XML 非法字符清洗：孤立代理区码位（U+D800-DFFF，lxml 编码 UTF-8 时抛
# "surrogates not allowed"）与 XML 1.0 不允许的控制符。来源：KB 文本提取/剪贴板残渣。
_INVALID_CHARS_RE = re.compile(r'[\ud800-\udfff\x00-\x08\x0b\x0c\x0e-\x1f]')


def clean_text(s):
    """剔除孤立代理字符与非法控制符，保证 lxml 可完成 UTF-8 序列化。"""
    if not isinstance(s, str):
        return s
    return _INVALID_CHARS_RE.sub('', s)


class Block:
    def __init__(self, kind):
        self.kind = kind      # p | h3 | table | ul | ol | note
        self.text = ""
        self.runs = []        # [(text, bold)]
        self.rows = []        # table rows: [[(text,bold),...],...]
        self.items = []


class HTMLBlocks(HTMLParser):
    """极简 HTML -> 块解析（覆盖渲染器输出：p/h3/table/ul/ol/div.badge-note/b/strong/br）"""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.blocks = []
        self.cur = None
        self.bold = 0
        self.cell = None  # (row_idx, col_idx) 累积
        self.list_stack = []

    def _flush(self):
        if self.cur is not None:
            self.blocks.append(self.cur)
            self.cur = None

    def _txt(self, t):
        if not t:
            return
        if self.cell is not None:
            tbl, r, c = self.cell
            tbl.rows[r][c][0].append((t, self.bold > 0))
        elif self.cur is not None:
            if self.cur.kind in ("table",):
                pass
            elif self.cur.kind in ("ul", "ol"):
                # items 每项为 [(text, bold), ...]；文本先于 <li> 出现时补建首项
                if not self.cur.items:
                    self.cur.items.append([])
                self.cur.items[-1].append((t, self.bold > 0))
            else:
                self.cur.runs.append((t, self.bold > 0))

    def handle_starttag(self, tag, attrs):
        if tag in ("b", "strong"):
            self.bold += 1
        elif tag == "table":
            self._flush()
            self.cur = Block("table")
        elif tag == "tr":
            if self.cur is not None and self.cur.kind == "table":
                self.cur.rows.append([])
        elif tag in ("td", "th"):
            if self.cur is not None and self.cur.kind == "table" and self.cur.rows:
                self.cur.rows[-1].append([[], tag == "th"])
                self.cell = (self.cur, len(self.cur.rows) - 1, len(self.cur.rows[-1]) - 1)
        elif tag in ("ul", "ol"):
            self._flush()
            self.cur = Block(tag)
        elif tag == "li":
            if self.cur is not None and self.cur.kind in ("ul", "ol"):
                self.cur.items.append([])
        elif tag in ("p", "h3", "h4"):
            self._flush()
            self.cur = Block("h3" if tag in ("h3", "h4") else "p")
        elif tag == "br":
            self._txt(" ")
        elif tag in ("div", "section"):
            pass

    def handle_endtag(self, tag):
        if tag in ("b", "strong"):
            self.bold = max(0, self.bold - 1)
        elif tag in ("td", "th"):
            self.cell = None
        elif tag == "table":
            self._flush()
        elif tag in ("ul", "ol"):
            self._flush()
        elif tag in ("p", "h3", "h4"):
            self._flush()

    def handle_data(self, data):
        self._txt(data)

    def close(self):
        super().close()
        self._flush()


def runs_to_text(runs):
    return "".join(t for t, _ in runs).strip()


def set_cell_shading(cell, fill):
    tcPr = cell._tc.get_or_add_tcPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:color"), "auto")
    shd.set(qn("w:fill"), fill)
    tcPr.append(shd)


def set_table_borders(table):
    tbl = table._tbl
    tblPr = tbl.tblPr
    borders = OxmlElement("w:tblBorders")
    for edge in ("top", "left", "bottom", "right", "insideH", "insideV"):
        el = OxmlElement("w:" + edge)
        el.set(qn("w:val"), "single")
        el.set(qn("w:sz"), "4")
        el.set(qn("w:color"), "000000")
        borders.append(el)
    tblPr.append(borders)
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True


def para_set_numPr(p, numId, ilvl):
    pPr = p._p.get_or_add_pPr()
    numPr = OxmlElement("w:numPr")
    e1 = OxmlElement("w:ilvl"); e1.set(qn("w:val"), str(ilvl))
    e2 = OxmlElement("w:numId"); e2.set(qn("w:val"), str(numId))
    numPr.append(e1); numPr.append(e2)
    pPr.append(numPr)


def add_runs(p, runs):
    for text, bold in runs:
        r = p.add_run(clean_text(text))
        r.bold = bool(bold)
    if not runs:
        p.add_run("")


def _norm_style(s):
    return re.sub(r"\s+", "", (s or "")).lower()


def is_heading_style(p, level):
    """标题样式判定（版本无关）：python-docx 不同版本对内置样式名
    「heading 1 / Heading 1」的映射行为不一致，这里同时匹配样式名与 styleId。"""
    st = p.style
    if st is None:
        return False
    want = "heading%d" % level
    if _norm_style(getattr(st, "name", "")) == want:
        return True
    if str(getattr(st, "style_id", "")) == "Heading%d" % level:
        return True
    return False


def find_heading_numpr(doc, level):
    """取模板中第一个指定层级标题样式的段落 numPr（继承模板多级编号）"""
    for p in doc.paragraphs:
        if is_heading_style(p, level):
            pPr = p._p.find(qn("w:pPr"))
            if pPr is not None:
                numPr = pPr.find(qn("w:numPr"))
                if numPr is not None:
                    ilvl = numPr.find(qn("w:ilvl"))
                    numId = numPr.find(qn("w:numId"))
                    return (int(numId.get(qn("w:val"))) if numId is not None else None,
                            int(ilvl.get(qn("w:val"))) if ilvl is not None else 0)
            return None
    return None


def first_heading_index(doc):
    """body 子元素序号：第一个 Heading 1 段落"""
    from docx.text.paragraph import Paragraph
    body = doc.element.body
    for i, child in enumerate(body):
        if child.tag == qn("w:p"):
            p = Paragraph(child, doc)
            if is_heading_style(p, 1):
                return i
    return None


def fill_cover(doc, tt, payload):
    """封面字段填充：标题 XX -> 产品名；产品名称：/产品型号： 追加值"""
    name = clean_text((payload.get("product_name") or "").strip())
    model = clean_text((payload.get("product_model") or "").strip())
    kw = TITLE_KEYWORD[tt]
    # 标题段落
    for p in doc.paragraphs:
        t = clean_text(p.text.strip())
        if ("XX" in t and kw in t):
            new = t.replace("XX", name or "XX", 1)
            for r in list(p.runs)[1:]:
                r._element.getparent().remove(r._element)
            if p.runs:
                p.runs[0].text = new
            else:
                p.add_run(new)
            break
    # 封面表格字段
    for tb in doc.tables:
        for row in tb.rows:
            seen = set()
            for cell in row.cells:
                if id(cell._tc) in seen:
                    continue
                seen.add(id(cell._tc))
                txt = cell.text.strip()
                if txt in ("产品名称：", "产品型号：") and name:
                    target = clean_text(name if txt.startswith("产品名称") else (model or name))
                    for p in cell.paragraphs:
                        r = p.add_run(target)
                        break


def precheck_template(tt):
    """模板文件预检：缺失或非有效 docx(zip) 时返回结构化错误（含诊断信息），杜绝静默降级。"""
    tpl_path = os.path.join(TPL_DIR, TPL_FILES[tt])
    problems = []
    if not os.path.isfile(tpl_path):
        problems.append("文件不存在")
    else:
        try:
            with open(tpl_path, "rb") as f:
                head = f.read(4)
            if head != b"PK\x03\x04":
                problems.append("文件头非 zip/docx（head=%s，可能是 DLP 透明加密密文 %%TSD 或损坏文件）"
                                % head.hex())
        except OSError as e:
            problems.append("读取失败：%s" % e)
    if problems:
        listing = []
        try:
            listing = sorted(os.listdir(TPL_DIR))[:20]
        except OSError:
            pass
        return {
            "ok": False,
            "error": "模板文件不可用：%s" % "；".join(problems),
            "detail": {
                "template_type": tt,
                "tpl_path": tpl_path,
                "tpl_dir": TPL_DIR,
                "tpl_dir_listing": listing,
                "env_prd_tpl_dir": os.environ.get("PRD_TPL_DIR", ""),
            },
        }
    return None


def build_document(tt, payload):
    tpl_path = os.path.join(TPL_DIR, TPL_FILES[tt])
    doc = Document(tpl_path)
    h1_num = find_heading_numpr(doc, 1)
    h2_num = find_heading_numpr(doc, 2)
    fill_cover(doc, tt, payload)

    idx = first_heading_index(doc)
    removed = 0
    if idx is not None:
        body = doc.element.body
        children = list(body)[idx:]
        sectPr = body.find(qn("w:sectPr"))
        for child in children:
            if child is sectPr:
                continue
            if child.tag == qn("w:sectPr"):
                continue
            body.remove(child)
            removed += 1

    body_fmt = BODY_FMT[tt]
    parser = HTMLBlocks()

    def has_style(name):
        try:
            doc.styles[name]
            return True
        except KeyError:
            pass
        # 不同 python-docx 版本对内置样式名的映射不一致，再按 styleId 兜底
        sid = name.replace(" ", "")
        for s in doc.styles:
            if str(getattr(s, "style_id", "")) == sid:
                return True
        return False

    def heading_style_has_numpr(level):
        """标题样式是否自带多级编号（styles.xml 中 numPr）。
        charter/srs 的编号定义在样式上且 0/1 级同一 numId，Word 会按规范自动重置二级编号；
        此时若再给段落写样例段落继承来的段落级 numPr（可能与样式不同 numId），
        会把两级标题挂到不同列表，导致二级编号不随一级重置、全局累加（如 1.6、1.7...）。"""
        sid = "Heading%d" % level
        for s in doc.styles:
            if str(getattr(s, "style_id", "")) == sid or _norm_style(getattr(s, "name", "")) == "heading%d" % level:
                try:
                    pPr = s.element.find(qn("w:pPr"))
                    return pPr is not None and pPr.find(qn("w:numPr")) is not None
                except Exception:
                    return False
        return False

    def add_heading(text, level):
        """按层级套用模板标题样式：H1/H2 直接对应；H3+ 仅在模板定义了该样式时使用
        （如 001 用户需求模板无 Heading 3，则回退 Heading 2），确保字号/颜色继承自模板而非写死。
        编号策略：样式自带编号时不写段落级 numPr（样式接管，层级联动重置正确）；
        样式无编号（如 urs 编号在样例段落上）时才继承样例段落的 numPr。"""
        text = clean_text(text)
        if level >= 3 and has_style("Heading %d" % level):
            style = "Heading %d" % level
            used = level
        else:
            style = "Heading 1" if level == 1 else "Heading 2"
            used = 1 if style == "Heading 1" else 2
        p = doc.add_paragraph(style=style)
        if not heading_style_has_numpr(used):
            num = h1_num if used == 1 else h2_num
            if num and num[0]:
                para_set_numPr(p, num[0], (num[1] or 0) if used == 1 else (num[1] if num[1] else 1))
        p.add_run(text)
        return p

    def add_para(runs, indent=True, bullet=None):
        p = doc.add_paragraph(style="Normal")
        if bullet:
            p.paragraph_format.first_line_indent = Pt(0)
            p.paragraph_format.left_indent = Pt(18)
            p.add_run(clean_text(bullet) + " ")
            add_runs(p, runs)
        else:
            if indent and body_fmt.get("indent_pt"):
                p.paragraph_format.first_line_indent = Pt(body_fmt["indent_pt"])
            if body_fmt.get("line_spacing"):
                p.paragraph_format.line_spacing = body_fmt["line_spacing"]
            add_runs(p, runs)
        return p

    def add_table(block):
        rows = block.rows
        if not rows:
            return
        ncols = max(len(r) for r in rows)
        tb = doc.add_table(rows=len(rows), cols=ncols)
        set_table_borders(tb)
        fill = HEADER_FILL[tt]
        for ri, row in enumerate(rows):
            for ci in range(ncols):
                cell = tb.cell(ri, ci)
                if ci < len(row):
                    runs, is_header = row[ci]
                    cell.paragraphs[0].text = ""
                    p = cell.paragraphs[0]
                    if is_header:
                        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                        set_cell_shading(cell, fill)
                    for t, b in runs:
                        r = p.add_run(clean_text(t))
                        r.bold = bool(b or is_header)
        # 表后空行
        sp = doc.add_paragraph(style="Normal")
        sp.paragraph_format.first_line_indent = Pt(0)
        return tb

    for sec in payload.get("sections", []):
        level = 2 if sec.get("no", "").count(".") == 0 and sec.get("no", "") not in ("附录A",) else 2
        # 一级章节
        add_heading(sec.get("title", ""), 1)
        html = clean_text(sec.get("html") or "")
        if not html.strip():
            add_para([("【待补充：本章节内容】", False)])
            continue
        parser2 = HTMLBlocks()
        parser2.feed(html)
        parser2.close()
        ol_i = 0
        for blk in parser2.blocks:
            if blk.kind == "h3":
                t = runs_to_text(blk.runs)
                m = re.match(r"^(\d+(?:\.\d+)*)\s+(.*)$", t)
                if m:
                    dots = m.group(1).count(".")
                    text = m.group(2)
                    # 1.1 -> Heading 2，1.1.1 -> Heading 3（章节标题本身为 Heading 1）
                    add_heading(text, min(1 + dots, 4))
                else:
                    add_para(blk.runs, indent=False)
            elif blk.kind == "p":
                txt = runs_to_text(blk.runs)
                if txt:
                    add_para(blk.runs)
            elif blk.kind == "table":
                add_table(blk)
            elif blk.kind == "ul":
                for item in blk.items:
                    add_para(item, indent=False, bullet="• ")
            elif blk.kind == "ol":
                for i, item in enumerate(blk.items, 1):
                    add_para(item, indent=False, bullet=str(i) + ". ")
    return doc, removed, h1_num, h2_num


def verify(doc_path, tt, payload):
    """Word 版式检查：页面/页边距/页眉页脚/标题样式/表头底纹"""
    checks = []
    doc = Document(doc_path)
    src = Document(os.path.join(TPL_DIR, TPL_FILES[tt]))
    s1, s2 = doc.sections[0], src.sections[0]
    def tw(x): return x.twips if x else None
    ok_page = (tw(s1.page_width) == tw(s2.page_width) and tw(s1.page_height) == tw(s2.page_height))
    checks.append({"item": "页面尺寸（A4）", "status": "ok" if ok_page else "fail",
                   "detail": "%dx%d twips" % (tw(s1.page_width) or 0, tw(s1.page_height) or 0)})
    ok_mar = all(tw(getattr(s1, m)) == tw(getattr(s2, m)) for m in ("top_margin", "bottom_margin", "left_margin", "right_margin"))
    checks.append({"item": "页边距继承", "status": "ok" if ok_mar else "fail",
                   "detail": "top=%s bottom=%s left=%s right=%s" % (tw(s1.top_margin), tw(s1.bottom_margin), tw(s1.left_margin), tw(s1.right_margin))})
    htexts = [p.text.strip() for p in s1.header.paragraphs if p.text.strip()]
    want = HEADER_TEXT[tt]
    ok_head = any(want in t for t in htexts)
    checks.append({"item": "页眉（文件编号）", "status": "ok" if ok_head else "warn", "detail": " / ".join(htexts) or "（空）"})
    ftexts = " ".join(p.text.strip() for p in s1.footer.paragraphs)
    has_page = ("PAGE" in s1.footer._element.xml) if s1.footer._element is not None else False
    checks.append({"item": "页脚/页码", "status": "ok" if (has_page or ftexts) else "warn", "detail": ftexts or ("含页码域" if has_page else "空")})
    h1 = [p for p in doc.paragraphs if is_heading_style(p, 1)]
    h2 = [p for p in doc.paragraphs if is_heading_style(p, 2)]
    exp_secs = len(payload.get("sections", []))
    ok_struct = len(h1) >= exp_secs and len(h2) > 0
    checks.append({"item": "标题样式与层级", "status": "ok" if ok_struct else "fail",
                   "detail": "Heading1×%d（期望≥%d），Heading2×%d" % (len(h1), exp_secs, len(h2))})
    fills = []
    for tb in doc.tables:
        try:
            shd = tb.rows[0].cells[0]._tc.find(qn("w:tcPr")).find(qn("w:shd"))
            if shd is not None:
                fills.append(shd.get(qn("w:fill")))
        except Exception:
            pass
    ok_fill = any(f == HEADER_FILL[tt] for f in fills)
    checks.append({"item": "表头底纹（企业格式）", "status": "ok" if ok_fill else "warn",
                   "detail": "检出底纹: %s（期望 %s）" % (",".join(set(fills)) or "无", HEADER_FILL[tt])})
    fonts = set()
    for p in doc.paragraphs:
        if p.style and p.style.name == "Normal" and p.runs:
            for r in p.runs[:2]:
                rpr = r._element.find(qn("w:rPr"))
                if rpr is not None:
                    rf = rpr.find(qn("w:rFonts"))
                    if rf is not None and rf.get(qn("w:eastAsia")):
                        fonts.add(rf.get(qn("w:eastAsia")))
            if len(fonts) >= 1:
                break
    checks.append({"item": "正文字体", "status": "ok", "detail": ("eastAsia=" + ",".join(fonts)) if fonts else "继承模板 Normal 样式"})
    return checks


def update_toc_fields(doc_path):
    """尝试用本机 Word COM 更新目录页码（失败则跳过，不影响导出）"""
    try:
        import win32com.client
        word = win32com.client.Dispatch("Word.Application")
        word.Visible = False
        try:
            d = word.Documents.Open(os.path.abspath(doc_path))
            for i in range(1, d.TablesOfContents.Count + 1):
                d.TablesOfContents(i).Update()
            d.Fields.Update()
            d.Save()
            d.Close(False)
            return True
        finally:
            word.Quit()
    except Exception:
        return False


def main():
    # 显式按字节读取 stdin 并强制 UTF-8 解码：子进程继承的控制台代码页可能是 GBK，
    # 按默认编码读会把中文变 mojibake；errors=replace 保证坏字节不致崩溃（残留问题由 clean_text 兜底）。
    raw_input = sys.stdin.buffer.read().decode('utf-8', errors='replace')
    payload = json.loads(raw_input)
    tt = payload.get("template_type")
    if tt not in TPL_FILES:
        print(json.dumps({"ok": False, "error": "unknown template_type: %s" % tt}, ensure_ascii=False))
        return
    pre = precheck_template(tt)
    if pre is not None:
        sys.stdout.write(json.dumps(pre, ensure_ascii=False))
        return
    doc, removed, h1_num, h2_num = build_document(tt, payload)
    name = clean_text((payload.get("product_name") or "未命名产品").strip())
    fname = re.sub(r'[\\/:*?"<>|]', '_', name) + "_" + {"urs": "用户需求说明书", "srs": "产品需求规格说明书", "charter": "立项报告"}[tt] + ".docx"
    out_path = os.path.join(OUT_DIR, fname)
    doc.save(out_path)
    toc_updated = update_toc_fields(out_path)
    checks = verify(out_path, tt, payload)
    n_fail = sum(1 for c in checks if c["status"] == "fail")
    with open(out_path, "rb") as f:
        b64 = base64.b64encode(f.read()).decode("ascii")
    result = {
        "ok": n_fail == 0,
        "filename": fname,
        "path": out_path,
        "docx_base64": b64,
        "toc_updated": toc_updated,
        "removed_template_blocks": removed,
        "numbering": {"h1": h1_num, "h2": h2_num},
        "checks": checks,
        "compliance": round(100 * (1 - n_fail / len(checks))) if checks else 0,
    }
    # ensure_ascii=True（默认）：输出纯 ASCII（非 ASCII 转 \uXXXX），不受子进程 stdout 代码页影响，
    # Node 端 JSON.parse 时自动还原中文。
    sys.stdout.write(json.dumps(result))


if __name__ == "__main__":
    main()
