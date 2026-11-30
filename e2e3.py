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
    def shot(name, full=False):
        if full:
            h = pg.evaluate("document.querySelector('#screen').scrollHeight"); pg.set_viewport_size({"width": 1500, "height": min(h + 200, 7000)}); pg.wait_for_timeout(1200)
        pg.screenshot(path=f"{OUT}/{name}.png")
        if full: pg.set_viewport_size({"width": 1500, "height": 950})
    def txt(sel, n=200):
        try: return pg.inner_text(sel)[:n].replace("\n", " | ")
        except Exception as e: return "ERR " + str(e)[:80]
    # DESK committee on AAPL
    pg.fill("#cmd", "AAPL DESK"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(9000)
    print("DESK:", txt("#screen", 400)); shot("desk_committee", True)
    for tab in ["journal", "paper"]:
        pg.click(f"#dkTabs button[data-t='{tab}']"); pg.wait_for_timeout(2500); print("DESK", tab, ":", txt("#dkBody", 200))
    shot("desk_paper")
    pg.click("#dkTabs button[data-t='committee']"); pg.wait_for_timeout(6000)
    # BOT alias
    pg.fill("#cmd", "BOT"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(1500); print("BOT ->", pg.evaluate("APP.state.screen"))
    # DRV
    pg.fill("#cmd", "SPY DRV"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(5000); print("DRV:", txt("#screen", 300)); shot("drv", True)
    # FUT tabs
    pg.fill("#cmd", "FUT"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(4000); shot("fut_curve")
    for t in ["carry", "hedge", "specs", "perps"]:
        pg.click(f"#fTab button[data-t='{t}']"); pg.wait_for_timeout(3500); print("FUT", t, ":", txt("#fBody", 160))
    pg.fill("#cmd", "BTC FUT"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(4000); shot("fut_perps", True)
    # RISK, LAB, CRX
    pg.fill("#cmd", "NVDA RISK"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(5000); print("RISK:", txt("#screen", 250)); shot("risk", True)
    pg.fill("#cmd", "NVDA LAB"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(8000); print("LAB:", txt("#screen", 250)); shot("lab", True)
    pg.fill("#cmd", "ETH CRX"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(5000); print("CRX:", txt("#screen", 250)); shot("crx", True)
    # GSIM radar interactions
    pg.fill("#cmd", "GSIM"); pg.press("#cmd", "Enter"); pg.wait_for_timeout(4000)
    print("RADAR:", txt("#gsRad", 300))
    pg.click("[data-rsc='redsea']"); pg.wait_for_timeout(2000); pg.click("#gsUseSev"); pg.wait_for_timeout(1500)
    print("sev after news:", pg.evaluate("document.querySelector('#gsv_sev').textContent"))
    pg.click("#gsTilt"); pg.wait_for_timeout(500); pg.click("#gsTilt"); pg.wait_for_timeout(800)
    shot("gsim", True)
    # function key bar, menu
    print("FKEYS:", pg.evaluate("[...document.querySelectorAll('#fkeys button')].map(b=>b.textContent).join(' ')"))
    pg.click("#menubar .mb[data-i='3']"); pg.wait_for_timeout(300); shot("menu_trading")
    b.close()
print("ERRORS", len(errs)); [print(e) for e in errs[:25]]
