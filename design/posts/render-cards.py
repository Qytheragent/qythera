"""Renders the X post images from cards.html (1600x900 PNG).

  python design/posts/render-cards.py               # before launch: 10 images in design/posts/before/
  python design/posts/render-cards.py --ca 0x...    # launch day: the CA card in design/posts/after/ (the verify card needs no CA)
"""
import argparse, pathlib, re, sys
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--ca', default='')
a = ap.parse_args()
if a.ca and not re.fullmatch(r'0x[0-9a-fA-F]{40}', a.ca):
    sys.exit('--ca must be 0x and 40 hex characters')

here = pathlib.Path(__file__).resolve().parent
BEFORE = ['quantum', 'signature', 'costs', 'agent', 'allowance', 'code', 'try', 'tokenomics', 'noca', 'install', 'github', 'relayer', 'x402', 'rotate', 'limits']
jobs = [('before', n, i + 1) for i, n in enumerate(BEFORE)] + [('after', 'verify', 2), ('after', 'open', 3), ('after', 'mac', 4)]
if a.ca:
    jobs = [('after', 'live', 1), ('after', 'verify', 2)]

with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={'width': 1600, 'height': 900})
    for folder, card, i in jobs:
        (here / folder).mkdir(exist_ok=True)
        pg.goto((here / 'cards.html').as_uri() + f'?card={card}' + (f'&ca={a.ca}' if a.ca else ''), wait_until='networkidle')
        pg.evaluate('document.fonts.ready')
        out = here / folder / f'{i:02d}-{card}.png'
        pg.screenshot(path=str(out))
        print(out)
    b.close()
