#!/usr/bin/env python3
# SPDX-License-Identifier: AGPL-3.0-only
"""Builds the Simplified Chinese large-file pages — /zh/da-pdf-yasuo/ (compress)
and /zh/da-pdf-hebing/ (merge) — from the Japanese ones, which carry the same
tool markup as the English pages. Every other language had them; China, most
of the site's visits, had none (owner, 2026-12-20: "3 da").

Same way as scripts/make_draw_zh.py: Japanese → Chinese from a table
(scripts/large_zh_text.py), the Chinese nav of /zh/duibi-pdf/, links to
Japanese tool pages → their Chinese ones (data/tools-config.json slugs).
Run after changing a Japanese source page's markup:
    python3 scripts/make_large_zh.py
The output is committed; the build copies it like the other locale pages.
"""
import json
import re
from pathlib import Path

from large_zh_text import COMPRESS, MERGE

ROOT = Path(__file__).resolve().parent.parent

PAGES = {
    'compress': {
        'src': 'ja/pdf-daiyouryou-atsuryoku', 'out': 'zh/da-pdf-yasuo', 'text': COMPRESS,
        'en': 'compress-large-pdf-free',
    },
    'merge': {
        'src': 'ja/pdf-daiyouryou-ketsugou', 'out': 'zh/da-pdf-hebing', 'text': MERGE,
        'en': 'merge-large-pdf-files',
    },
}
# the other large-file pages link to each other: Japanese → Chinese
PAGE_LINKS = {p['src']: p['out'] for p in PAGES.values()}


def tool_slugs():
    """ja slug → zh slug of every tool page (data/tools-config.json)."""
    cfg = json.loads((ROOT / 'data' / 'tools-config.json').read_text(encoding='utf-8'))
    out = {}
    for t in cfg['tools']:
        slugs = t.get('slugs') or {}
        if isinstance(slugs, dict) and slugs.get('ja') and slugs.get('zh-CN'):
            out[slugs['ja']] = slugs['zh-CN']
    return out


def build(key):
    page = PAGES[key]
    src = (ROOT / page['src'] / 'index.html').read_text(encoding='utf-8')
    url = f"https://pdfree.io/{page['out']}/"
    s = src.replace('<html lang="ja">', '<html lang="zh-CN">', 1)
    s = s.replace('content="ja_JP"', 'content="zh_CN"')

    # hreflang: the Japanese page's list, Chinese added before x-default; kept
    # aside while links are rewritten below (its ja line must stay Japanese)
    block = re.search(r'(  <link rel="alternate" hreflang="[^"]+"\s+href="[^"]*">\n)+', s).group(0)
    lines = block.splitlines(keepends=True)
    block_zh = block if url in block else ''.join(lines[:-1]) + f'  <link rel="alternate" hreflang="zh-CN"     href="{url}">\n' + lines[-1]
    s = s.replace(block, '@@HREFLANG@@\n', 1)

    # the Chinese nav (as on /zh/duibi-pdf/); the language menu from the Japanese page, Chinese added
    zh_nav = (ROOT / 'zh' / 'duibi-pdf' / 'index.html').read_text(encoding='utf-8')
    nav = re.search(r'  <nav>.*?\n  </nav>', zh_nav, flags=re.S).group(0)
    nav = nav.replace(' aria-current="page"', '')
    nav = nav.replace('🌐 中文</summary>', '🌐 ZH-CN</summary>')
    ja_menu = re.search(r'<div class="lang-switch__menu" role="menu">(.*?)</div>', src, flags=re.S).group(1)
    ja_menu = ja_menu.replace(' aria-current="true"', '')
    ja_menu = re.sub(r'\n\s*<a href="' + re.escape(url) + r'" role="menuitem">中文</a>', '', ja_menu)
    menu = ja_menu.rstrip() + f'\n        <a href="{url}" role="menuitem" aria-current="true">中文</a>\n      '
    nav = re.sub(r'<div class="lang-switch__menu" role="menu">.*?</div>',
                 lambda _: '<div class="lang-switch__menu" role="menu">' + menu + '</div>', nav, 1, flags=re.S)
    # kept aside like the hreflang list: its 日本語 link must stay Japanese
    s = re.sub(r'  <nav>.*?\n  </nav>', '@@NAV@@', s, 1, flags=re.S)

    # text first: some sentences hold this page's Japanese address
    for ja in sorted(page['text'], key=len, reverse=True):
        s = s.replace(ja, page['text'][ja])

    # this page's own address, the other large-file page, Japanese tool pages → Chinese ones
    s = s.replace(f"https://pdfree.io/{page['src']}/", url)
    s = s.replace(f"pdfree.io/{page['src']}/", f"pdfree.io/{page['out']}/")
    for ja, zh in PAGE_LINKS.items():
        s = s.replace(f'/{ja}/', f'/{zh}/')
    for ja, zh in PAGE_LINKS.items():   # relative, from a sibling page
        s = s.replace(f'"../{ja.split("/")[1]}/"', f'"../{zh.split("/")[1]}/"')
    for ja, zh in sorted(tool_slugs().items(), key=lambda kv: -len(kv[0])):
        s = s.replace(f'/ja/{ja}/', f'/zh/{zh}/').replace(f'"../{ja}/"', f'"../{zh}/"')
    s = s.replace('https://pdfree.io/ja/', 'https://pdfree.io/zh/')
    s = s.replace('href="/ja/"', 'href="/zh/"').replace('href="../../ja/"', 'href="/zh/"')
    s = s.replace('../../js/locales/ja.js', '../../js/locales/zh-CN.js')

    s = s.replace('@@HREFLANG@@\n', block_zh, 1)
    s = s.replace('@@NAV@@', nav, 1)

    left = sorted(set(re.findall(r'[぀-ヿ]+', s)))
    if left:
        raise SystemExit(f'{key}: Japanese left untranslated: {left[:20]}')
    if '/ja/' in s.replace('hreflang="ja"', ''):
        stray = sorted(set(re.findall(r'[^"\s]*/ja/[^"\s]*', s)))
        stray = [x for x in stray if f"/{PAGES[key]['src']}/" not in x and not any(f'/{p["src"]}/' in x for p in PAGES.values())]
        if stray:
            raise SystemExit(f'{key}: links to Japanese pages left: {stray[:10]}')
    out = ROOT / page['out'] / 'index.html'
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(s, encoding='utf-8')
    print(f'wrote {out.relative_to(ROOT)}')


if __name__ == '__main__':
    for k in PAGES:
        build(k)
