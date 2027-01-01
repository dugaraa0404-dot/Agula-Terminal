"""Server endpoint tests with fake data providers (no network)."""
import time
import sys, os, pathlib
import numpy as np
import pandas as pd
import pytest

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
os.environ.setdefault("AGULA_DATA_DIR", "/tmp/agula_test_data")
import agula_server as S  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
REAL_FED_TP, REAL_SOV_FB, REAL_EXTRA = S.fed_term_premium, S.sovereign_fallback, list(S.EXTRA_LOADERS)


def _frame(rows, cols):
    return pd.DataFrame(rows, index=list(rows.keys()), columns=cols) if False else pd.DataFrame({c: {k: v[i] for k, v in rows.items()} for i, c in enumerate(cols)})


Q = [pd.Timestamp(d) for d in ("2024-12-31", "2025-03-31", "2025-06-30", "2025-09-30", "2025-12-31")]
INCOME = _frame({"Total Revenue": [100, 110, 120, 130, 140], "Net Income": [10, 11, 12, 13, 14], "Diluted EPS": [1.0, 1.1, 1.2, 1.3, 1.4], "Diluted Average Shares": [10] * 5, "Gross Profit": [40, 44, 48, 52, 56]}, Q)
BAL = _frame({"Total Assets": [500, 510, 520, 530, 540], "Stockholders Equity": [200, 205, 210, 215, 220]}, Q)
CF = _frame({"Operating Cash Flow": [15, 16, 17, 18, 19], "Free Cash Flow": [10, 11, 12, 13, 14], "End Cash Position": [50, 52, 54, 56, 58]}, Q)


class FakeTicker:
    def __init__(self, sym):
        self.sym = sym
        self.financials = INCOME
        self.quarterly_financials = INCOME
        self.balance_sheet = BAL
        self.quarterly_balance_sheet = BAL
        self.cashflow = CF
        self.quarterly_cashflow = CF
        idx = pd.bdate_range("2019-01-01", "2025-12-31")
        px = 100 * np.exp(np.cumsum(np.random.default_rng(1).normal(0, 0.01, len(idx))))
        self._hist = pd.DataFrame({"Close": px}, index=idx)
        self.dividends = pd.Series([0.2, 0.22], index=pd.to_datetime(["2025-02-01", "2025-08-01"]))
        self.splits = pd.Series([], dtype=float)
        self.institutional_holders = pd.DataFrame({"Date Reported": [pd.Timestamp("2025-09-30")], "Holder": ["Big Fund"], "pctHeld": [0.08], "Shares": [1000], "Value": [123456.0], "pctChange": [0.01]})
        self.mutualfund_holders = pd.DataFrame()
        self.insider_transactions = pd.DataFrame({"Shares": [100], "Value": [np.nan], "Text": ["Sale"], "Insider": ["Jane"], "Position": ["CEO"], "Start Date": [pd.Timestamp("2025-10-01")], "Ownership": ["D"]})
        self.insider_roster_holders = pd.DataFrame()
        self.major_holders = pd.DataFrame({"Value": [0.01, 0.6]}, index=["insidersPercentHeld", "institutionsPercentHeld"])

    def history(self, period="max", interval="1d", auto_adjust=True):
        return self._hist


@pytest.fixture(autouse=True)
def fake(monkeypatch):
    monkeypatch.setattr(S.yf, "Ticker", FakeTicker)
    monkeypatch.setattr(S, "get_info", lambda sym: {"currency": "USD", "longName": "Fake Co", "dividendRate": 0.84})
    S.CACHE.clear() if hasattr(S, "CACHE") else None
    yield


@pytest.fixture
def client():
    return TestClient(S.app)


def test_statements_annual(client):
    r = client.get("/api/statements", params={"symbol": "FAKE", "freq": "annual"})
    assert r.status_code == 200, r.text
    j = r.json()
    assert j["periods"][-1] == "2025-12-31"
    keys = {x["key"] for x in j["statements"]["income"]}
    assert {"rev", "ni", "gp", "epsd"} <= keys
    rev = next(x for x in j["statements"]["income"] if x["key"] == "rev")
    assert rev["values"][-1] == 140


def test_statements_quarterly_ttm(client):
    j = client.get("/api/statements", params={"symbol": "FAKE", "freq": "quarterly"}).json()
    assert j["ttm"]["rev"] == 110 + 120 + 130 + 140
    assert j["ttm"]["endcash"] == 58
    assert j["ttm"]["shd"] == 10


def test_statements_bad_freq(client):
    assert client.get("/api/statements", params={"symbol": "FAKE", "freq": "weekly"}).status_code == 400


def test_statements_empty_404(client, monkeypatch):
    class Empty(FakeTicker):
        def __init__(self, s):
            super().__init__(s)
            for a in ("financials", "balance_sheet", "cashflow"):
                setattr(self, a, pd.DataFrame())
    monkeypatch.setattr(S.yf, "Ticker", Empty)
    assert client.get("/api/statements", params={"symbol": "SPY", "freq": "annual"}).status_code == 404


def test_event_study(client):
    r = client.get("/api/events/study", params={"symbols": "SPX1,^VIX", "dates": "2022-02-24,2020-03-11,1990-01-01,bad", "pre": 5, "post": 20})
    assert r.status_code == 200, r.text
    j = r.json()
    ev = j["results"]["2022-02-24"]["SPX1"]
    assert ev["base"] > 0 and len(ev["path"]) == 5 + 21
    assert ev["start"] == -5 and abs(ev["path"][5 - 0 + 0 - 0] if False else ev["path"][5]) < 30
    assert j["results"]["1990-01-01"]["SPX1"] is None          # before history starts
    assert "bad" not in j["results"]
    vix = j["results"]["2022-02-24"]["^VIX"]
    assert vix["level"] is True


def test_event_study_validation(client):
    assert client.get("/api/events/study", params={"symbols": "SPX1", "dates": "nope"}).status_code == 400


