# SPDX-License-Identifier: AGPL-3.0-only
# Builds the Excel → PDF fixtures (tests/e2e/excel2pdf.e2e.mjs). Invented data.
# Run: python3 tests/fixtures/excel2pdf/make.py   (needs openpyxl)
import os, datetime
from openpyxl import Workbook
from openpyxl.styles import Font, PatternFill, Border, Side, Alignment
here = os.path.dirname(os.path.abspath(__file__))
thin = Side(style='thin', color='000000')
box = Border(top=thin, bottom=thin, left=thin, right=thin)

# two sheets: Russian and Chinese, number formats, dates, a merged title, a hidden sheet
wb = Workbook()
ru = wb.active; ru.title = 'Оценки'
ru.merge_cells('A1:D1'); ru['A1'] = 'Ведомость за четверть'; ru['A1'].font = Font(bold=True, size=14); ru['A1'].alignment = Alignment(horizontal='center')
for c, h in enumerate(['Ученик', 'Средний балл', 'Доля', 'Дата'], 1):
    cell = ru.cell(row=2, column=c, value=h); cell.font = Font(bold=True); cell.fill = PatternFill('solid', fgColor='D9E1F2'); cell.border = box
rows = [('Иванова Анна', 4.75, 0.25, datetime.date(2024, 3, 1)), ('Петров Борис', 1234.5, 0.1234, datetime.date(2024, 12, 23))]
for r, (name, score, share, day) in enumerate(rows, 3):
    for c, (v, fmt) in enumerate([(name, None), (score, '#,##0.00'), (share, '0%'), (day, 'dd.mm.yyyy')], 1):
        cell = ru.cell(row=r, column=c, value=v); cell.border = box
        if fmt: cell.number_format = fmt
ru.column_dimensions['A'].width = 22; ru.column_dimensions['B'].width = 14; ru.column_dimensions['D'].width = 12
zh = wb.create_sheet('成绩')
for c, h in enumerate(['姓名', '语文', '数学', '日期'], 1):
    zh.cell(row=1, column=c, value=h).font = Font(bold=True)
zh.append(['张三', 95, 88.5, datetime.date(2024, 3, 1)]); zh['D2'].number_format = 'yyyy"年"m"月"d"日"'
zh.append(['李四', 87, 92, datetime.date(2024, 3, 2)]); zh['D3'].number_format = 'yyyy"年"m"月"d"日"'
zh.column_dimensions['D'].width = 16
hidden = wb.create_sheet('Hidden'); hidden['A1'] = 'NOT PRINTED'; hidden.sheet_state = 'hidden'
wb.save(os.path.join(here, 'two-sheets.xlsx'))

# 25 columns: every header must be in the PDF (landscape, scaled)
wb = Workbook(); ws = wb.active; ws.title = 'Wide'
ws.append([f'Col{c:02d}' for c in range(1, 26)])
for r in range(1, 21): ws.append([r * c for c in range(1, 26)])
wb.save(os.path.join(here, 'wide.xlsx'))

# 500 rows: the header row repeats on every page
wb = Workbook(); ws = wb.active; ws.title = 'Long'
ws.append(['Item', 'Region', 'Qty', 'Price'])
for r in range(1, 501): ws.append([f'Item {r}', ['North', 'South', 'East', 'West'][r % 4], r * 3, round(r * 1.25, 2)])
wb.save(os.path.join(here, 'long.xlsx'))

# a short table with a long note under it: the note runs on past the last
# column to the right margin, as Excel prints it (it was cut at column B)
wb = Workbook(); ws = wb.active; ws.title = 'Parking'
ws.append(['Income', 966]); ws.append(['Costs', 1174]); ws.append([])
ws.append(['Each year any surplus through the car parking account has been re-invested into the service.'])
wb.save(os.path.join(here, 'note-past-table.xlsx'))
# a long label with a number right beside it: Excel cuts it at the cell's
# edge too — the result must say so
wb = Workbook(); ws = wb.active; ws.title = 'Cut'
ws.append(['Penalty charge notice income for the whole financial year', 966])
wb.save(os.path.join(here, 'cut-cell.xlsx'))

# a European CSV: BOM, semicolons, decimal commas, a quoted field with ; inside
with open(os.path.join(here, 'prices-semicolon.csv'), 'w', encoding='utf-8-sig', newline='') as f:
    f.write('Artikel;Preis;Notiz\r\nTee;3,50;"grün; lose"\r\nKaffee;4,20;Bohnen\r\n')
# an old .xls by name (content doesn't matter: it is refused by name)
with open(os.path.join(here, 'old.xls'), 'wb') as f: f.write(b'\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1')

# Two disjoint print areas in one defined name, on a sheet with a comma in its name.
book = Workbook()
sheet = book.active
sheet.title = 'Quarter, East'
sheet['A1'] = 'Worksheet review'
sheet['B3'] = 'North sales'
sheet['C3'] = 'Amount'
sheet['B4'] = 'North invoice'
sheet['C4'] = 125.5
sheet['D5'] = 'OUTSIDE PRINT AREA'
sheet['F7'] = 'South sales'
sheet['G7'] = 'Amount'
sheet['F8'] = 'South invoice'
sheet['G8'] = 240.0
for key in ('B3', 'C3', 'F7', 'G7'):
    sheet[key].font = Font(bold=True)
    sheet[key].fill = PatternFill('solid', fgColor='D6EAED')
for key in ('B', 'F'):
    sheet.column_dimensions[key].width = 28
for key in ('C4', 'G8'):
    sheet[key].number_format = '#,##0.00'
sheet.print_area = ['B3:C4', 'F7:G8']
book.save(os.path.join(here, 'print-areas.xlsx'))
