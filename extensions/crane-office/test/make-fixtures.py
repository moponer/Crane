"""生成 crane-office 的测试 docx（仅开发期用，不是运行时依赖）。

覆盖：多 run 拆分、页码域、页眉图片、首页/奇数页/偶数页不同页眉、表格。
"""
import os, struct, zlib, sys

from docx import Document
from docx.shared import Pt, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
os.makedirs(OUT, exist_ok=True)


def force_split_runs(paragraph, pieces):
    """把一句话拆成多个 run，模拟 Word 的真实行为。"""
    for i, piece in enumerate(pieces):
        run = paragraph.add_run(piece)
        run.font.size = Pt(12)
        if i % 2 == 0:
            run.bold = True


def add_page_number(paragraph):
    run = paragraph.add_run()
    fld_begin = OxmlElement('w:fldChar'); fld_begin.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText'); instr.set(qn('xml:space'), 'preserve'); instr.text = ' PAGE '
    fld_sep = OxmlElement('w:fldChar'); fld_sep.set(qn('w:fldCharType'), 'separate')
    num = OxmlElement('w:t'); num.text = '1'
    fld_end = OxmlElement('w:fldChar'); fld_end.set(qn('w:fldCharType'), 'end')
    for node in (fld_begin, instr, fld_sep, num, fld_end):
        run._r.append(node)


def make_png(path, w=8, h=8, rgb=(60, 120, 200)):
    def chunk(tag, data):
        return (struct.pack('>I', len(data)) + tag + data +
                struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff))
    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    png = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw))
           + chunk(b'IEND', b''))
    open(path, 'wb').write(png)


def build_main():
    doc = Document()
    section = doc.sections[0]
    section.different_first_page_header_footer = True
    section.header.is_linked_to_previous = False
    section.first_page_header.is_linked_to_previous = False

    # 正文：多 run 拆分
    p = doc.add_paragraph()
    force_split_runs(p, ['上海RSQAS', '体系文件', '批量修改', '测试'])

    p2 = doc.add_paragraph('落款：质量保证部')
    p3 = doc.add_paragraph()
    force_split_runs(p3, ['版本号 V1.0 ', '生效日期 2026-01-01'])

    # 表格（验证替换不破坏表格结构）
    table = doc.add_table(rows=2, cols=2)
    table.cell(0, 0).text = '项目'
    table.cell(0, 1).text = '内容'
    table.cell(1, 0).text = '文件编号'
    table.cell(1, 1).text = 'RSQAS-001'

    # 默认页眉：文本 + 页码域
    header = section.header
    header.is_linked_to_previous = False
    hp = header.paragraphs[0]
    hp.text = ''
    force_split_runs(hp, ['上海RSQAS', '体系文件'])
    hp2 = header.add_paragraph()
    add_page_number(hp2)

    # 首页页眉：图片
    fh = section.first_page_header
    fh.is_linked_to_previous = False
    fp = fh.paragraphs[0]
    fp.text = ''
    img = os.path.join(OUT, 'logo.png')
    make_png(img)
    fp.add_run().add_picture(img, width=Inches(0.4))
    fp.add_run(' 首页专用页眉')

    # 页脚
    footer = section.footer
    footer.is_linked_to_previous = False
    fp2 = footer.paragraphs[0]
    fp2.text = ''
    force_split_runs(fp2, ['内部文件', ' 请勿外传'])

    # 第二 section（验证多 section 定位）
    doc.add_section(WD_SECTION.NEW_PAGE)
    doc.add_paragraph('第二节内容')

    path = os.path.join(OUT, 'rsqas-multi.docx')
    doc.save(path)
    return path


def build_simple():
    doc = Document()
    p = doc.add_paragraph()
    force_split_runs(p, ['Hello ', 'World'])
    doc.add_paragraph('plain paragraph')
    path = os.path.join(OUT, 'simple.docx')
    doc.save(path)
    return path


if __name__ == '__main__':
    print(build_main())
    print(build_simple())
