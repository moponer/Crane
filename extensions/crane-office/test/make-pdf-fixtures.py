"""生成 crane-office 的测试 pdf（仅开发期用，用 pdf-lib 生成不了中文，故用 reportlab）。

覆盖：多页、中英混排、横向页、无文本页（模拟扫描件）。
"""
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
os.makedirs(OUT, exist_ok=True)

try:
    from reportlab.lib.pagesizes import A4, landscape
    from reportlab.pdfgen import canvas
    from reportlab.pdfbase import pdfmetrics
    from reportlab.pdfbase.ttfonts import TTFont
except ImportError:
    print('SKIP: reportlab 未安装', file=sys.stderr)
    sys.exit(0)


def cjk_font():
    for path, name in [
        (r'C:\Windows\Fonts\msyh.ttc', 'MSYH'),
        (r'C:\Windows\Fonts\simsun.ttc', 'SimSun'),
        (r'C:\Windows\Fonts\simhei.ttf', 'SimHei'),
    ]:
        if os.path.exists(path):
            try:
                pdfmetrics.registerFont(TTFont(name, path))
                return name
            except Exception:
                continue
    return None


def build_main():
    font = cjk_font()
    path = os.path.join(OUT, 'rsqas-report.pdf')
    c = canvas.Canvas(path, pagesize=A4)

    c.setFont(font or 'Helvetica', 20)
    c.drawString(60, 780, '上海RSQAS体系文件报告' if font else 'Shanghai RSQAS Report')
    c.setFont(font or 'Helvetica', 12)
    c.drawString(60, 745, '编制单位：质量保证部' if font else 'QAD')
    c.drawString(60, 720, '版本号 V1.0  生效日期 2026-01-01')
    c.showPage()

    c.setFont(font or 'Helvetica', 16)
    c.drawString(60, 780, '第二节 文件清单' if font else 'Section 2')
    c.setFont(font or 'Helvetica', 11)
    for i, line in enumerate(['RSQAS-001 质量手册', 'RSQAS-002 程序文件', 'RSQAS-003 作业指导书']):
        if not font:
            line = 'Document %d' % (i + 1)
        c.drawString(60, 740 - i * 22, line)
    c.showPage()

    c.setPageSize(landscape(A4))
    c.setFont(font or 'Helvetica', 16)
    c.drawString(60, 520, '横向页：附表' if font else 'Landscape page')
    c.showPage()

    # 第 4 页：空白（模拟扫描件）
    c.showPage()
    c.save()
    return path


def build_second():
    font = cjk_font()
    path = os.path.join(OUT, 'rsqas-appendix.pdf')
    c = canvas.Canvas(path, pagesize=A4)
    c.setFont(font or 'Helvetica', 18)
    c.drawString(60, 780, '附录A：修订记录' if font else 'Appendix A')
    c.setFont(font or 'Helvetica', 11)
    c.drawString(60, 745, '2026-01-01 首次发布')
    c.showPage()
    c.save()
    return path


if __name__ == '__main__':
    print(build_main())
    print(build_second())
