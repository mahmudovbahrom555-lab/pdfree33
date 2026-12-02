#!/usr/bin/env python3
"""Sample open DOCX files from Zenodo for the round-trip corpus.
python3 fetch_zenodo.py <out-dir> <seed> <N> [--exclude other/manifest.jsonl …]
One .docx per record, one record per first creator (independent authors), open licences only (cc-*, cc0, etc.),
10 KB–5 MB. Records are drawn from random result pages of year-sliced queries (2015–2026) so no year, topic or
uploader dominates. Writes <out>/<id>.docx and <out>/manifest.jsonl (id, url, licence, language, creator, title)."""
import json, os, random, sys, time, urllib.request, urllib.parse
out, seed, N = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
os.makedirs(out, exist_ok=True); rnd = random.Random(seed)
seen_c, seen_r = set(), set()
man = os.path.join(out, 'manifest.jsonl')
excl = [a for i, a in enumerate(sys.argv) if i > 0 and sys.argv[i - 1] == '--exclude']
for path in [man] + excl:   # records and creators of another set (dev vs holdout) never repeat
    if os.path.exists(path):
        for l in open(path):
            d = json.loads(l); seen_c.add(d['creator']); seen_r.add(d['id'])
got = sum(1 for _ in open(man)) if os.path.exists(man) else 0
def get(url):
    for t in range(4):
        try:
            with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'pdfree-roundtrip-corpus'}), timeout=60) as r: return r.read()
        except Exception as e:
            time.sleep(3 * (t + 1))
    return None
while got < N:
    y = rnd.randint(2015, 2026); page = rnd.randint(1, 40)
    q = urllib.parse.urlencode({'file_type': 'docx', 'q': f'publication_date:[{y}-01-01 TO {y}-12-31]', 'size': 25, 'page': page})
    raw = get('https://zenodo.org/api/records?' + q)
    if not raw: continue
    hits = json.loads(raw)['hits']['hits']; rnd.shuffle(hits)
    for h in hits[:3]:
        md = h['metadata']; rid = h['id']
        lic = (md.get('license') or {}).get('id', '')
        creator = ((md.get('creators') or [{}])[0].get('name') or '').strip().lower()
        if rid in seen_r or not creator or creator in seen_c or not lic.startswith(('cc', 'odc', 'mit', 'apache')): continue
        fs = [f for f in h.get('files', []) if f['key'].lower().endswith('.docx') and 10_000 <= f['size'] <= 5_000_000]
        if not fs: continue
        f = rnd.choice(fs); data = get(f['links']['self'])
        if not data or data[:2] != b'PK': continue
        open(os.path.join(out, f'{rid}.docx'), 'wb').write(data)
        seen_r.add(rid); seen_c.add(creator); got += 1
        with open(man, 'a') as m:
            m.write(json.dumps({'id': rid, 'url': f['links']['self'], 'licence': lic, 'language': md.get('language'), 'creator': creator, 'title': md.get('title', '')[:120], 'year': y}, ensure_ascii=False) + '\n')
        print(got, rid, lic, md.get('language'), f['key'][:50], flush=True)
        if got >= N: break
    time.sleep(1)
