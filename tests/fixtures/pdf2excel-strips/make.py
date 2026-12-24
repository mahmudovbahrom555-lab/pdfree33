# SPDX-License-Identifier: AGPL-3.0-only
# Wide sheets with long text columns, printed by LibreOffice "down, then over":
# later bands hold one text column per page (invented data). Builds the .xlsx
# and, with soffice on PATH, the .pdf next to it.
#   python3 tests/fixtures/pdf2excel-strips/make.py
import os, random, subprocess
from openpyxl import Workbook
here = os.path.dirname(os.path.abspath(__file__)); random.seed(7)
words = 'north south river park street house school road farm hill bridge market garden station mill lane'.split()
def name(n): return ' '.join(random.choice(words).title() for _ in range(n))
# 1. orders: Order | Qty, then Customer alone, then Address alone (wide columns)
wb = Workbook(); ws = wb.active; ws.title = 'Orders'
ws.append(['Order', 'Qty', 'Customer', 'Delivery address'])
for r in range(1, 121): ws.append([f'A{1000 + r}', r % 17 + 1, name(4) + ' Ltd', name(6) + f' {r}'])
ws.column_dimensions['C'].width = 80; ws.column_dimensions['D'].width = 90
wb.save(os.path.join(here, 'orders-wide.xlsx'))
# 2. a register: No | Date | Amount, then Description alone
wb = Workbook(); ws = wb.active; ws.title = 'Register'
ws.append(['No', 'Date', 'Amount', 'Description of the payment'])
for r in range(1, 81): ws.append([r, f'{1 + r % 28:02d}/03/2026', round(r * 13.7, 2), name(9)])
ws.column_dimensions['D'].width = 110
wb.save(os.path.join(here, 'register-wide.xlsx'))
for f in ('orders-wide.xlsx', 'register-wide.xlsx'):
    subprocess.run(['soffice', '--headless', '--convert-to', 'pdf', '--outdir', here, os.path.join(here, f)], capture_output=True)
