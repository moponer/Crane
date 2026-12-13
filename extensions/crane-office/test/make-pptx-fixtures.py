"""生成 crane-office 的测试 pptx（仅开发期用）。

覆盖：多页、跨 run 拆分文本、表格、图片、演讲者备注、中英混排。
"""
import os

from pptx import Presentation
from pptx.util import Inches, Pt

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
os.makedirs(OUT, exist_ok=True)


def make_png(path, w=12, h=12, rgb=(60, 120, 200)):
    import struct
    import zlib

    def chunk(tag, data):
        return struct.pack('>I', len(data)) + tag + data + struct.pack('>I', zlib.crc32(tag + data) & 0xffffffff)

    raw = b''.join(b'\x00' + bytes(rgb) * w for _ in range(h))
    png = (b'\x89PNG\r\n\x1a\n'
           + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0))
           + chunk(b'IDAT', zlib.compress(raw))
           + chunk(b'IEND', b''))
    open(path, 'wb').write(png)


def build():
    prs = Presentation()
    blank = prs.slide_layouts[6]

    # 第 1 页：多 run 拆分的标题
    s1 = prs.slides.add_slide(blank)
    box = s1.shapes.add_textbox(Inches(0.8), Inches(0.8), Inches(8), Inches(1.2))
    frame = box.text_frame
    paragraph = frame.paragraphs[0]
    for piece in ('上海RSQAS', '体系文件', '汇报'):
        run = paragraph.add_run()
        run.text = piece
        run.font.size = Pt(32)
        run.font.bold = True

    body = s1.shapes.add_textbox(Inches(0.8), Inches(2.2), Inches(8), Inches(2))
    tf = body.text_frame
    tf.paragraphs[0].text = '编制单位：质量保证部'
    p2 = tf.add_paragraph()
    for piece in ('版本号 V1.0', ' 生效日期 2026-01-01'):
        p2.add_run().text = piece

    # 图片
    img = os.path.join(OUT, 'ppt-logo.png')
    make_png(img)
    s1.shapes.add_picture(img, Inches(8), Inches(0.6), width=Inches(1))

    # 第 2 页：表格
    s2 = prs.slides.add_slide(blank)
    s2.shapes.add_textbox(Inches(0.8), Inches(0.6), Inches(8), Inches(0.8)).text_frame.paragraphs[0].text = '文件清单'
    table = s2.shapes.add_table(2, 2, Inches(0.8), Inches(1.6), Inches(6), Inches(1.2)).table
    table.cell(0, 0).text = '文件编号'
    table.cell(0, 1).text = '版本'
    table.cell(1, 0).text = 'RSQAS-001'
    table.cell(1, 1).text = 'V1.0'

    # 演讲者备注（第 1 页）
    s1.notes_slide.notes_text_frame.text = '上海RSQAS体系文件 汇报备注：请主讲人准备 10 分钟说明。'

    # 第 3 页：英文混排
    s3 = prs.slides.add_slide(blank)
    s3.shapes.add_textbox(Inches(0.8), Inches(0.8), Inches(8), Inches(1)).text_frame.paragraphs[0].text = (
        'Shanghai RSQAS System Documents'
    )

    path = os.path.join(OUT, 'rsqas-deck.pptx')
    prs.save(path)
    return path


if __name__ == '__main__':
    print(build())