def test_country_parse():
    ok = [{"page": 1}, [{"countryiso3code": "MNG", "country": {"value": "Mongolia"}, "date": "2023", "value": 5.0}, {"countryiso3code": "MNG", "country": {"value": "Mongolia"}, "date": "2022", "value": None}, {"date": "2021", "value": 3.0}]]
    series, meta = S.wb_parse(ok)
    assert series == [(2021, 3.0), (2023, 5.0)] and meta["name"] == "Mongolia"
    with pytest.raises(S.SourceError):
        S.wb_parse([{"message": [{"id": "120", "key": "Invalid value", "value": "The provided parameter value is not valid"}]}])


def test_country_endpoint(client, monkeypatch):
    class R:
        def json(self):
            return [{"page": 1}, [{"countryiso3code": "MNG", "country": {"value": "Mongolia"}, "date": str(y), "value": float(y - 2000)} for y in range(2015, 2024)]]
    monkeypatch.setattr(S, "http_get", lambda *a, **k: R())
    j = client.get("/api/country", params={"code": "mng"}).json()
    assert j["name"] == "Mongolia" and len(j["indicators"]) == len(S.WB_INDICATORS)
    gdp = j["indicators"]["NY.GDP.MKTP.CD"]["series"]
    assert gdp[0][0] == 2015 and gdp[-1][0] == 2023
    assert client.get("/api/country", params={"code": "x1!"}).status_code == 400


def test_holders_and_dividends(client):
    h = client.get("/api/holders", params={"symbol": "FAKE"}).json()
    assert h["institutions"][0]["holder"] == "Big Fund" and h["institutions"][0]["pct"] == 0.08
    assert h["transactions"][0]["value"] is None and h["transactions"][0]["date"] == "2025-10-01"
    assert {m["label"] for m in h["major"]} >= {"Held by insiders", "Held by institutions"}
    d = client.get("/api/dividends", params={"symbol": "FAKE"}).json()
    assert len(d["dividends"]) == 2 and d["splits"] == [] and d["info"]["dividendRate"] == 0.84


def test_fut_contract_months():
    cs = S.fut_contracts("GC", today=S.date(2026, 11, 29), n=4)
    assert [c["code"] for c in cs] == ["Z26", "G27", "J27", "M27"] and cs[0]["sym"] == "GCZ26.CMX"
    assert [c["mi"] for c in cs] == sorted(c["mi"] for c in cs)
    cl = S.fut_contracts("CL", today=S.date(2026, 12, 3), n=3)
    assert [c["code"] for c in cl] == ["Z26", "F27", "G27"]


def test_futures_curve_endpoint(client, monkeypatch):
    def dl(syms, period="10d", interval="1d", **k):
        idx = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=60)
        frames = {}
        for i, s in enumerate(syms):
            f = pd.DataFrame({"Close": [70.0 + i + 0.01 * j for j in range(60)]}, index=idx)
            if i == 0:                      # an expiring front month: stopped trading 5 days before the others
                f = f.iloc[:-5]
            frames[s] = f
        return pd.concat(frames, axis=1)
    monkeypatch.setattr(S, "_download", dl)
    S._CACHE.clear()
    j = client.get("/api/futures/curve", params={"root": "cl"}).json()
    assert j["root"] == "CL" and len(j["contracts"]) == 12
    assert j["contracts"][0]["code"] != S.fut_contracts("CL", n=1)[0]["code"], "a contract that stopped trading days before the others is dropped"
    assert len(j["contracts"][0]["hist"]) == 60 and j["contracts"][1]["price"] > j["contracts"][0]["price"]
    assert client.get("/api/futures/curve", params={"root": "XX"}).status_code == 400
    assert len(client.get("/api/futures/roots").json()["roots"]) >= 15


def test_futures_scan(client, monkeypatch):
    def dl(syms, period="10d", interval="1d", **k):
        n = 250 if period == "1y" else 8
        idx = pd.bdate_range(end=pd.Timestamp.today().normalize(), periods=n)
        return pd.concat({s: pd.DataFrame({"Close": [50.0 + i + 0.1 * j for j in range(n)]}, index=idx) for i, s in enumerate(syms) if not s.startswith("ETH")}, axis=1)
    monkeypatch.setattr(S, "_download", dl)
    S._CACHE.clear()
    j = client.get("/api/futures/scan").json()
    cl = next(m for m in j["markets"] if m["root"] == "CL")
    assert cl["front"]["price"] and cl["next"]["price"] and cl["months"] >= 1 and len(cl["cont"]) == 250
    assert "ETH" in j["missing"]


def test_cot_parse_and_endpoint(client, monkeypatch):
    raw = [{"report_date_as_yyyy_mm_dd": f"2026-0{m}-0{d}T00:00:00.000", "market_and_exchange_names": "WTI-PHYSICAL - NEW YORK MERCANTILE EXCHANGE", "open_interest_all": "1000",
            "noncomm_positions_long_all": str(300 + m * 10 + d), "noncomm_positions_short_all": "200", "noncomm_postions_spread_all": "50",
            "comm_positions_long_all": "400", "comm_positions_short_all": "450", "nonrept_positions_long_all": "60", "nonrept_positions_short_all": "40"} for m in range(1, 4) for d in range(1, 5)]
    rows = S.cot_parse(raw + [{"report_date_as_yyyy_mm_dd": "bad"}])
    assert len(rows) == 12 and rows[0]["date"] < rows[-1]["date"] and rows[0]["ncSpread"] == 50
    class R:
        def json(self):
            return raw
    monkeypatch.setattr(S, "http_get", lambda *a, **k: R())
    S._CACHE.clear()
    j = client.get("/api/futures/cot", params={"root": "CL"}).json()
    assert j["code"] == "067651" and j["market"].startswith("WTI") and len(j["rows"]) == 12
    assert client.get("/api/futures/cot", params={"root": "XX"}).status_code == 400


