import sys
from playwright.sync_api import sync_playwright
URL, OUT = sys.argv[1], sys.argv[2]
errs = []
with sync_playwright() as p:
    b = p.chromium.launch(); pg = b.new_page(viewport={"width": 1500, "height": 950})
    pg.on("pageerror", lambda e: errs.append(("pageerror", str(e)[:400])))
    pg.on("console", lambda m: errs.append(("console", m.text[:300])) if m.type == "error" and "ERR_FAILED" not in m.text else None)
    pg.route("**/fonts.g*/**", lambda r: r.abort())
    pg.goto(URL); pg.wait_for_timeout(2000)
    # menu bar
    pg.click("#menubar .mb[data-i='1']"); pg.wait_for_timeout(300); pg.screenshot(path=f"{OUT}/menu_open.png", clip={"x": 0, "y": 0, "width": 900, "height": 520})
    pg.click("#menubar [data-code='RATIO']"); pg.wait_for_timeout(2500); print("menu->RATIO screen:", pg.evaluate("APP.state.screen"))
    # keyboard nav of menu
    pg.focus("#menubar .mb[data-i='2']"); pg.keyboard.press("ArrowDown"); pg.keyboard.press("ArrowDown"); pg.keyboard.press("Enter"); pg.wait_for_timeout(2500); print("kbd menu ->", pg.evaluate("APP.state.screen"))
    # command-line
    for cmd in ["NVDA FA", "MSFT US EQUITY RATIO <GO>", "KO DVD", "JPM HDS", "SIM", "HISTORY", "COUNTRY", "DIRECTORY", "CALC"]:
        pg.fill("#cmd", cmd); pg.press("#cmd", "Enter"); pg.wait_for_timeout(1500); print(cmd, "->", pg.evaluate("APP.state.screen"), pg.evaluate("APP.state.sym"))
    # GSIM interaction
    pg.evaluate("APP.open('GSIM')"); pg.wait_for_timeout(2500)
    pg.click(".gsc[data-id='taiwan']"); pg.wait_for_timeout(1500)
    pg.click("#gsH button[data-h='63']"); pg.wait_for_timeout(1500)
    pg.fill("#gs_sev", "1.6"); pg.dispatch_event("#gs_sev", "input"); pg.wait_for_timeout(1500)
    pg.click("#gsPlay"); pg.wait_for_timeout(900); pg.click("#gsPlay")
    pg.select_option("#gsTarget", "oil"); pg.wait_for_timeout(1500)
    pg.click("#gsStress"); pg.wait_for_timeout(4000)
    pg.click("#gsCalBtn"); pg.wait_for_timeout(5000)
    pg.fill("#gsMatBox .gsp >> nth=0", "20"); pg.dispatch_event("#gsMatBox .gsp >> nth=0", "change"); pg.wait_for_timeout(500)
    print("stress:", pg.inner_text("#gsPortOut")[:200].replace("\n", " | "))
    print("calib:", pg.inner_text("#gsCal")[:160].replace("\n", " | "))
    print("matrix rows:", pg.evaluate("document.querySelectorAll('#gsMatBox tbody tr').length"))
    pg.mouse.move(600, 600)
    h = pg.evaluate("document.querySelector('#screen').scrollHeight"); pg.set_viewport_size({"width": 1500, "height": min(h + 200, 6500)}); pg.wait_for_timeout(1200)
    pg.screenshot(path=f"{OUT}/gsim_after.png")
    pg.set_viewport_size({"width": 1500, "height": 950})
    # RATIO compare, HIST interaction
    pg.evaluate("APP.open('RATIO')"); pg.wait_for_timeout(2500); pg.fill("#raCmp", "MSFT, GOOGL"); pg.click("#raCmpBtn"); pg.wait_for_timeout(3500); print("ratio cmp:", pg.evaluate("!!document.querySelector('#raCmpOut table')"))
    pg.evaluate("APP.open('HIST')"); pg.wait_for_timeout(3500)
    pg.click("#hiCats button[data-c='War']"); pg.wait_for_timeout(300); pg.click(".hcmp >> nth=0"); pg.click(".hcmp >> nth=1"); pg.click(".hcmp >> nth=2"); pg.wait_for_timeout(800)
    print("hist compare canvas:", pg.evaluate("!!document.querySelector('#hiCmpC')"))
    # CALC
    pg.evaluate("APP.open('CALC')"); pg.wait_for_timeout(1200); print("calc tvm:", pg.inner_text("#tOut")[:80].replace("\n", " "), "| loan:", pg.inner_text("#lOut")[:80].replace("\n", " "))
    # phone width
    pg.set_viewport_size({"width": 390, "height": 800})
    for c in ["GSIM", "HIST", "FA", "MENU"]:
        pg.evaluate("c=>APP.open(c)", c); pg.wait_for_timeout(2500)
        ov = pg.evaluate("document.documentElement.scrollWidth > innerWidth + 2 || document.querySelector('#screen').scrollWidth > document.querySelector('#screen').clientWidth + 2")
        print("phone", c, "horizontal overflow:", ov)
        pg.screenshot(path=f"{OUT}/phone_{c}.png")
    b.close()
print("ERRORS", len(errs)); [print(e) for e in errs[:20]]
