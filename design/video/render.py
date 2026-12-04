"""Renders launch.html to MP4, frame by frame (sharp text, exact timing).

  python design/video/render.py                    # pre-launch: "CA at launch" on the end card
  python design/video/render.py --ca 0xYourCA      # launch day: the real contract address on the end card

  python design/video/render.py --page short.html [--ca 0x...]   # the vertical short: -vertical.mp4 (9:16) and -1080p.mp4

Writes design/qythera-launch[-ca]-1080p.mp4 (16:9) and -square.mp4 (1:1). Needs: pip install playwright imageio-ffmpeg
"""
import argparse, pathlib, re, shutil, subprocess, sys, tempfile
import imageio_ffmpeg
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument('--ca', default='')
ap.add_argument('--fps', type=int, default=30)
ap.add_argument('--stills-only', action='store_true', help='only the post images in design/posts/')
ap.add_argument('--page', default='launch.html', help='launch.html (16:9 + square) or short.html (vertical + 16:9)')
a = ap.parse_args()
if a.ca and not re.fullmatch(r'0x[0-9a-fA-F]{40}', a.ca):
    sys.exit('--ca must be 0x and 40 hex characters')

here = pathlib.Path(__file__).resolve().parent
url = (here / a.page).as_uri() + (f'?ca={a.ca}' if a.ca else '')
short = a.page == 'short.html'
SIZES = [('vertical', 1080, 1920), ('1080p', 1920, 1080)] if short else [('1080p', 1920, 1080), ('square', 1080, 1080)]
suffix = '-ca' if a.ca else ''
SECONDS = 24
ffmpeg = imageio_ffmpeg.get_ffmpeg_exe()

# Post images: one still per scene, at the moment each is fully on screen.
STILLS = [('1-quantum', 2.4), ('2-mldsa', 7.3), ('3-costs', 11.0), ('4-ai-agent', 15.6), ('5-tokenomics', 19.0), ('6-ca', 23.5)]

with sync_playwright() as p:
    b = p.chromium.launch()
    if short:
        STILLS = []
    posts = here.parent / 'posts'
    posts.mkdir(exist_ok=True)
    pg = b.new_page(viewport={'width': 1600, 'height': 900})
    pg.goto(url, wait_until='networkidle')
    pg.evaluate('document.fonts.ready')
    for label, t in (STILLS[-2:] if a.ca else STILLS):
        pg.evaluate(f'seek({t})')
        out = posts / f"{'after-launch' if a.ca else 'before-launch'}-{label}.png"
        pg.screenshot(path=str(out))
        print(out)
    pg.close()
    if a.stills_only:
        sys.exit(0)
    for name, w, h in SIZES:
        out = here.parent / f"qythera-{'short' if short else 'launch'}{suffix}-{name}.mp4"
        tmp = pathlib.Path(tempfile.mkdtemp())
        pg = b.new_page(viewport={'width': w, 'height': h})
        pg.goto(url, wait_until='networkidle')
        pg.evaluate('document.fonts.ready')
        for f in range(SECONDS * a.fps):
            pg.evaluate(f'seek({f / a.fps})')
            pg.screenshot(path=str(tmp / f'f{f:05d}.png'))
        pg.close()
        subprocess.run([ffmpeg, '-y', '-loglevel', 'error', '-framerate', str(a.fps), '-i', str(tmp / 'f%05d.png'),
                        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', '-preset', 'slow', '-movflags', '+faststart', str(out)], check=True)
        shutil.rmtree(tmp)
        print(out, f'{out.stat().st_size / 1e6:.1f} MB')
    b.close()