def test_crypto_derivs_fallback(client, monkeypatch):
    def jget(url, params=None, timeout=8):
        if "binance" in url:
            raise S.SourceError("fapi.binance.com refused this server (HTTP 451)")
        if url.endswith("/tickers"):
            return {"result": {"list": [{"markPrice": "100", "indexPrice": "99.9", "fundingRate": "0.0001", "openInterest": "5000", "nextFundingTime": "0"}]}}
        if url.endswith("/funding/history"):
            return {"result": {"list": [{"fundingRateTimestamp": str(1700000000000 + i * 28800000), "fundingRate": "0.0001"} for i in range(5)]}}
        if url.endswith("/open-interest"):
            return {"result": {"list": [{"timestamp": "1700000000000", "openInterest": "4000"}]}}
        return {"result": {"list": [{"timestamp": "1700000000000", "buyRatio": "0.6", "sellRatio": "0.4"}]}}
    monkeypatch.setattr(S, "_jget", jget)
    j = client.get("/api/crypto/derivs", params={"symbol": "ZZZ-USD"}).json()
    assert j["source"].startswith("Bybit") and j["mark"] == 100 and len(j["fundingHist"]) == 5 and abs(j["lsRatio"][0][1] - 1.5) < 1e-9
    assert client.get("/api/crypto/derivs", params={"symbol": "AAPL"}).status_code == 400


def test_geo_radar(client, monkeypatch):
    calls = []
    def gn(q, n=20):
        calls.append(q)
        return [{"title": f"Headline about {q[:20]}", "url": "https://x", "site": "X", "ts": 1700000000000 + len(calls)}]
    monkeypatch.setattr(S, "google_news", gn)
    S._CACHE.clear()
    j = client.get("/api/geo/radar").json()
    assert len(calls) == len(S.RADAR_QUERIES) and len(j["items"]) == len(S.RADAR_QUERIES) and j["refresh"] == 600


def test_radar_archive_and_history(client, monkeypatch, tmp_path):
    monkeypatch.setattr(S, "RADAR_FILE", tmp_path / "radar.json")
    monkeypatch.setattr(S, "BOT_DIR", tmp_path)
    S._RADAR_ARCHIVE.clear(); S._RADAR_STATE["loaded"] = True
    now = int(S.time.time() * 1000)
    items = [{"title": "Houthi attack in Red Sea", "url": "u1", "site": "A", "ts": now - 3600_000, "q": "redsea"},
             {"title": "Houthi attack in Red Sea!", "url": "u1b", "site": "B", "ts": now - 3500_000, "q": "redsea"},   # same headline once normalised
             {"title": "Old story", "url": "u2", "site": "A", "ts": now - 40 * 86400_000, "q": "geo"},
             {"title": "No timestamp", "url": "u3", "site": "C", "ts": None, "q": "geo"}]
    assert S.radar_archive_add(items, now) == 2                  # the 40-day-old story is never stored
    assert S.radar_archive_add(items, now) == 0                  # nothing new the second time
    assert "Old story" not in {v["title"] for v in S._RADAR_ARCHIVE.values()}   # pruned: older than the keep window
    assert (tmp_path / "radar.json").exists()
    j = client.get("/api/geo/radar/history", params={"days": 7}).json()
    assert j["count"] == 2 and j["items"][0]["title"] == "Houthi attack in Red Sea" and j["items"][1]["first"] == now
    S._RADAR_ARCHIVE.clear(); S._RADAR_STATE["loaded"] = False
    assert len(S.radar_history(7)) == 2                          # reloaded from disk
    assert client.get("/api/geo/radar/history", params={"days": 99}).status_code == 422


@pytest.fixture(autouse=True)
def _no_external_bond_fallbacks(monkeypatch):
    """Bond tests must never reach the ECB, OECD or Fed sites; tests that need them patch these again."""
    monkeypatch.setattr(S, "sovereign_fallback", lambda start: ({}, []))
    monkeypatch.setattr(S, "fed_term_premium", lambda start: [])
    monkeypatch.setattr(S, "EXTRA_LOADERS", [])


def _bond_reset():
    S._FRED_DOWN["until"] = 0.0
    S._BOND.update(thread=None, series={}, sov={}, missing=[], errors=[], done=False, started=0.0, finished=0.0)


def test_bond_market_endpoint(client, monkeypatch):
    calls = []

    def fake_fred(sid, start=None):
        calls.append(sid)
        if sid == "BAMLH0A3HYC" or sid.startswith("IRLTLT01GR"):
            raise RuntimeError("down")             # a failing series is reported, not fatal
        return [[f"2024-{m:02d}-01", 3.0 + m / 10] for m in range(1, 13)]
    monkeypatch.setattr(S, "fred_series", fake_fred)
    monkeypatch.setattr(S, "fred_batch", lambda ids, start=None, timeout=25, cosd=None: (_ for _ in ()).throw(RuntimeError("batch down")))
    monkeypatch.setattr(S, "_ice_rescue", lambda ids, sink: [f"rescue {i}" for i in ids])
    monkeypatch.setattr(S, "bond_fallback_series", lambda years=5: ({}, []))
    monkeypatch.setattr(S, "_CACHE", {})
    _bond_reset()
    r = client.get("/api/bonds")
    assert r.status_code == 200
    j = r.json()
    for _ in range(40):                             # the loader runs in the background; poll like the screen does
        if not j["loading"]:
            break
        time.sleep(0.1)
        j = client.get("/api/bonds").json()
    assert j["loading"] is False
    assert "DGS10" in j["series"] and j["series"]["DGS10"]["label"] == "10-year Treasury"
    assert "DE" in j["sovereigns"] and j["sovereigns"]["DE"]["region"] == "Europe"
    assert "BAMLH0A3HYC" in j["missing"] and "IRLTLT01GRM156N" in j["missing"]
    assert "GR" not in j["sovereigns"]
    assert any("batch" in e for e in j["errors"])
    _bond_reset()


