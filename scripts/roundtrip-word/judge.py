#!/usr/bin/env python3
"""Round-trip judge: source DOCX (truth) vs PDF→Word output DOCX.
python3 judge.py <truth.docx> <out.docx> [--json]
Reads both bodies in order (paragraphs, tables). Scores:
  recall   share of true tokens present in the output (multiset)
  order    LCS of output vs true token sequence / true length
  paraR    share of true paragraph boundaries kept (a boundary is kept when the
           tokens on both sides land in different output paragraphs)
  paraP    share of output boundaries that are true boundaries (low = paragraphs split)
  head     true headings found as headings with the same text
  list     true list items found as list paragraphs
  cells    share of true table cells (non-empty) found in the best-matching output
           table at the same row/column (best offset)
Text inside tables counts in recall/order, not in the paragraph scores."""
import sys, re, json, zipfile, unicodedata
import xml.etree.ElementTree as ET
W = '{http://schemas.openxmlformats.org/wordprocessingml/2006/main}'

def styles(z):
    out = {}
    try: root = ET.fromstring(z.read('word/styles.xml'))
    except KeyError: return out
    for s in root.iter(W + 'style'):
        sid = s.get(W + 'styleId'); name = s.find(W + 'name')
        lvl = s.find(f'{W}pPr/{W}outlineLvl')
        out[sid] = ((name.get(W + 'val') if name is not None else sid) or '', int(lvl.get(W + 'val')) if lvl is not None else None)
    return out

def ptext(p):
    parts = []
    for el in p.iter():
        if el.tag == W + 't': parts.append(el.text or '')
        elif el.tag == W + 'tab': parts.append(' ')
        elif el.tag in (W + 'br', W + 'cr'): parts.append(' ')
    return ' '.join(''.join(parts).split())

def read(path):
    z = zipfile.ZipFile(path); st = styles(z)
    body = ET.fromstring(z.read('word/document.xml')).find(W + 'body')
    blocks = []
    def para(p):
        ppr = p.find(W + 'pPr'); sid = ppr.find(W + 'pStyle').get(W + 'val') if ppr is not None and ppr.find(W + 'pStyle') is not None else ''
        name, lvl = st.get(sid, (sid, None))
        olvl = ppr.find(W + 'outlineLvl') if ppr is not None else None
        if olvl is not None: lvl = int(olvl.get(W + 'val'))
        head = lvl is not None and lvl < 9 or bool(re.match(r'(?i)heading|title|заголовок', name or ''))
        lst = ppr is not None and ppr.find(W + 'numPr') is not None or bool(re.match(r'(?i)list', name or ''))
        return {'kind': 'p', 'text': ptext(p), 'head': head, 'list': lst}
    for el in body:
        if el.tag == W + 'p': blocks.append(para(el))
        elif el.tag == W + 'tbl':
            rows = []
            for tr in el.findall(W + 'tr'):
                rows.append([' '.join(ptext(p) for p in tc.iter(W + 'p')).strip() for tc in tr.findall(W + 'tc')])
            blocks.append({'kind': 't', 'rows': rows})
        elif el.tag == W + 'sdt':
            for p in el.iter(W + 'p'): blocks.append(para(p))
    return blocks

def norm(s): return unicodedata.normalize('NFKC', s).lower()
def toks(s): return re.findall(r'\w+', norm(s))

def lcs(a, b):
    if not a or not b: return 0
    if len(a) * len(b) > 4e7: return None
    prev = [0] * (len(b) + 1)
    for x in a:
        cur = [0]
        for j, y in enumerate(b): cur.append(prev[j] + 1 if x == y else max(prev[j + 1], cur[j]))
        prev = cur
    return prev[-1]

def all_tokens(blocks):
    out = []
    for b in blocks:
        if b['kind'] == 'p': out += toks(b['text'])
        else:
            for r in b['rows']:
                for c in r: out += toks(c)
    return out

