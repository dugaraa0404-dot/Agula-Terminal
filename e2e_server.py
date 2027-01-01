"""Run the real Agula server with synthetic market data (no network) for browser tests.
usage: python tests/e2e_server.py PORT"""
import sys, os, pathlib, hashlib
import numpy as np
import pandas as pd

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
os.environ.setdefault("AGULA_DATA_DIR", "/tmp/agula_e2e_data")
import agula_server as S  # noqa: E402

BASE = {"^GSPC": 5800, "^NDX": 20500, "^VIX": 18, "^TNX": 4.3, "^IRX": 4.5, "^FVX": 4.1, "^TYX": 4.7, "DX-Y.NYB": 104, "GC=F": 2650, "CL=F": 72, "BZ=F": 76, "HG=F": 4.2, "NG=F": 3.1, "BTC-USD": 95000, "EURUSD=X": 1.06, "JPY=X": 152, "ZQ=F": 96.25, "ZT=F": 104.2, "ZF=F": 108.6, "ZN=F": 111.4, "ZB=F": 116.5, "UB=F": 120.3}
START = {"^VIX": "1990-01-02", "GC=F": "2000-08-30", "CL=F": "2000-08-23", "BZ=F": "2007-07-30", "BTC-USD": "2014-09-17", "^NDX": "1985-10-01", "^TNX": "1962-01-02", "DX-Y.NYB": "1971-01-04", "^GSPC": "1950-01-03"}
VOL = {"ZQ=F": 0.00002, "ZT=F": 0.001, "ZF=F": 0.003, "ZN=F": 0.004, "ZB=F": 0.007, "UB=F": 0.009, "^VIX": 0.06, "^TNX": 0.02, "BTC-USD": 0.035, "CL=F": 0.022, "GC=F": 0.01}


import re as _re
CONTRACT = _re.compile(r"^([A-Z0-9]{1,4}?)([FGHJKMNQUVXZ])(\d\d)\.[A-Z]{3}$")
SLOPE = {"ZQ": 0.0007, "ZT": -0.0005, "ZF": -0.0008, "ZB": -0.001, "UB": -0.001, "CL": -0.008, "BZ": -0.007, "NG": 0.02, "GC": 0.004, "SI": 0.005, "HG": 0.002, "ZC": 0.012, "ZW": 0.015, "ZS": -0.004, "ES": 0.003, "NQ": 0.003, "ZN": -0.002, "6E": 0.002, "BTC": 0.008, "ETH": 0.008, "RB": -0.01, "HO": -0.006, "PL": 0.003}


def contract_series(sym):
    """A contract month priced off its root's continuous series with a fixed curve slope, so curves and spreads look plausible."""
    m = CONTRACT.match(sym)
    root, code, yy = m.group(1), m.group(2), int(m.group(3))
    mi = (2000 + yy) * 12 + "FGHJKMNQUVXZ".index(code)
    t = pd.Timestamp.today(); k = mi - (t.year * 12 + t.month - 1)
    base = series(root + "=F")
    rng = np.random.default_rng(mi)
    wobble = np.cumsum(rng.normal(0, 0.0015, len(base))); wobble -= wobble[-1]
    f = np.exp(SLOPE.get(root, 0.003) * k + wobble * (1 + 0.2 * k))
    return base.mul(f, axis=0)


def series(sym, start=None, end=None, freq="B"):
    if CONTRACT.match(sym):
        return contract_series(sym)
    seed = int(hashlib.md5(sym.encode()).hexdigest()[:8], 16)
    rng = np.random.default_rng(seed)
    idx = pd.bdate_range(START.get(sym, "1990-01-02"), pd.Timestamp.today().normalize(), freq=freq)
    n = len(idx)
    r = rng.normal(0.0003, VOL.get(sym, 0.012), n)
    base = BASE.get(sym, 50 + seed % 300)
    px = base * np.exp(np.cumsum(r) - np.cumsum(r)[-1])
    df = pd.DataFrame({"Open": px * (1 + rng.normal(0, 0.002, n)), "High": px * 1.006, "Low": px * 0.994, "Close": px, "Volume": rng.integers(1e6, 5e7, n).astype(float)}, index=idx)
    return df