def test_bond_market_all_down_is_502(client, monkeypatch):
    monkeypatch.setattr(S, "fred_series", lambda sid, start=None: (_ for _ in ()).throw(RuntimeError("down")))
    monkeypatch.setattr(S, "fred_batch", lambda ids, start=None, timeout=25, cosd=None: (_ for _ in ()).throw(RuntimeError("blocked")))
    monkeypatch.setattr(S, "_ice_rescue", lambda ids, sink: [])
    monkeypatch.setattr(S, "bond_fallback_series", lambda years=5: ({}, ["US Treasury 2026: ConnectionError"]))
    monkeypatch.setattr(S, "_CACHE", {})
    monkeypatch.setattr(S, "_disk", lambda key: None)
    _bond_reset()
    r = client.get("/api/bonds")
    assert r.status_code == 502 and "diag/sources" in r.json()["detail"]
    _bond_reset()


def test_ice_series_use_fred_3y_window(client, monkeypatch):
    """FRED serves ICE BofA spreads for 3 years only: their batch must start inside that window,
    and a series still missing goes to the rescue path (no start date / official API)."""
    seen, rescued = [], []

    def fake_batch(ids, start=None, timeout=25, cosd=None):
        seen.append((tuple(ids), start, cosd))
        if any(i.startswith("BAML") for i in ids) and cosd != S.ICE_START():
            raise RuntimeError("cosd before ICE window")
        return {i: [["2026-01-02", 1.0]] for i in ids if i != "BAMLH0A3HYC"}
    monkeypatch.setattr(S, "fred_batch", fake_batch)
    monkeypatch.setattr(S, "fred_series", lambda sid, start=None: [])
    monkeypatch.setattr(S, "bond_fallback_series", lambda years=5: ({}, []))
    monkeypatch.setattr(S, "_ice_rescue", lambda ids, sink: (rescued.extend(ids), sink(ids[0], [["2026-01-02", 9.0]]), [])[2])
    monkeypatch.setattr(S, "_CACHE", {})
    _bond_reset()
    S._bond_kick(); S._BOND["thread"].join(10)
    j = client.get("/api/bonds").json()
    assert all(c == S.ICE_START() for ids, _, c in seen if any(i.startswith("BAML") for i in ids))
    assert all(c is None for ids, _, c in seen if not any(i.startswith("BAML") for i in ids))
    assert rescued == ["BAMLH0A3HYC"] and j["series"]["BAMLH0A3HYC"]["data"][-1][1] == 9.0
    assert "BAMLH0A0HYM2" in j["series"] and "DGS10" in j["series"]
    _bond_reset()


def test_fred_series_clamps_ice_start(monkeypatch):
    got = {}
    monkeypatch.setattr(S, "cached", lambda key, ttl, fn, persist=False: got.setdefault("key", key))
    S.fred_series("BAMLH0A0HYM2", "2015-01-01")
    assert got["key"] == f"fred:BAMLH0A0HYM2:{S.ICE_START()}"


def test_bonds_without_fred_use_treasury_and_nyfed(client, monkeypatch):
    """A host that cannot reach FRED still gets core rates: Treasury nominal/real curves and the NY Fed."""
    import requests as rq
    batches = []

    def dead(ids, start=None, timeout=25, cosd=None):
        batches.append(ids)
        raise rq.ConnectionError("blocked")
    monkeypatch.setattr(S, "fred_batch", dead)
    monkeypatch.setattr(S, "fred_series", lambda sid, start=None: (_ for _ in ()).throw(AssertionError("no per-series retries once FRED is down")))
    monkeypatch.setattr(S, "_disk", lambda key: None)
    monkeypatch.setattr(S, "treasury_year", lambda yr: {f"{yr}-03-02": {"3 Mo": 4.3, "2 Yr": 3.6, "5 Yr": 3.8, "10 Yr": 4.2, "30 Yr": 4.7}})
    monkeypatch.setattr(S, "treasury_real_year", lambda yr: {f"{yr}-03-02": {5.0: 1.4, 10.0: 1.9}})

    class R:
        def __init__(self, rows): self.rows = rows
        def json(self): return {"refRates": self.rows}
    def fake_get(url, params=None, **k):
        if "effr" in url:
            return R([{"effectiveDate": "2026-12-09", "percentRate": 3.64, "targetRateFrom": 3.50, "targetRateTo": 3.75}])
        return R([{"effectiveDate": "2026-12-09", "percentRate": 3.66}])
    monkeypatch.setattr(S, "http_get", fake_get)
    monkeypatch.setattr(S, "_CACHE", {})
    _bond_reset()
    S._bond_kick(); S._BOND["thread"].join(10)
    j = client.get("/api/bonds").json()
    sr = j["series"]
    assert sr["DGS10"]["src"] == "US Treasury par curve" and sr["DGS10"]["data"][-1][1] == 4.2
    assert abs(sr["T10YIE"]["data"][-1][1] - 2.3) < 1e-9 and abs(sr["T5YIFR"]["data"][-1][1] - 2.2) < 1e-9 and abs(sr["T10Y2Y"]["data"][-1][1] - 0.6) < 1e-9
    assert sr["DFEDTARL"]["data"][-1][1] == 3.5 and sr["SOFR"]["data"][-1][1] == 3.66
    assert j["fredDown"] is True and "New York Fed" in j["fallback"]
    assert len(batches) <= 3                                    # one failed round, then FRED is skipped
    monkeypatch.setattr(S, "get_futures_curve", lambda root: {"contracts": []})
    f = client.get("/api/bonds/fed").json()
    assert f["target"]["lo"] == 3.5 and f["target"]["hi"] == 3.75 and f["target"]["effr"] == 3.64
    _bond_reset()


