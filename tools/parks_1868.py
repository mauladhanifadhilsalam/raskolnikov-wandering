"""Decide which of today's green patches belong on a map of 1865, using the 1868 plan.

usage: python3 -I tools/parks_1868.py data/map.json assets/plan-1868.jpg data/parks_1868.json [REVIEW_SHEET.png]

OpenStreetMap's greenery is today's: traffic islands, courtyard lawns, post-war squares. This drops
every patch under MIN_AREA, then measures the rest against Musnitsky's plan, where gardens are
stippled dark and open ground is bare paper. The measure only proposes. The decision for each patch
is written by hand under "verdicts" and kept when the script runs again.
Needs numpy and Pillow.
"""
import sys, json, os
import numpy as np
from PIL import Image, ImageDraw

M = json.load(open(sys.argv[1]))
plan = Image.open(sys.argv[2]).convert('L')
OUT = sys.argv[3]
SHEET = sys.argv[4] if len(sys.argv) > 4 else None
MIN_AREA = 2000
x0, y0, x1, y1 = M['ext']
W, H = plan.size
A = np.asarray(plan, dtype=np.float32)


def area(r):
    return abs(sum(a[0] * b[1] - b[0] * a[1] for a, b in zip(r, r[1:] + r[:1]))) / 2


def px(p):
    return ((p[0] - x0) / (x1 - x0) * W, (y1 - p[1]) / (y1 - y0) * H)


old = json.load(open(OUT)) if os.path.exists(OUT) else {}
verdicts = old.get('verdicts', {})
rows, tiles = [], []
for i, poly in enumerate(M['parks']):
    a = area(poly[0]) - sum(area(h) for h in poly[1:])
    if a < MIN_AREA:
        continue
    im = Image.new('1', (W, H))
    d = ImageDraw.Draw(im)
    d.polygon([px(p) for p in poly[0]], fill=1)
    for h in poly[1:]:
        if len(h) > 2:
            d.polygon([px(p) for p in h], fill=0)
    m = np.asarray(im)
    v = A[m]
    if len(v) < 20:
        continue
    xs = [p[0] for p in poly[0]]; ys = [p[1] for p in poly[0]]
    c = (round((min(xs) + max(xs)) / 2), round((min(ys) + max(ys)) / 2))
    # share of the patch darker than bare paper
    ink = float((v < 185).mean())
    rows.append({'i': i, 'c': c, 'm2': round(a), 'tone': round(float(v.mean())), 'ink': round(ink, 2)})
    tiles.append((i, poly, c, max(max(xs) - min(xs), max(ys) - min(ys))))
rows.sort(key=lambda r: -r['m2'])
n_all = len(M['parks'])
keep = sorted(r['i'] for r in rows if verdicts.get(str(r['i']), {}).get('keep', r['ink'] > 0.5))
kept_area = sum(r['m2'] for r in rows if r['i'] in set(keep))
print(f'{n_all} patches today; {len(rows)} of at least {MIN_AREA} m2; {len(keep)} kept, {kept_area / 1e6:.2f} km2; reviewed by hand: {sum(str(r["i"]) in verdicts for r in rows)}')
json.dump({'min_area': MIN_AREA, 'keep': keep, 'verdicts': verdicts, 'measured': rows}, open(OUT, 'w', encoding='utf-8'), ensure_ascii=False, indent=1)

if SHEET:
    src = Image.open(sys.argv[2]).convert('RGB')
    order = {r['i']: k for k, r in enumerate(rows)}
    tiles.sort(key=lambda t: order[t[0]])
    T, cols = 190, 10
    per = 60
    for s in range(0, len(tiles), per):
        part = tiles[s:s + per]
        sheet = Image.new('RGB', (T * cols, T * ((len(part) + cols - 1) // cols)), 'white')
        for k, (i, poly, c, size) in enumerate(part):
            r = max(110, size * 0.62)
            a, b = px((c[0] - r, c[1] + r)), px((c[0] + r, c[1] - r))
            t = src.crop(tuple(int(q) for q in (*a, *b))).resize((T, T), Image.LANCZOS)
            f = T / (b[0] - a[0]); g = T / (b[1] - a[1])
            d = ImageDraw.Draw(t)
            for ring in poly:
                q = [((px(p)[0] - a[0]) * f, (px(p)[1] - a[1]) * g) for p in ring]
                d.line(q + q[:1], fill=(230, 0, 40), width=2)
            row = rows[order[i]]
            d.rectangle([0, 0, 92, 12], fill='black'); d.text((2, 0), f"{i} ink{row['ink']:.2f}", fill='yellow' if row['ink'] > 0.5 else 'white')
            sheet.paste(t, ((k % cols) * T, (k // cols) * T))
        name = SHEET.replace('.png', f'-{s // per}.png'); sheet.save(name); print(name)
