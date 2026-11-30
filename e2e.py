import sys, json, time
from playwright.sync_api import sync_playwright
URL = sys.argv[1]; OUT = sys.argv[2]
SCREENS = sys.argv[3].split(",") if len(sys.argv) > 3 else ["MENU", "CALC", "FA", "RATIO", "HDS", "DVD", "CTRY", "HIST", "GSIM"]
errs = []
with sync_playwright() as p:
    b = p.chromium.launch()
    pg = b.new_page(viewport={"width": 1500, "height": 950}, device_scale_factor=1)
    pg.on("console", lambda m: errs.append(("console." + m.type, m.text[:300])) if m.type in ("error",) else None)
    pg.on("pageerror", lambda e: errs.append(("pageerror", str(e)[:500])))
    pg.route("**/fonts.g*/**", lambda r: r.abort())
    pg.goto(URL, wait_until="domcontentloaded"); pg.wait_for_timeout(2500)
    for code in SCREENS:
        n0 = len(errs)
        pg.evaluate("c => APP.open(c)", code)
        pg.wait_for_timeout(3500 if code in ("GSIM", "HIST") else 2200)
        pg.screenshot(path=f"{OUT}/{code}.png", full_page=False)
        txt = pg.evaluate("() => document.querySelector('#screen').innerText.slice(0,160).replace(/\\n/g,' | ')")
        print(code, "errors:", len(errs) - n0, "|", txt[:150])
    # full-page capture of the long screens
    for code in ("GSIM", "HIST"):
        if code in SCREENS:
            pg.evaluate("c => APP.open(c)", code); pg.wait_for_timeout(3500)
            h = pg.evaluate("() => document.querySelector('#screen').scrollHeight")
            pg.set_viewport_size({"width": 1500, "height": min(h + 200, 6000)})
            pg.wait_for_timeout(1500)
            pg.screenshot(path=f"{OUT}/{code}_full.png")
            pg.set_viewport_size({"width": 1500, "height": 950})
    b.close()
print("TOTAL ERRORS", len(errs))
for e in errs[:25]: print(e)