def test_sdmx_csv_ecb_and_oecd_layouts():
    ecb = ("KEY,FREQ,REF_AREA,IR_TYPE,TIME_PERIOD,OBS_VALUE,OBS_STATUS\n"
           "IRS.M.DE.L.L40.CI.0000.EUR.N.Z,M,DE,L,2025-01,2.46,A\nIRS.M.DE.L.L40.CI.0000.EUR.N.Z,M,DE,L,2025-02,2.47,A\n"
           "IRS.M.IT.L.L40.CI.0000.EUR.N.Z,M,IT,L,2025-01,3.6,A\nIRS.M.IT.L.L40.CI.0000.EUR.N.Z,M,IT,L,2025-02,NaN,M\n")
    got = S._sdmx_csv(ecb)
    assert got == {"DE": [["2025-01-01", 2.46], ["2025-02-01", 2.47]], "IT": [["2025-01-01", 3.6]]}
    oecd = ("STRUCTURE;STRUCTURE_ID;ACTION;REF_AREA: Reference area;FREQ: Frequency;MEASURE: Measure;TIME_PERIOD: Time period;OBS_VALUE\n"
            "DATAFLOW;OECD.SDD.STES:DSD_STES@DF_FINMARK(4.0);I;JPN: Japan;M: Monthly;IRLT: Long-term interest rates;2025-03;1.52\n")
    assert S._sdmx_csv(oecd) == {"JPN": [["2025-03-01", 1.52]]}
    with pytest.raises(S.SourceError):
        S._sdmx_csv("a,b,c\n1,2,3\n")


def test_fed_term_premium_parser(monkeypatch):
    page = '<a href="/data/yield-curve-tables/feds200533_1.csv">CSV</a>'
    csvtxt = ('"Three-factor model, notes"\n"Series Description","TP1","TPY10","SVENY10"\n'
              '"01/02/2025","0.1","0.55","4.5"\n"12/10/2026","0.2","0.71","4.2"\n')
    urls = []
    class R:
        def __init__(self, t): self.text = t
    def fake(url, **k):
        urls.append(url)
        return R(page if url.endswith(".htm") else csvtxt)
    monkeypatch.setattr(S, "http_get", fake)
    monkeypatch.setattr(S, "_CACHE", {})
    monkeypatch.setattr(S, "_disk", lambda key: None)
    assert REAL_FED_TP("2026-01-01") == [["2026-12-10", 0.71]]
    assert urls[1] == "https://www.federalreserve.gov/data/yield-curve-tables/feds200533_1.csv"


def test_sovereign_fallback_ecb_then_oecd(monkeypatch):
    ecb = "KEY,REF_AREA,TIME_PERIOD,OBS_VALUE\nx,DE,2026-10,2.6\nx,IT,2026-10,3.4\n"
    oecd = "STRUCTURE,REF_AREA,TIME_PERIOD,OBS_VALUE\nD,JPN,2026-10,1.6\nD,GBR,2026-10,4.4\n"
    class R:
        def __init__(self, t): self.text = t
    monkeypatch.setattr(S, "http_get", lambda url, **k: R(ecb if "ecb" in url else oecd))
    monkeypatch.setattr(S, "_CACHE", {})
    monkeypatch.setattr(S, "_disk", lambda key: None)
    got, errs = REAL_SOV_FB("2016-01-01")
    assert got["DE"] == ([["2026-10-01", 2.6]], "ECB") and got["JP"] == ([["2026-10-01", 1.6]], "OECD") and got["GB"][1] == "OECD"
    assert errs == []


def test_sovereigns_without_fred(client, monkeypatch):
    import requests as rq
    monkeypatch.setattr(S, "fred_batch", lambda *a, **k: (_ for _ in ()).throw(rq.ConnectionError("blocked")))
    monkeypatch.setattr(S, "_disk", lambda key: None)
    monkeypatch.setattr(S, "_CACHE", {})
    monkeypatch.setattr(S, "bond_fallback_series", lambda years=5: ({"DGS10": [["2026-11-02", 4.0], ["2026-11-30", 4.2], ["2026-12-01", 4.1]]}, []))
    monkeypatch.setattr(S, "sovereign_fallback", lambda start: ({"DE": ([["2026-10-01", 2.6]], "ECB"), "JP": ([["2026-10-01", 1.6]], "OECD")}, []))
    monkeypatch.setattr(S, "fed_term_premium", lambda start: [["2026-12-10", 0.71]])
    _bond_reset()
    S._bond_kick(); S._BOND["thread"].join(10)
    j = client.get("/api/bonds").json()
    sv = j["sovereigns"]
    assert sv["DE"]["src"] == "ECB" and sv["JP"]["src"] == "OECD" and sv["JP"]["region"] == "Asia-Pacific"
    assert sv["US"]["series"] == [["2026-11-01", 4.1], ["2026-12-01", 4.1]]
    assert j["series"]["THREEFYTP10"]["data"][-1][1] == 0.71 and "ECB" in j["fallback"]
    _bond_reset()


class _R:
    def __init__(self, t): self.text = t


# Layouts below are trimmed copies of the live files (fetched 2026-12-11).
KW_CSV = ('"Data on the nominal term structure model from Kim and Wright 2005-33 FEDS paper."\n"All rates are in percentage points."\n'
          'Mnemonics,"",""\nTHREEFYTPxx00.B,,Term premium on an xx year zero coupon bond\n\n\n'
          'Date,THREEFF1000.B,THREEFFTP1000.B,THREEFY1000.B,THREEFYTP0900.B,THREEFYTP1000.B\n'
          '2026-12-03,5.66,0.9,4.4,0.61,0.6512\n2026-12-04,5.61,0.88,4.38,0.6,0.6401\n')
MOF_HIST = ('Interest Rate,,,,,,,,,,,,,,,(Unit : %)\nDate,1Y,2Y,3Y,4Y,5Y,6Y,7Y,8Y,9Y,10Y,15Y,20Y,25Y,30Y,40Y\n'
            '1974/9/24,10.327,9.362,8.83,8.515,8.348,8.29,8.24,8.121,8.127,-,-,-,-,-,-\n'
            '2026/11/30,1.685,1.804,1.85,1.988,2.087,2.177,2.294,2.429,2.566,2.71,3.289,3.612,3.925,3.944,4.053\n')
MOF_CUR = ('Interest Rate (December 2026),,,,,,,,,,,,,,,(Unit : %)\nDate,1Y,2Y,3Y,4Y,5Y,6Y,7Y,8Y,9Y,10Y,15Y,20Y,25Y,30Y,40Y\n'
           '2026/12/1,1.678,1.81,1.871,2.012,2.117,2.2,2.311,2.446,2.581,2.724,3.3,3.625,3.935,3.937,4.035\n,,,,,,,,,,,,,,,\n'
           '"  If you cannot download the latest csv data, please clear the browser cache and download again.",,,,,,,,,,,,,,,\n')