def para_scores(tb, ob):
    """Paragraph boundaries through a global token alignment (difflib): a greedy
    in-order search let one early false match shift everything after it (paraR 0
    on documents whose paragraphs were all kept — found by hand, 2026-12-02)."""
    from difflib import SequenceMatcher
    tp = [toks(b['text']) for b in tb if b['kind'] == 'p' and toks(b['text'])]
    op = [toks(b['text']) for b in ob if b['kind'] == 'p' and toks(b['text'])]
    tseq = [(t, i) for i, p in enumerate(tp) for t in p]
    oseq = [(t, n) for n, p in enumerate(op) for t in p]
    sm = SequenceMatcher(None, [t for t, _ in tseq], [t for t, _ in oseq], autojunk=False)
    where = {}            # true token index → output paragraph
    olab = [None] * len(oseq)
    for a, b, size in sm.get_matching_blocks():
        for k in range(size):
            where[a + k] = oseq[b + k][1]; olab[b + k] = tseq[a + k][1]
    # true boundary i|i+1 kept: the last aligned token of i and the first of i+1 sit in different output paragraphs
    first, last = {}, {}
    for idx, (_, i) in enumerate(tseq):
        if idx in where: first.setdefault(i, where[idx]); last[i] = where[idx]
    pairs = [(last[i], first[i + 1]) for i in range(len(tp) - 1) if i in last and i + 1 in first]
    paraR = sum(a != b for a, b in pairs) / len(pairs) if pairs else 1.0
    # output boundary n|n+1 is true when the two paragraphs' majority true paragraphs differ
    maj = []
    for n in range(len(op)):
        c = [olab[k] for k, (_, m) in enumerate(oseq) if m == n and olab[k] is not None]
        maj.append(max(set(c), key=c.count) if c else None)
    ob_ = [(maj[n], maj[n + 1]) for n in range(len(maj) - 1) if maj[n] is not None and maj[n + 1] is not None]
    paraP = sum(a != b for a, b in ob_) / len(ob_) if ob_ else 1.0
    return paraP, paraR

def match_share(tb, ob, key):
    want = [norm(' '.join(b['text'].split())) for b in tb if b['kind'] == 'p' and b[key] and b['text'].strip()]
    have = {norm(' '.join(b['text'].split())) for b in ob if b['kind'] == 'p' and b[key]}
    return (sum(w in have for w in want) / len(want), len(want)) if want else (None, 0)

def cell_share(tb, ob):
    tt = [b['rows'] for b in tb if b['kind'] == 't']; ot = [b['rows'] for b in ob if b['kind'] == 't']
    total = ok = 0
    for t in tt:
        cells = [(r, c, norm(v)) for r, row in enumerate(t) for c, v in enumerate(row) if v.strip()]
        total += len(cells); best = 0
        for o in ot:
            for dr in range(-2, 3):
                for dc in range(-2, 3):
                    n = sum(1 for r, c, v in cells if 0 <= r + dr < len(o) and 0 <= c + dc < len(o[r + dr]) and norm(o[r + dr][c + dc]) == v)
                    best = max(best, n)
        ok += best
    return (ok / total if total else None), total, len(tt), len(ot)

def judge(truth, out):
    tb, ob = read(truth), read(out)
    T, O = all_tokens(tb), all_tokens(ob)
    from collections import Counter
    ct, co = Counter(T), Counter(O)
    recall = sum(min(ct[k], co[k]) for k in ct) / len(T) if T else 1.0
    L = lcs(T, O); order = L / len(T) if T and L is not None else None
    paraP, paraR = para_scores(tb, ob)
    head, nh = match_share(tb, ob, 'head'); lst, nl = match_share(tb, ob, 'list')
    cells, nc, ntt, nto = cell_share(tb, ob)
    return {'tokens': len(T), 'recall': recall, 'order': order, 'paraP': paraP, 'paraR': paraR,
            'head': head, 'heads': nh, 'list': lst, 'lists': nl, 'cells': cells, 'cellsN': nc, 'tables': ntt, 'tablesOut': nto}

if __name__ == '__main__':
    r = judge(sys.argv[1], sys.argv[2])
    if '--json' in sys.argv: print(json.dumps(r))
    else:
        f = lambda v: '  –' if v is None else f'{v:4.0%}'
        print(f"tokens {r['tokens']}  recall {f(r['recall'])}  order {f(r['order'])}  paraP {f(r['paraP'])}  paraR {f(r['paraR'])}  "
              f"head {f(r['head'])}/{r['heads']}  list {f(r['list'])}/{r['lists']}  cells {f(r['cells'])}/{r['cellsN']} tables {r['tables']}→{r['tablesOut']}")