def clip(df, period, interval):
    if interval in ("1m", "5m", "1h"):
        return df.tail({"1m": 390, "5m": 600, "1h": 800}[interval])
    days = {"5d": 5, "10d": 10, "1mo": 22, "3mo": 63, "6mo": 126, "5y": 1260, "10y": 2600, "1y": 252}.get(period)
    out = df if period == "max" else df.tail(days or 252)
    if interval == "1wk":
        out = out.resample("W").agg({"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}).dropna()
    if interval == "1mo":
        out = out.resample("MS").agg({"Open": "first", "High": "max", "Low": "min", "Close": "last", "Volume": "sum"}).dropna()
    return out


def fake_download(syms, period="1y", interval="1d", **kw):
    syms = [syms] if isinstance(syms, str) else list(syms)
    if interval == "1m":
        raise RuntimeError("no intraday in the test harness")
    parts = {s: clip(series(s), period, interval) for s in syms}
    return pd.concat(parts, axis=1) if len(parts) > 1 else list(parts.values())[0]


Q = [pd.Timestamp(d) for d in ("2021-12-31", "2022-12-31", "2023-12-31", "2024-12-31", "2025-12-31")]
def fr(rows):
    return pd.DataFrame({c: {k: v[i] for k, v in rows.items()} for i, c in enumerate(Q)})
INCOME = fr({"Total Revenue": [200e9, 230e9, 260e9, 280e9, 310e9], "Cost Of Revenue": [120e9, 135e9, 150e9, 160e9, 175e9], "Gross Profit": [80e9, 95e9, 110e9, 120e9, 135e9], "Operating Income": [40e9, 48e9, 56e9, 61e9, 70e9], "Net Income": [30e9, 36e9, 42e9, 47e9, 54e9], "EBITDA": [50e9, 58e9, 66e9, 72e9, 82e9], "EBIT": [41e9, 49e9, 57e9, 62e9, 71e9], "Interest Expense": [2e9, 2e9, 2.2e9, 2.4e9, 2.5e9], "Tax Provision": [6e9, 7e9, 8e9, 9e9, 10e9], "Pretax Income": [36e9, 43e9, 50e9, 56e9, 64e9], "Diluted EPS": [3.0, 3.6, 4.3, 4.9, 5.7], "Diluted Average Shares": [10e9, 10e9, 9.8e9, 9.6e9, 9.5e9]})
BAL = fr({"Total Assets": [400e9, 430e9, 450e9, 470e9, 500e9], "Current Assets": [120e9, 130e9, 140e9, 150e9, 160e9], "Current Liabilities": [80e9, 85e9, 90e9, 95e9, 100e9], "Total Liabilities Net Minority Interest": [250e9, 260e9, 265e9, 270e9, 280e9], "Stockholders Equity": [150e9, 170e9, 185e9, 200e9, 220e9], "Total Debt": [90e9, 92e9, 90e9, 88e9, 85e9], "Net Debt": [60e9, 58e9, 52e9, 46e9, 40e9], "Retained Earnings": [90e9, 105e9, 125e9, 145e9, 170e9], "Cash And Cash Equivalents": [30e9, 34e9, 38e9, 42e9, 45e9], "Receivables": [25e9, 27e9, 29e9, 30e9, 33e9], "Inventory": [15e9, 17e9, 18e9, 19e9, 21e9], "Accounts Payable": [30e9, 33e9, 35e9, 36e9, 40e9], "Ordinary Shares Number": [10e9, 10e9, 9.8e9, 9.6e9, 9.5e9]})
CF = fr({"Operating Cash Flow": [40e9, 46e9, 54e9, 60e9, 68e9], "Free Cash Flow": [30e9, 35e9, 42e9, 47e9, 54e9], "Capital Expenditure": [-10e9, -11e9, -12e9, -13e9, -14e9], "Repurchase Of Capital Stock": [-12e9, -14e9, -15e9, -16e9, -17e9], "Cash Dividends Paid": [-6e9, -7e9, -7.5e9, -8e9, -8.5e9], "End Cash Position": [30e9, 34e9, 38e9, 42e9, 45e9]})


class FakeTicker:
    def __init__(self, sym):
        self.sym = sym
        self.financials = self.quarterly_financials = INCOME
        self.balance_sheet = self.quarterly_balance_sheet = BAL
        self.cashflow = self.quarterly_cashflow = CF
        self.dividends = pd.Series([0.2 + 0.01 * i for i in range(28)], index=pd.date_range("2019-03-01", periods=28, freq="QS"))
        self.splits = pd.Series([4.0], index=pd.to_datetime(["2020-08-31"]))
        self.institutional_holders = pd.DataFrame({"Date Reported": [pd.Timestamp("2025-09-30")] * 3, "Holder": ["Vanguard Group", "BlackRock", "State Street"], "pctHeld": [0.09, 0.07, 0.04], "Shares": [1.4e9, 1.1e9, 0.6e9], "Value": [3e11, 2.4e11, 1.3e11], "pctChange": [0.01, -0.005, 0.0]})
        self.mutualfund_holders = pd.DataFrame()
        self.insider_transactions = pd.DataFrame({"Shares": [1e5, 2e4], "Value": [2e7, 3e6], "Text": ["Sale at price 200 per share", "Purchase at price 150"], "Insider": ["A. Exec", "B. Director"], "Position": ["CEO", "Director"], "Start Date": [pd.Timestamp("2025-10-01"), pd.Timestamp("2025-09-15")], "Ownership": ["D", "D"]})
        self.insider_roster_holders = pd.DataFrame()
        self.major_holders = pd.DataFrame({"Value": [0.02, 0.62]}, index=["insidersPercentHeld", "institutionsPercentHeld"])
        self.info = {"currency": "USD", "longName": sym + " Corp", "shortName": sym, "marketCap": 3.2e12, "trailingPE": 28.1, "sector": "Technology", "industry": "Software", "quoteType": "EQUITY"}

    def history(self, period="max", interval="1d", auto_adjust=True, **kw):
        return clip(series(self.sym), period, interval)


S.yf.Ticker = FakeTicker
S.yf.download = fake_download
S.get_info = lambda sym: {"currency": "USD", "longName": sym + " Corp", "sector": "Technology", "industry": "Software", "marketCap": 3.2e12, "trailingPE": 28.1, "enterpriseToEbitda": 20.0, "priceToBook": 9.1, "beta": 1.1, "dividendRate": 1.0, "currentPrice": 200.0}
WB = {"NY.GDP.MKTP.CD": 2e10, "NY.GDP.MKTP.KD.ZG": 5.0, "NY.GDP.PCAP.CD": 5000, "SP.POP.TOTL": 3.4e6, "FP.CPI.TOTL.ZG": 8.0, "SL.UEM.TOTL.ZS": 6.0, "GC.DOD.TOTL.GD.ZS": 50, "FI.RES.TOTL.CD": 4e9, "NE.TRD.GNFS.ZS": 120, "EG.IMP.CONS.ZS": 30, "TM.VAL.FUEL.ZS.UN": 15, "TX.VAL.MMTL.ZS.UN": 60, "BN.CAB.XOKA.GD.ZS": -6}


class R:
    def __init__(self, ind):
        self.ind = ind
    def json(self):
        v = WB.get(self.ind, 10.0)
        return [{"page": 1}, [{"countryiso3code": "MNG", "country": {"value": "Mongolia"}, "date": str(y), "value": v * (1 + 0.03 * (y - 2023)) * (1 + (y % 3) * 0.05)} for y in range(1995, 2024)]]
_orig = S.http_get
def cot_rows(code, n=170):
    rng = np.random.default_rng(int(hashlib.md5(code.encode()).hexdigest()[:8], 16))
    end = pd.Timestamp.today().normalize(); end -= pd.Timedelta(days=(end.weekday() - 1) % 7)     # last Tuesday
    oi = 400000 * np.exp(np.cumsum(rng.normal(0, 0.02, n))); net = np.cumsum(rng.normal(0, 0.03, n)); net = 0.25 * net / (np.abs(net).max() or 1)
    out = []
    for i in range(n):
        d = (end - pd.Timedelta(weeks=n - 1 - i)).strftime("%Y-%m-%dT00:00:00.000")
        L = oi[i] * (0.30 + net[i] / 2); Sh = oi[i] * (0.30 - net[i] / 2)
        out.append({"report_date_as_yyyy_mm_dd": d, "market_and_exchange_names": "TEST MARKET - EXCHANGE", "open_interest_all": str(int(oi[i])),
                    "noncomm_positions_long_all": str(int(L)), "noncomm_positions_short_all": str(int(Sh)), "noncomm_postions_spread_all": str(int(oi[i] * 0.1)),
                    "comm_positions_long_all": str(int(oi[i] * (0.45 - net[i] / 2))), "comm_positions_short_all": str(int(oi[i] * (0.45 + net[i] / 2))),
                    "nonrept_positions_long_all": str(int(oi[i] * 0.15)), "nonrept_positions_short_all": str(int(oi[i] * 0.15))})
    return out[::-1]


class J:
    def __init__(self, data):
        self.data = data
    def json(self):
        return self.data


def fake_http(url, *a, **k):
    if "publicreporting.cftc.gov" in url:
        where = (k.get("params") or {}).get("$where", "")
        return J(cot_rows(where.split("'")[1] if "'" in where else "x"))
    if "api.worldbank.org" in url:
        return R(url.split("/indicator/")[1].split("?")[0])
    return _orig(url, *a, **k)
S.http_get = fake_http


# FRED: synthetic but plausible daily/monthly series (curve tenors, spreads, breakevens, sovereign yields)
FRED_LEVEL = {"DGS1MO": 4.3, "DGS3MO": 4.2, "DGS6MO": 4.1, "DGS1": 3.9, "DGS2": 3.6, "DGS3": 3.6, "DGS5": 3.75, "DGS7": 3.95, "DGS10": 4.15, "DGS20": 4.6, "DGS30": 4.7,
              "T10Y3M": -0.05, "T10Y2Y": 0.55, "DFII5": 1.4, "DFII10": 1.85, "T5YIE": 2.35, "T10YIE": 2.3, "T5YIFR": 2.25, "THREEFYTP10": 0.55, "DFEDTARU": 4.0, "DFEDTARL": 3.75, "EFFR": 3.83, "SOFR": 3.95,
              "BAMLC0A0CM": 0.85, "BAMLC0A1CAAA": 0.4, "BAMLC0A2CAA": 0.55, "BAMLC0A3CA": 0.75, "BAMLC0A4CBBB": 1.05, "BAMLH0A0HYM2": 3.0, "BAMLH0A1HYBB": 1.9, "BAMLH0A2HYB": 3.0,
              "BAMLH0A3HYC": 8.5, "BAMLEMCBPIOAS": 1.9, "BAMLHE00EHYIOAS": 3.1, "BAMLC0A0CMEY": 4.9, "BAMLH0A0HYM2EY": 6.8}
SOV_LEVEL = {"US": 4.2, "CA": 3.2, "MX": 9.4, "DE": 2.6, "FR": 3.4, "IT": 3.5, "ES": 3.2, "PT": 3.0, "GR": 3.3, "NL": 2.8, "IE": 2.9, "GB": 4.5, "CH": 0.3, "SE": 2.5, "NO": 3.9,
             "PL": 5.4, "JP": 1.6, "KR": 2.9, "AU": 4.3, "NZ": 4.5, "ZA": 10.2}


def fake_fred(sid, start=None):
    rng = np.random.default_rng(int(hashlib.md5(sid.encode()).hexdigest()[:8], 16))
    if sid.startswith("IRLTLT01"):
        lvl, idx = SOV_LEVEL.get(sid[8:10], 3.0), pd.date_range(end=pd.Timestamp.today().normalize() - pd.offsets.MonthBegin(2), periods=120, freq="MS")
        vol = 0.12
    else:
        lvl, idx, vol = FRED_LEVEL.get(sid, 3.0), pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=2500), 0.03 if sid.startswith("BAML") else 0.04
    walk = np.cumsum(rng.normal(0, vol * max(abs(lvl), 0.3) ** 0.5 / 3, len(idx))); walk -= walk[-1]
    vals = lvl + walk
    if sid.startswith("BAML"):
        vals = np.maximum(vals, lvl * 0.4)
    return [[d.strftime("%Y-%m-%d"), round(float(v), 4)] for d, v in zip(idx, vals)]
S.fred_series = fake_fred
S.fred_batch = lambda ids, start=None, timeout=25, cosd=None: (_ for _ in ()).throw(RuntimeError("offline"))
S.treasury_year = lambda year: (_ for _ in ()).throw(RuntimeError("offline"))
S.treasury_real_year = lambda year: (_ for _ in ()).throw(RuntimeError("offline"))
S.sovereign_fallback = lambda start: ({}, ["offline"])
S.fed_term_premium = lambda start: []
EXTRA_LEVEL = {"EA10AAA": 2.7, "EA10ALL": 3.3, "GB5": 4.1, "GB10": 4.5, "JP2": 1.0, "JP10": 1.7, "JP30": 3.2}
def _fake_extra(start):
    out = {k: fake_fred(k) for k in EXTRA_LEVEL}
    for k, lvl in EXTRA_LEVEL.items():
        sh = lvl - out[k][-1][1]; out[k] = [[d, round(v + sh, 4)] for d, v in out[k]]
    aaa = dict(map(tuple, out["EA10AAA"])); out["EA10SPR"] = [[d, round(v - aaa[d], 4)] for d, v in out["EA10ALL"] if d in aaa]
    m = pd.date_range(end=pd.Timestamp.today().normalize() - pd.offsets.MonthBegin(2), periods=240, freq="MS")
    out["GZSPREAD"] = [[d.strftime("%Y-%m-%d"), round(1.6 + 0.5 * np.sin(i / 20), 4)] for i, d in enumerate(m)]
    out["EBP"] = [[d.strftime("%Y-%m-%d"), round(-0.1 + 0.4 * np.sin(i / 15), 4)] for i, d in enumerate(m)]
    out["EBPPROB"] = [[d.strftime("%Y-%m-%d"), round(15 + 10 * np.sin(i / 15), 2)] for i, d in enumerate(m)]
    return out
S.EXTRA_LOADERS = [("synthetic extras", _fake_extra)]
if os.environ.get("E2E_NO_FRED"):                     # simulate a host that can't reach FRED: ICE spreads missing
    S.fred_series = lambda sid, start=None: (_ for _ in ()).throw(RuntimeError("offline"))
    S.bond_fallback_series = lambda years=5: ({k: fake_fred(k) for k in ("DGS3MO", "DGS2", "DGS10", "DGS30", "T10Y2Y", "T10Y3M", "DFII5", "DFII10", "T5YIE", "T10YIE")}, [])
    S.sovereign_fallback = lambda start: ({c: (fake_fred(f"IRLTLT01{c}M156N"), "ECB" if c in S.ECB_AREAS else "OECD") for c in SOV_LEVEL if c != "US"}, [])
S.nyfed_rates = lambda days=0: {"EFFR": fake_fred("EFFR"), "SOFR": fake_fred("SOFR"), "DFEDTARL": fake_fred("DFEDTARL"), "DFEDTARU": fake_fred("DFEDTARU")}


import time as _t
def fake_jget(url, params=None, timeout=8):
    now = int(_t.time() * 1000)
    if url.endswith("/premiumIndex") and "fapi" in url:
        return {"markPrice": "95120.5", "indexPrice": "95080.1", "lastFundingRate": "0.00012", "nextFundingTime": now + 3600e3}
    if url.endswith("/fundingRate"):
        return [{"fundingTime": now - (90 - i) * 28800000, "fundingRate": str(0.0001 + 0.00005 * np.sin(i / 7))} for i in range(90)]
    if url.endswith("/openInterest"):
        return {"openInterest": "81234.5"}
    if "openInterestHist" in url:
        return [{"timestamp": now - (30 - i) * 864e5, "sumOpenInterestValue": str(7.2e9 + i * 3e7)} for i in range(30)]
    if "LongShortAccountRatio" in url:
        return [{"timestamp": now - (30 - i) * 864e5, "longShortRatio": str(1.6 + 0.1 * np.sin(i))} for i in range(30)]
    if "dapi" in url:
        return [{"symbol": "BTCUSD_PERP", "markPrice": "95100", "indexPrice": "95080"}, {"symbol": "BTCUSD_261225", "markPrice": "96200", "indexPrice": "95080"}, {"symbol": "BTCUSD_270326", "markPrice": "97900", "indexPrice": "95080"}]
    raise RuntimeError("unmocked " + url)
S._jget = fake_jget
_HEADS = ["Houthi drones target tanker in the Red Sea", "Shipping lines reroute around Cape of Good Hope after Red Sea attacks", "US and China trade talks stall as new tariffs loom on chips",
          "Iran warns over Strait of Hormuz as tanker seized", "Taiwan reports Chinese military drills near the Taiwan Strait", "OPEC+ agrees output hike, oil slides", "North Korea fires ballistic missile", "Ceasefire talks resume in Gaza"]
_HEADS += ["Houthi missile hits container ship in Red Sea", "Red Sea attacks: insurers raise war-risk premiums", "Suez Canal traffic falls after new Houthi strike"]
# a story no scenario covers, from three outlets: GSIM should list it under "new stories"
_EMERGING = [("Venezuela moves troops toward Guyana border", "Wire A"), ("Guyana says Venezuela military buildup threatens oil fields", "Wire B"), ("Venezuela Guyana tension rattles Exxon oil project", "Wire C")]
def fake_news(q, n=20):
    now = int(_t.time() * 1000)
    out = [{"title": h, "url": "https://example.com/" + str(i), "site": "Wire " + "ABC"[i % 3], "ts": now - (i % 4) * 1800e3} for i, h in enumerate(_HEADS) if any(w.lower() in h.lower() for w in q.replace('"', "").split()[:3])][:n] or [{"title": _HEADS[0], "url": "https://example.com/x", "site": "Example Wire", "ts": now}]
    return out + [{"title": t, "url": "https://example.com/em" + str(i), "site": s, "ts": now - (i + 1) * 3600e3} for i, (t, s) in enumerate(_EMERGING)]
S.google_news = fake_news
# a week of quieter archived headlines, so the 7-day heat chart and the 6-hour jump alert have something to compare with
_now = int(_t.time() * 1000)
S.radar_archive_add([{"title": f"Red Sea shipping update {k}: convoy passes", "url": f"https://example.com/old{k}", "site": "Wire A", "ts": _now - (12 + 10 * k) * 3600_000, "q": "redsea"} for k in range(14)]
                    + [{"title": f"Taiwan Strait drills continue day {k}", "url": f"https://example.com/tw{k}", "site": "Wire B", "ts": _now - (8 + 7 * k) * 3600_000, "q": "taiwan"} for k in range(20)], _now)

# SOVR: synthetic monthly 10-year yields with crisis-shaped spread bumps
def fake_sov_longrun():
    rng = np.random.default_rng(42)
    months = pd.period_range("1990-01", pd.Timestamp.today().strftime("%Y-%m"), freq="M")
    n = len(months); t = np.arange(n)
    core = 8.5 - 8.0 * t / n + np.cumsum(rng.normal(0, 0.12, n)) * 0.6
    core = core - core[-1] + 2.6
    bumps = {"GR": [("2010-01", 30, 2500), ("2015-06", 4, 900)], "IT": [("2011-06", 8, 450), ("2018-05", 6, 180)], "ES": [("2011-06", 14, 480)], "PT": [("2010-10", 18, 1100)],
             "IE": [("2010-09", 12, 800)], "FR": [("2011-09", 4, 120), ("2024-06", 14, 45)], "GB": [("2022-09", 2, 90)], "JP": [("2025-05", 14, 100)]}
    base = {"FR": 40, "IT": 150, "ES": 110, "PT": 150, "GR": 250, "NL": 20, "BE": 50, "AT": 30, "IE": 80, "FI": 25, "PL": 300, "HU": 450, "CZ": 150, "RO": 450, "SE": 20, "DK": 10,
            "GB": 150, "US": 170, "JP": -150, "CA": 100, "AU": 180, "NZ": 200, "CH": -180, "NO": 120, "KR": 150, "MX": 650, "ZA": 800, "TR": 1800, "IS": 450, "IL": 250, "CL": 330, "CO": 700}
    out = {"DE": [[str(m), round(float(v), 3)] for m, v in zip(months, core)]}
    for c, b in base.items():
        spr = b + np.cumsum(rng.normal(0, 6, n)) * 0.5
        for start, dur, size in bumps.get(c, []):
            i0 = months.get_loc(pd.Period(start, "M"))
            for k in range(i0, n):
                x = k - i0
                spr[k] += size * (x / dur if x < dur else np.exp(-(x - dur) / 18))
        y = core + spr / 100
        out[c] = [[str(m), round(float(v), 3)] for m, v in zip(months, y)]
    return {"asOf": "2027-01-01T00:00:00+00:00", "series": out, "src": {c: ("ECB" if c in S.SOV_LR_EU else "OECD") for c in out}, "errors": []}
S.get_sovereign_longrun = fake_sov_longrun


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(S.app, host="127.0.0.1", port=int(sys.argv[1]), log_level="warning")