BOE_CSV = "DATE,IUDMNZC,IUDSNZC\n02 Nov 2026,5.1815,4.8059\n03 Nov 2026,5.2314,4.8493\n"
EBP_CSV = "date,gz_spread,ebp,est_prob\n2026-09-01,0.9268840791980548,-0.3833567205698455,0.09240043582440008\n2026-10-01,1.0045612268832755,-0.26533114775416333,0.11939321668604688\n"
ECB_YC_CSV = ("KEY,FREQ,REF_AREA,CURRENCY,PROVIDER_FM,INSTRUMENT_FM,PROVIDER_FM_ID,DATA_TYPE_FM,TIME_PERIOD,OBS_VALUE,OBS_STATUS\n"
              "YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,4F,G_N_A,SV_C_YM,SR_10Y,2026-12-08,3.21,A\n"
              "YC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,U2,EUR,4F,G_N_A,SV_C_YM,SR_10Y,2026-12-09,3.23020209,A\n"
              "YC.B.U2.EUR.4F.G_N_C.SV_C_YM.SR_10Y,B,U2,EUR,4F,G_N_C,SV_C_YM,SR_10Y,2026-12-09,3.79991306,A\n")


def _fake_get(files, urls=None):
    def fake(url, **k):
        if urls is not None:
            urls.append((url, k.get("params")))
        for key, txt in files.items():
            if key in url:
                return _R(txt)
        raise AssertionError("unexpected URL " + url)
    return fake


def test_fed_term_premium_real_kim_wright_layout(monkeypatch):
    page = '<p><a href="/data/yield-curve-tables/feds200533.csv">CSV</a></p>'
    monkeypatch.setattr(S, "http_get", _fake_get({".htm": page, "feds200533.csv": KW_CSV}))
    monkeypatch.setattr(S, "_CACHE", {}); monkeypatch.setattr(S, "_disk", lambda key: None)
    assert REAL_FED_TP("2026-01-01") == [["2026-12-03", 0.6512], ["2026-12-04", 0.6401]]   # THREEFYTP1000.B, not the forward premium


def test_wide_csv_dates_and_junk():
    got = S._wide_csv(MOF_CUR, {"JP10": "10Y", "JP30": "30Y"})
    assert got == {"JP10": [["2026-12-01", 2.724]], "JP30": [["2026-12-01", 3.937]]}
    assert S._wide_csv(BOE_CSV, {"GB10": "IUDMNZC"}) == {"GB10": [["2026-11-02", 5.1815], ["2026-11-03", 5.2314]]}
    with pytest.raises(S.SourceError):
        S._wide_csv("a,b\n1,2\n", {"X": "b"})


def test_extra_loaders_parse_live_layouts(monkeypatch):
    urls = []
    monkeypatch.setattr(S, "http_get", _fake_get({"jgbcme_all.csv": MOF_HIST, "jgbcme.csv": MOF_CUR, "bankofengland": BOE_CSV,
                                                  "ebp_csv": EBP_CSV, "data-api.ecb": ECB_YC_CSV}, urls))
    monkeypatch.setattr(S, "_CACHE", {}); monkeypatch.setattr(S, "_disk", lambda key: None)
    jp = S.mof_jgb("2020-01-01")
    assert jp["JP10"] == [["2026-11-30", 2.71], ["2026-12-01", 2.724]] and jp["JP2"][-1] == ["2026-12-01", 1.81]
    gb = S.boe_gilts("2026-11-01")
    assert gb["GB5"][0] == ["2026-11-02", 4.8059]
    assert any(p and p.get("Datefrom") == "01/Nov/2026" for u, p in urls)
    eb = S.fed_ebp()
    assert eb["EBP"][-1] == ["2026-10-01", -0.26533114775416333] and eb["EBPPROB"][-1] == ["2026-10-01", 11.94]
    ea = S.ecb_euro_curve("2021-12-01")
    assert ea["EA10SPR"] == [["2026-12-09", round(3.79991306 - 3.23020209, 4)]] and len(ea["EA10AAA"]) == 2


def test_ecb_sovereigns_any_currency():
    assert "0000..N.Z" in S.ECB_IRS                              # SE reports in SEK, PL in PLN: a EUR-only key drops them


def test_bond_extras_flow_into_endpoint(client, monkeypatch):
    import requests as rq
    monkeypatch.setattr(S, "fred_batch", lambda *a, **k: (_ for _ in ()).throw(rq.ConnectionError("blocked")))
    monkeypatch.setattr(S, "_disk", lambda key: None); monkeypatch.setattr(S, "_CACHE", {})
    monkeypatch.setattr(S, "bond_fallback_series", lambda years=5: ({}, []))
    monkeypatch.setattr(S, "EXTRA_LOADERS", [("Japan MOF", lambda start: {"JP10": [["2026-12-01", 2.724]]}),
                                             ("Fed EBP", lambda start: {"EBP": [["2026-10-01", -0.27]]}),
                                             ("Bank of England", lambda start: (_ for _ in ()).throw(S.SourceError("403")))])
    _bond_reset()
    S._bond_kick(); S._BOND["thread"].join(10)
    j = client.get("/api/bonds").json()
    assert j["series"]["JP10"]["src"] == "Japan MOF" and j["series"]["EBP"]["src"] == "Federal Reserve Board (EBP)"
    assert "GB10" in j["missing"] and any("Bank of England" in e for e in j["errors"])
    monkeypatch.setattr(S, "probe_sources", lambda timeout=8: [])
    d = client.get("/api/diag/sources").json()["bondLoader"]
    assert d["bySource"]["Japan MOF"] == 1 and "GB10" in d["missing"]
    _bond_reset()


