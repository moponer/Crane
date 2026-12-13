"""生成 crane-office 的测试 xlsx（仅开发期用）。

覆盖：多工作表、公式、数字/日期/布尔、合并单元格、样式、长中文文本。
"""
import os
from datetime import date

from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Alignment

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, 'fixtures')
os.makedirs(OUT, exist_ok=True)


def build():
    wb = Workbook()

    ws = wb.active
    ws.title = '体系文件清单'
    headers = ['序号', '文件名称', '版本号', '生效日期', '备注']
    for col, name in enumerate(headers, start=1):
        cell = ws.cell(row=1, column=col, value=name)
        cell.font = Font(bold=True, color='FFFFFF')
        cell.fill = PatternFill('solid', fgColor='2F6FED')
        cell.alignment = Alignment(horizontal='center')

    rows = [
        (1, '上海RSQAS体系文件批量修改测试', 'V1.0', date(2026, 1, 1), '总则'),
        (2, '上海RSQAS体系文件-程序文件', 'V1.0', date(2026, 1, 1), ''),
        (3, '质量手册', 'V2.3', date(2025, 6, 30), '含修订记录'),
    ]
    for r, row in enumerate(rows, start=2):
        for c, value in enumerate(row, start=1):
            ws.cell(row=r, column=c, value=value)

    # 合并单元格 + 公式 + 布尔
    ws.merge_cells('A6:E6')
    ws['A6'] = '合计文件数'
    ws['B7'] = 3
    ws['B8'] = '=SUM(B7:B7)'
    ws['C7'] = True
    ws['D7'] = 42.5
    ws.column_dimensions['B'].width = 42

    ws2 = wb.create_sheet('页眉信息')
    ws2['A1'] = '单位'
    ws2['B1'] = '上海RSQAS体系文件编制组'
    ws2['A2'] = '编号'
    ws2['B2'] = 'RSQAS-001'
    ws2['A3'] = '页码域说明'
    ws2['B3'] = '本表不使用域'

    path = os.path.join(OUT, 'rsqas-list.xlsx')
    wb.save(path)
    return path


if __name__ == '__main__':
    print(build())