def test_fred_batch_parses_columns(monkeypatch):
    class R:
        text = "observation_date,DGS10,DGS2\n2015-01-02,2.1,0.6\n2024-01-02,4.0,\n2024-01-03,.,4.3\n"
    monkeypatch.setattr(S, "http_get", lambda *a, **k: R())
    monkeypatch.setattr(S, "_CACHE", {})
    got = S.fred_batch(["DGS10", "DGS2"], "2020-01-01")
    assert got == {"DGS10": [["2024-01-02", 4.0]], "DGS2": [["2024-01-03", 4.3]]}
    assert S._CACHE["fred:DGS10:2020-01-01"][1] == [["2024-01-02", 4.0]]


def test_diag_sources(client, monkeypatch):
    monkeypatch.setattr(S, "probe_sources", lambda timeout=8: [{"source": "FRED", "ok": False, "status": None, "ms": 5, "host": "fred.stlouisfed.org", "usedFor": "x", "error": "ConnectTimeout"}])
    j = client.get("/api/diag/sources").json()
    assert j["probes"][0]["source"] == "FRED" and "fredApiKey" in j and "bondLoader" in j


def test_thin_keeps_tail():
    s = [[str(i), i] for i in range(1000)]
    t = S._thin(s, 300)
    assert t[-300:] == s[-300:] and len(t) == 140 + 300


def test_bonds_fed_endpoint(client, monkeypatch):
    monkeypatch.setattr(S, "nyfed_rates", lambda days=0: (_ for _ in ()).throw(RuntimeError("offline")))
    monkeypatch.setattr(S, "get_futures_curve", lambda root: {"contracts": [{"sym": "ZQF27.CBT", "mi": 2027 * 12, "price": 96.3, "label": "Jan 2027"}]} if root == "ZQ" else {})
    j = client.get("/api/bonds/fed").json()
    assert j["contracts"][0]["price"] == 96.3
    assert "2027-01-27" in j["decisions"] and "2027-10-27" not in j["decisions"]
    assert all(a < b for a, b in zip(j["decisions"], j["decisions"][1:]))
    assert {"ZT", "ZF", "ZB", "UB", "ZQ"} <= set(S.FUT_ROOTS)


# ---------------------------------------------------------------- money markets (MMKT)
class _Resp:
    def __init__(self, text=None, js=None):
        self.text, self._js = text or "", js

    def json(self):
        return self._js


def _mm_fake_get(url, params=None, timeout=20, tries=3, headers=None):
    p = params or {}
    if "secured/all" in url and "unsecured" not in url:
        return _Resp(js={"refRates": [
            {"effectiveDate": "2026-12-09", "type": "SOFR", "percentRate": 3.66, "percentPercentile1": 3.60, "percentPercentile25": 3.63, "percentPercentile75": 3.70, "percentPercentile99": 3.85, "volumeInBillions": 2900},
            {"effectiveDate": "2026-12-10", "type": "SOFR", "percentRate": 3.68, "percentPercentile1": 3.61, "percentPercentile25": 3.64, "percentPercentile75": 3.71, "percentPercentile99": 3.90, "volumeInBillions": 2950},
            {"effectiveDate": "2026-12-10", "type": "TGCR", "percentRate": 3.65}]})
    if "unsecured/all" in url:
        return _Resp(js={"refRates": [{"effectiveDate": "2026-12-10", "type": "EFFR", "percentRate": 3.64, "targetRateFrom": 3.50, "targetRateTo": 3.75}]})
    if "reverserepo" in url:
        return _Resp(js={"repo": {"operations": [{"operationDate": "2026-12-10", "totalAmtAccepted": 12_500_000_000}]}})
    if "data-api.ecb" in url:
        return _Resp(text="KEY,FREQ,TIME_PERIOD,OBS_VALUE\nEST.B.EU000A2X2A25.WT,B,2026-12-09,1.927\nEST.B.EU000A2X2A25.WT,B,2026-12-10,1.930\n")
    if "bankofengland" in url:
        return _Resp(text="DATE,IUDSOIA,IUDBEDR\n09 Dec 2026,3.4712,3.5\n10 Dec 2026,3.4705,3.5\n")
    if "stat-search.boj" in url:
        return _Resp(js={"STATUS": 200, "NEXTPOSITION": None, "RESULTSET": [{"SERIES_CODE": "STRDCLUCON", "VALUES": {"SURVEY_DATES": [20261209, 20261210], "VALUES": [1.227, None]}}]})
    if "treasury.gov" in url:
        return _Resp(text="Date,1 Mo,3 Mo,10 Yr\n12/10/2026,3.70,3.68,4.10\n")
    raise AssertionError(url)


def test_money_markets_parses_every_source(client, monkeypatch):
    monkeypatch.setattr(S, "http_get", _mm_fake_get)
    S._CACHE.pop("mm:v1", None)
    monkeypatch.setattr(S, "_disk", lambda k: None)
    r = client.get("/api/mm")
    assert r.status_code == 200, r.text
    s = r.json()["series"]
    assert s["SOFR"][-1] == ["2026-12-10", 3.68] and s["SOFR_p99"][-1][1] == 3.90 and s["SOFR_VOL"][-1][1] == 2950
    assert s["TGCR"] and s["EFFR"][-1][1] == 3.64 and s["FED_HI"][-1][1] == 3.75
    assert s["RRP"] == [["2026-12-10", 12.5]]
    assert s["ESTR"][-1] == ["2026-12-10", 1.93] and s["ECB_DFR"]
    assert s["SONIA"][-1] == ["2026-12-10", 3.4705] and s["BOE_BANK"][-1][1] == 3.5
    assert s["TONA"] == [["2026-12-09", 1.227]], "nulls are skipped"
    assert s["BILL1M"][-1] == ["2026-12-10", 3.70]
    assert r.json()["errors"] == []


def test_money_markets_survives_a_failed_source(client, monkeypatch):
    def flaky(url, **kw):
        if "bankofengland" in url:
            return _Resp(text="<html><body>Blocked</body></html>")
        return _mm_fake_get(url, **kw)
    monkeypatch.setattr(S, "http_get", flaky)
    S._CACHE.pop("mm:v1", None)
    monkeypatch.setattr(S, "_disk", lambda k: None)
    j = client.get("/api/mm").json()
    assert "SONIA" not in j["series"] and "SOFR" in j["series"]
    assert any("Bank of England" in e for e in j["errors"])


# ---------------------------------------------------------------- curve history (CRVM) and world curves (WCRV)
def _wc_fake_get(url, params=None, timeout=20, tries=3, headers=None):
    if "treasury.gov" in url:
        return _Resp(text="Date,1 Mo,3 Mo,6 Mo,1 Yr,2 Yr,3 Yr,5 Yr,7 Yr,10 Yr,20 Yr,30 Yr\n12/10/2026,3.70,3.68,3.6,3.5,3.4,3.45,3.6,3.8,4.1,4.6,4.7\n12/09/2026,3.71,3.69,3.6,3.5,3.41,3.46,3.61,3.81,4.12,4.61,4.71\n")
    if "data-api.ecb" in url and "/YC/" in url:
        return _Resp(text="KEY,FREQ,TIME_PERIOD,OBS_VALUE\nYC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_2Y,B,2026-12-10,2.05\nYC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_10Y,B,2026-12-10,2.55\nYC.B.U2.EUR.4F.G_N_A.SV_C_YM.SR_3M,B,2026-12-10,1.95\n")
    if "data-api.ecb" in url and "/IRS/" in url:
        return _Resp(text="KEY,FREQ,TIME_PERIOD,OBS_VALUE\nIRS.M.DE.L.L40.CI.0000.EUR.N.Z,M,2026-10,2.60\nIRS.M.IT.L.L40.CI.0000.EUR.N.Z,M,2026-10,3.45\n")
    if "bankofengland" in url:
        return _Resp(text="DATE,IUDSNPY,IUDMNPY,IUDLNPY\n10 Dec 2026,3.9,4.4,4.9\n")
    if "mof.go.jp" in url:
        return _Resp(text="Interest Rate,,,\nDate,1Y,2Y,10Y,30Y\n2026/12/10,0.95,1.05,1.85,-\n")
    if "bankofcanada" in url:
        return _Resp(js={"observations": [{"d": "2026-12-10", "BD.CDN.2YR.DQ.YLD": {"v": "2.60"}, "BD.CDN.10YR.DQ.YLD": {"v": "3.20"}}]})
    if "rba.gov.au" in url:
        return _Resp(text="F2 CAPITAL MARKET YIELDS\nTitle,2y,3y,5y,10y\nSeries ID,FCMYGBAG2,FCMYGBAG3,FCMYGBAG5,FCMYGBAG10\n10-Dec-2026,3.6,3.7,3.9,4.3\n")
    raise AssertionError(url)


class _RespC(_Resp):
    @property
    def content(self):
        return self.text.encode()


def _wc_get(url, **kw):
    r = _wc_fake_get(url, **kw)
    out = _RespC(r.text, r._js)
    return out


def test_curve_history_and_world_curves(client, monkeypatch):
    monkeypatch.setattr(S, "http_get", _wc_get)
    monkeypatch.setattr(S, "_disk", lambda k: None)
    for k in [k for k in S._CACHE if k.startswith(("ust:", "curvehist:", "wcurves:"))]:
        S._CACHE.pop(k)
    h = client.get("/api/curve/history").json()
    assert h["tenors"][0] == 1 / 12 and h["dates"][-1] == "2026-12-10" and h["rows"][-1][8] == 4.1
    w = client.get("/api/curves/world").json()
    c = w["curves"]
    assert c["US"]["series"]["10Y"][-1] == ["2026-12-10", 4.1]
    assert c["EA_AAA"]["series"]["10Y"] == [["2026-12-10", 2.55]] and c["EA_AAA"]["tenors"]["3M"] == 0.25
    assert c["UK"]["series"]["10Y"] == [["2026-12-10", 4.4]]
    assert c["JP"]["series"]["10Y"][-1] == ["2026-12-10", 1.85] and "30Y" not in c["JP"]["series"], "'-' is skipped"
    assert c["CA"]["series"]["10Y"] == [["2026-12-10", 3.2]] and c["AU"]["series"]["10Y"] == [["2026-12-10", 4.3]]
    assert w["eu10y"]["IT"] == [["2026-10", 3.45]] and w["eu10y"]["DE"] == [["2026-10", 2.6]]


def test_sovereign_longrun(client, monkeypatch):
    calls = []

    def fake(url, **kw):
        calls.append(url)
        if "data-api.ecb" in url:
            return _Resp(text="KEY,REF_AREA,TIME_PERIOD,OBS_VALUE\nIRS.M.IT.L.L40.CI.0000.EUR.N.Z,IT,2011-11,7.06\nIRS.M.DE.L.L40.CI.0000.EUR.N.Z,DE,2011-11,1.91\nIRS.M.GR.L.L40.CI.0000.EUR.N.Z,GR,2012-02,29.2\n")
        if "sdmx.oecd.org" in url:
            return _Resp(text="REF_AREA,TIME_PERIOD,OBS_VALUE\nUSA,1981-09,15.32\nJPN,1998-10,0.87\nBEL,1995-01,8.1\n")
        raise AssertionError(url)
    monkeypatch.setattr(S, "http_get", fake)
    monkeypatch.setattr(S, "_disk", lambda k: None)
    S._CACHE.pop("sovlr:v1", None)
    j = client.get("/api/sovereign/longrun").json()
    assert j["series"]["IT"] == [["2011-11", 7.06]] and j["series"]["GR"] == [["2012-02", 29.2]]
    assert j["series"]["US"] == [["1981-09", 15.32]] and j["series"]["JP"] == [["1998-10", 0.87]]
    assert j["series"]["BE"] == [["1995-01", 8.1]], "EU members missing from the ECB answer come from the OECD"
    assert j["src"]["IT"] == "ECB" and j["src"]["US"] == "OECD" and not j["errors"]
    S._CACHE.pop("sovlr:v1", None)
