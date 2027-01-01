"""
Agula Terminal
==============

One Python program that serves the Agula Terminal page and a JSON API built
on real market data:

  * Yahoo Finance (via yfinance): quotes, price history, company profiles,
    annual financial statements, option chains, news, symbol search
  * Cboe delayed quotes: option chains when Yahoo refuses a cloud server
  * US Treasury (official daily par yield curve CSV): the yield curve
  * FRED (St. Louis Fed): macro indicators, policy rates, curve backup;
    official API and release calendar when FRED_API_KEY is set
  * Binance public market data: crypto order books and trades
  * Google News RSS: extra headlines, and the geopolitical news map (GEO)
  * Nasdaq's public earnings calendar (EVTS)

It also runs paper-trading bots (BOT): strategies, backtests and a background
engine that trades simulated money on live prices. Nothing is ever sent to a broker.

Run on your computer:   pip install -r requirements.txt
                        python agula.py              -> http://localhost:8000
Render:                 render.yaml (Blueprint) runs  uvicorn agula:app
Cloudflare:             wrangler.jsonc runs this file in a Cloudflare Container
Anywhere with Docker:   docker build -t agula . && docker run -p 8080:8080 agula

Everything is cached in memory (and optionally on disk) so many visitors share
one download, identical concurrent requests are coalesced, and every client is
rate-limited. Market data from Yahoo is delayed and for research only.
"""
from __future__ import annotations

import asyncio
import csv
import hashlib
import hmac
import html as _html
import io
import json
import logging
import math
import os
import re
import threading
import time
import xml.etree.ElementTree as ET
from collections import defaultdict, deque
from concurrent.futures import Future, ThreadPoolExecutor
from contextlib import asynccontextmanager
from datetime import date, datetime, timedelta, timezone
from pathlib import Path
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import requests
import yfinance as yf
from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse, Response

VERSION = "1.3.0"
HERE = Path(__file__).resolve().parent
PAGE = HERE / "agula_terminal.html"


def _load_dotenv(path: Path) -> None:
    """Read KEY=VALUE lines from a local .env file; real environment variables win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if line and not line.startswith("#") and "=" in line:
            k, v = line.split("=", 1)
            os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


_load_dotenv(HERE / ".env")
log = logging.getLogger("agula")
logging.basicConfig(level=os.environ.get("LOG_LEVEL", "INFO"), format="%(asctime)s %(levelname)s %(name)s: %(message)s")

FRED_KEY = os.environ.get("FRED_API_KEY", "").strip()
CACHE_DIR = os.environ.get("AGULA_CACHE_DIR", "").strip()
RATE_LIMIT = int(os.environ.get("AGULA_RATE_LIMIT", "600"))        # API requests per minute per client (Launchpad tiles each poll)
WARM = os.environ.get("AGULA_WARM", "1") != "0"
UA = {"User-Agent": "Mozilla/5.0 (compatible; AgulaTerminal/1.0)"}
SYMBOL_RE = re.compile(r"^[A-Za-z0-9.\-=^]{1,20}$")
POOL = ThreadPoolExecutor(max_workers=int(os.environ.get("AGULA_IO_WORKERS", "8")), thread_name_prefix="agula-io")

# The screener / heatmap universe: large US companies across all eleven sectors.
UNIVERSE = [
    "AAPL", "MSFT", "NVDA", "AVGO", "ORCL", "CRM", "ADBE", "AMD", "CSCO", "INTC",
    "GOOGL", "META", "NFLX", "DIS", "TMUS", "VZ",
    "AMZN", "TSLA", "HD", "MCD", "NKE", "SBUX", "BKNG",
    "WMT", "PG", "KO", "PEP", "COST", "PM",
    "JPM", "BAC", "WFC", "GS", "MS", "V", "MA", "BRK-B", "AXP",
    "LLY", "UNH", "JNJ", "ABBV", "MRK", "PFE", "TMO",
    "XOM", "CVX", "COP", "SLB",
    "CAT", "GE", "HON", "UPS", "BA", "RTX", "DE",
    "LIN", "FCX", "NEM", "NEE", "DUK", "SO", "PLD", "AMT", "O",
]
# Names, sectors and industries of the universe (Yahoo's sector/industry names), so the screener,
# heatmap and DCF industry match work even when Yahoo refuses company profiles to a cloud server.
UNIVERSE_META = {
    "AAPL": ("Apple Inc.", "Technology", "Consumer Electronics"), "MSFT": ("Microsoft Corporation", "Technology", "Software - Infrastructure"),
    "NVDA": ("NVIDIA Corporation", "Technology", "Semiconductors"), "AVGO": ("Broadcom Inc.", "Technology", "Semiconductors"),
    "ORCL": ("Oracle Corporation", "Technology", "Software - Infrastructure"), "CRM": ("Salesforce, Inc.", "Technology", "Software - Application"),
    "ADBE": ("Adobe Inc.", "Technology", "Software - Application"), "AMD": ("Advanced Micro Devices, Inc.", "Technology", "Semiconductors"),
    "CSCO": ("Cisco Systems, Inc.", "Technology", "Communication Equipment"), "INTC": ("Intel Corporation", "Technology", "Semiconductors"),
    "GOOGL": ("Alphabet Inc.", "Communication Services", "Internet Content & Information"), "META": ("Meta Platforms, Inc.", "Communication Services", "Internet Content & Information"),
    "NFLX": ("Netflix, Inc.", "Communication Services", "Entertainment"), "DIS": ("The Walt Disney Company", "Communication Services", "Entertainment"),
    "TMUS": ("T-Mobile US, Inc.", "Communication Services", "Telecom Services"), "VZ": ("Verizon Communications Inc.", "Communication Services", "Telecom Services"),
    "AMZN": ("Amazon.com, Inc.", "Consumer Cyclical", "Internet Retail"), "TSLA": ("Tesla, Inc.", "Consumer Cyclical", "Auto Manufacturers"),
    "HD": ("The Home Depot, Inc.", "Consumer Cyclical", "Home Improvement Retail"), "MCD": ("McDonald's Corporation", "Consumer Cyclical", "Restaurants"),
    "NKE": ("NIKE, Inc.", "Consumer Cyclical", "Footwear & Accessories"), "SBUX": ("Starbucks Corporation", "Consumer Cyclical", "Restaurants"),
    "BKNG": ("Booking Holdings Inc.", "Consumer Cyclical", "Travel Services"), "WMT": ("Walmart Inc.", "Consumer Defensive", "Discount Stores"),
    "PG": ("The Procter & Gamble Company", "Consumer Defensive", "Household & Personal Products"), "KO": ("The Coca-Cola Company", "Consumer Defensive", "Beverages - Non-Alcoholic"),
    "PEP": ("PepsiCo, Inc.", "Consumer Defensive", "Beverages - Non-Alcoholic"), "COST": ("Costco Wholesale Corporation", "Consumer Defensive", "Discount Stores"),
    "PM": ("Philip Morris International Inc.", "Consumer Defensive", "Tobacco"), "JPM": ("JPMorgan Chase & Co.", "Financial Services", "Banks - Diversified"),
    "BAC": ("Bank of America Corporation", "Financial Services", "Banks - Diversified"), "WFC": ("Wells Fargo & Company", "Financial Services", "Banks - Diversified"),
    "GS": ("The Goldman Sachs Group, Inc.", "Financial Services", "Capital Markets"), "MS": ("Morgan Stanley", "Financial Services", "Capital Markets"),
    "V": ("Visa Inc.", "Financial Services", "Credit Services"), "MA": ("Mastercard Incorporated", "Financial Services", "Credit Services"),
    "BRK-B": ("Berkshire Hathaway Inc.", "Financial Services", "Insurance - Diversified"), "AXP": ("American Express Company", "Financial Services", "Credit Services"),
    "LLY": ("Eli Lilly and Company", "Healthcare", "Drug Manufacturers - General"), "UNH": ("UnitedHealth Group Incorporated", "Healthcare", "Healthcare Plans"),
    "JNJ": ("Johnson & Johnson", "Healthcare", "Drug Manufacturers - General"), "ABBV": ("AbbVie Inc.", "Healthcare", "Drug Manufacturers - General"),
    "MRK": ("Merck & Co., Inc.", "Healthcare", "Drug Manufacturers - General"), "PFE": ("Pfizer Inc.", "Healthcare", "Drug Manufacturers - General"),
    "TMO": ("Thermo Fisher Scientific Inc.", "Healthcare", "Diagnostics & Research"), "XOM": ("Exxon Mobil Corporation", "Energy", "Oil & Gas Integrated"),
    "CVX": ("Chevron Corporation", "Energy", "Oil & Gas Integrated"), "COP": ("ConocoPhillips", "Energy", "Oil & Gas E&P"),
    "SLB": ("SLB N.V.", "Energy", "Oil & Gas Equipment & Services"), "CAT": ("Caterpillar Inc.", "Industrials", "Farm & Heavy Construction Machinery"),
    "GE": ("GE Aerospace", "Industrials", "Aerospace & Defense"), "HON": ("Honeywell International Inc.", "Industrials", "Conglomerates"),
    "UPS": ("United Parcel Service, Inc.", "Industrials", "Integrated Freight & Logistics"), "BA": ("The Boeing Company", "Industrials", "Aerospace & Defense"),
    "RTX": ("RTX Corporation", "Industrials", "Aerospace & Defense"), "DE": ("Deere & Company", "Industrials", "Farm & Heavy Construction Machinery"),
    "LIN": ("Linde plc", "Basic Materials", "Specialty Chemicals"), "FCX": ("Freeport-McMoRan Inc.", "Basic Materials", "Copper"),
    "NEM": ("Newmont Corporation", "Basic Materials", "Gold"), "NEE": ("NextEra Energy, Inc.", "Utilities", "Utilities - Regulated Electric"),
    "DUK": ("Duke Energy Corporation", "Utilities", "Utilities - Regulated Electric"), "SO": ("The Southern Company", "Utilities", "Utilities - Regulated Electric"),
    "PLD": ("Prologis, Inc.", "Real Estate", "REIT - Industrial"), "AMT": ("American Tower Corporation", "Real Estate", "REIT - Specialty"),
    "O": ("Realty Income Corporation", "Real Estate", "REIT - Retail"),
}
SECTOR_ETFS = ["XLK", "XLC", "XLY", "XLP", "XLF", "XLV", "XLE", "XLI", "XLB", "XLU", "XLRE"]
BENCH = "^GSPC"

@asynccontextmanager
async def lifespan(_app):
    if WARM:   # keep caches warm on always-on hosts so first visits are fast
        threading.Thread(target=_warm_loop, daemon=True, name="agula-warm").start()
    if os.environ.get("AGULA_RADAR", "1") != "0":   # GSIM news radar keeps recording while the server runs
        threading.Thread(target=_radar_loop, daemon=True, name="agula-radar").start()
    if os.environ.get("AGULA_BOTS", "1") != "0":   # paper-trading engine
        threading.Thread(target=_bot_loop, daemon=True, name="agula-bots").start()
    yield


app = FastAPI(title="Agula Terminal", version=VERSION, description="Real-data market terminal API", lifespan=lifespan)
app.add_middleware(GZipMiddleware, minimum_size=800)
app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in os.environ.get("ALLOWED_ORIGINS", "*").split(",") if o.strip()],
                   allow_methods=["GET", "POST"], allow_headers=["*"])

# =============================================================================
# Cache: TTL + single flight + optional disk persistence for slow datasets
# =============================================================================
_CACHE: dict[str, tuple[float, object]] = {}
_LOCK = threading.Lock()
_INFLIGHT: dict[str, Future] = {}
STATS = defaultdict(int)


def _disk(key: str) -> Path | None:
    if not CACHE_DIR:
        return None
    safe = re.sub(r"[^A-Za-z0-9_.=-]", "_", key)[:150]
    return Path(CACHE_DIR) / f"{safe}.json"


def cached(key: str, ttl: float, fn, persist: bool = False, keep_empty_for: float = 60):
    """Return a cached value; compute it once even when many requests arrive together."""
    now = time.time()
    hit = _CACHE.get(key)
    if hit and now - hit[0] < ttl:
        STATS["cache_hit"] += 1
        return hit[1]
    if persist and not hit:
        p = _disk(key)
        if p and p.exists() and now - p.stat().st_mtime < ttl:
            try:
                val = json.loads(p.read_text())
                _CACHE[key] = (p.stat().st_mtime, val)
                return val
            except Exception:
                pass
    with _LOCK:
        fut = _INFLIGHT.get(key)
        owner = fut is None
        if owner:
            fut = Future()
            _INFLIGHT[key] = fut
    if not owner:
        STATS["coalesced"] += 1
        return fut.result(timeout=90)
    try:
        STATS["provider_calls"] += 1
        val = fn()
        empty = val is None or (hasattr(val, "__len__") and len(val) == 0)
        if empty and hit and hit[1]:      # provider returned nothing (often a rate limit): keep the last good data, retry soon
            _CACHE[key] = (time.time() - (ttl - keep_empty_for if ttl > keep_empty_for else 0), hit[1])
            fut.set_result(hit[1])
            return hit[1]
        stamp = time.time() - (ttl - keep_empty_for if empty and ttl > keep_empty_for else 0)
        _CACHE[key] = (stamp, val)
        if persist and not empty:
            p = _disk(key)
            if p:
                try:
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_text(json.dumps(val, default=str))
                except Exception as exc:
                    log.debug("disk cache write failed: %s", exc)
        fut.set_result(val)
        return val
    except BaseException as exc:
        if hit:                       # serve stale data rather than failing
            fut.set_result(hit[1])
            return hit[1]
        fut.set_exception(exc)
        raise
    finally:
        with _LOCK:
            _INFLIGHT.pop(key, None)


def peek(key: str):
    hit = _CACHE.get(key)
    return hit[1] if hit else None


# =============================================================================
# Request guards: symbol validation and per-client rate limiting
# =============================================================================
_HITS: dict[str, deque] = defaultdict(deque)


IP_HEADER = os.environ.get("AGULA_IP_HEADER", "").strip().lower()   # e.g. cf-connecting-ip behind Cloudflare


def client_ip(req: Request) -> str:
    if IP_HEADER and req.headers.get(IP_HEADER):
        return req.headers[IP_HEADER].strip()
    fwd = req.headers.get("x-forwarded-for", "")
    return fwd.split(",")[0].strip() if fwd else (req.client.host if req.client else "?")


@app.middleware("http")
async def guards(request: Request, call_next):
    path = request.url.path
    if path.startswith("/api/"):
        key, limit, now = client_ip(request), RATE_LIMIT, time.time()
        q = _HITS[key]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= limit:
            return JSONResponse({"detail": "Too many requests. Please slow down."}, status_code=429, headers={"Retry-After": "20"})
        q.append(now)
    t0 = time.perf_counter()
    resp = await call_next(request)
    resp.headers["Server-Timing"] = f"app;dur={(time.perf_counter() - t0) * 1000:.0f}"
    return resp


def sym_ok(s: str) -> str:
    s = (s or "").strip().upper()
    if not SYMBOL_RE.match(s):
        raise HTTPException(400, f"'{s}' is not a valid symbol.")
    return s


def syms_ok(s: str, cap: int = 80) -> list[str]:
    out = []
    for x in (s or "").split(","):
        x = x.strip().upper()
        if x and SYMBOL_RE.match(x) and x not in out:
            out.append(x)
    return out[:cap]


def fnum(x, nd=6):
    try:
        v = float(x)
    except Exception:
        return None
    return round(v, nd) if math.isfinite(v) else None


# =============================================================================
# Quotes (batched) and history
# =============================================================================
RATE_SYMS = {"^IRX", "^FVX", "^TNX", "^TYX"}
_QUOTES: dict[str, tuple[float, dict]] = {}
_QLOCK = threading.Lock()
QUOTE_TTL = float(os.environ.get("AGULA_QUOTE_TTL", "20"))


def _frame_for(df: pd.DataFrame, sym: str, n_syms: int) -> pd.DataFrame:
    if df is None or df.empty:
        return pd.DataFrame()
    if isinstance(df.columns, pd.MultiIndex):
        lvl0 = df.columns.get_level_values(0)
        if sym in lvl0:
            return df[sym].dropna(how="all")
        lvl1 = df.columns.get_level_values(1)
        if sym in lvl1:
            return df.xs(sym, axis=1, level=1).dropna(how="all")
        return pd.DataFrame()
    return df.dropna(how="all") if n_syms == 1 else pd.DataFrame()


def _download(syms: list[str], **kw) -> pd.DataFrame:
    return yf.download(syms, group_by="ticker", auto_adjust=False, progress=False, threads=True, **kw)


def _fetch_quotes(syms: list[str]) -> dict[str, dict]:
    out: dict[str, dict] = {}
    daily = _download(syms, period="10d", interval="1d")
    try:
        intra = _download(syms, period="1d", interval="1m")
    except Exception:
        intra = pd.DataFrame()
    for s in syms:
        d = _frame_for(daily, s, len(syms))
        i = _frame_for(intra, s, len(syms))
        if d.empty or "Close" not in d:
            continue
        dc = d["Close"].dropna()
        if dc.empty:
            continue
        q = {"sym": s}
        if not i.empty and "Close" in i and i["Close"].dropna().size:
            ic = i["Close"].dropna()
            sess = ic.index[-1].date()
            prev = float(dc.iloc[-2]) if (dc.index[-1].date() == sess and len(dc) > 1) else float(dc.iloc[-1])
            q.update(last=float(ic.iloc[-1]), prev=prev, open=fnum(i["Open"].dropna().iloc[0]), high=fnum(i["High"].max()), low=fnum(i["Low"].min()),
                     vol=fnum(i["Volume"].sum()) if "Volume" in i else None, t=int(ic.index[-1].timestamp() * 1000))
        else:
            q.update(last=float(dc.iloc[-1]), prev=float(dc.iloc[-2]) if len(dc) > 1 else float(dc.iloc[-1]),
                     open=fnum(d["Open"].iloc[-1]), high=fnum(d["High"].iloc[-1]), low=fnum(d["Low"].iloc[-1]),
                     vol=fnum(d["Volume"].iloc[-1]) if "Volume" in d else None, t=int(pd.Timestamp(dc.index[-1]).timestamp() * 1000))
        if s in RATE_SYMS and q["last"] > 20:          # some feeds quote yields x10
            for k in ("last", "prev", "open", "high", "low"):
                if q.get(k) is not None:
                    q[k] = q[k] / 10
        q["chg"] = q["last"] - q["prev"]
        q["chgPct"] = q["last"] / q["prev"] - 1 if q["prev"] else 0.0
        q["src"] = "YAHOO"
        out[s] = q
    return out


def get_quotes(syms: list[str]) -> dict[str, dict]:
    now = time.time()
    with _QLOCK:
        stale = [s for s in syms if s not in _QUOTES or now - _QUOTES[s][0] > QUOTE_TTL]
    if stale:
        for k in range(0, len(stale), 80):
            chunk = stale[k:k + 80]
            try:
                got = cached("quotes:" + ",".join(sorted(chunk)), QUOTE_TTL / 2, lambda c=chunk: _fetch_quotes(c), keep_empty_for=10)
            except Exception as exc:
                log.warning("quote batch failed: %s", exc)
                got = {}
            with _QLOCK:
                for s, q in got.items():
                    _QUOTES[s] = (time.time(), q)
    with _QLOCK:
        return {s: _QUOTES[s][1] for s in syms if s in _QUOTES}


TF = {  # timeframe -> (period, interval, cache seconds)
    "1m": ("5d", "1m", 60), "5m": ("1mo", "5m", 120), "1H": ("6mo", "1h", 600),
    "1D": ("5y", "1d", 900), "1W": ("10y", "1wk", 3600), "MAX": ("max", "1mo", 6 * 3600),
}


def _bars(df: pd.DataFrame, rate: bool) -> list[list]:
    out = []
    for ts, r in df.iterrows():
        c = r.get("Close")
        if c is None or not math.isfinite(float(c)):
            continue
        k = 0.1 if (rate and float(c) > 20) else 1.0
        out.append([int(pd.Timestamp(ts).timestamp() * 1000), fnum(r["Open"] * k), fnum(r["High"] * k), fnum(r["Low"] * k), fnum(c * k), fnum(r.get("Volume", 0)) or 0])
    return out


def get_history(sym: str, tf: str) -> list[list]:
    period, interval, ttl = TF[tf]

    def load():
        df = yf.Ticker(sym).history(period=period, interval=interval, auto_adjust=True)
        if df is None or df.empty:
            return []
        return _bars(df, sym in RATE_SYMS)
    return cached(f"hist:{sym}:{tf}", ttl, load)


# =============================================================================
# Company data: info, profile, statements
# =============================================================================
INFO_FIELDS = ["quoteType", "shortName", "longName", "currency", "exchange", "fullExchangeName", "sector", "industry", "longBusinessSummary", "website",
               "country", "fullTimeEmployees", "marketCap", "enterpriseValue", "trailingPE", "forwardPE", "enterpriseToEbitda", "enterpriseToRevenue",
               "priceToSalesTrailing12Months", "priceToBook", "beta", "dividendRate", "trailingAnnualDividendYield", "payoutRatio", "fiftyTwoWeekHigh",
               "fiftyTwoWeekLow", "targetMeanPrice", "targetHighPrice", "targetLowPrice", "numberOfAnalystOpinions", "recommendationKey", "revenueGrowth",
               "earningsGrowth", "operatingMargins", "profitMargins", "grossMargins", "returnOnEquity", "freeCashflow", "operatingCashflow", "totalCash",
               "totalDebt", "sharesOutstanding", "currentPrice", "regularMarketPrice", "bid", "ask", "bidSize", "askSize", "shortRatio", "heldPercentInstitutions",
               "ebitda", "totalRevenue", "trailingEps", "forwardEps", "pegRatio", "debtToEquity", "currentRatio", "quickRatio"]


_INFO_SLOTS = threading.Semaphore(2)        # Yahoo rate-limits bursts of profile requests from one server
PROFILE_STATS = {"ok": 0, "refused": 0, "lastRefused": None}


def get_info(sym: str) -> dict:
    """Yahoo company profile (quoteSummary). Yahoo often refuses it to cloud servers; a refusal is remembered
    for 30 minutes, and universe companies still get their name, sector and industry from UNIVERSE_META."""
    def load():
        with _INFO_SLOTS:
            try:
                raw = yf.Ticker(sym).info or {}
            except Exception as exc:
                log.info("yahoo profile %s refused: %s", sym, exc)
                raw = {}
        out = {k: raw.get(k) for k in INFO_FIELDS if raw.get(k) is not None}
        officers = raw.get("companyOfficers") or []
        if officers and isinstance(officers, list):
            out["ceo"] = officers[0].get("name")
        if not out.get("quoteType") and not out.get("shortName"):
            PROFILE_STATS["refused"] += 1
            PROFILE_STATS["lastRefused"] = int(time.time() * 1000)
            return {}
        PROFILE_STATS["ok"] += 1
        return out
    info = cached(f"info:{sym}", 12 * 3600, load, persist=True, keep_empty_for=1800)
    meta = UNIVERSE_META.get(sym)
    if meta and not (info.get("sector") and info.get("industry") and info.get("shortName")):
        info = {**info, "shortName": info.get("shortName") or meta[0], "longName": info.get("longName") or meta[0],
                "sector": info.get("sector") or meta[1], "industry": info.get("industry") or meta[2],
                "quoteType": info.get("quoteType") or "EQUITY", "profileFallback": True}
    return info


def get_chart_meta(sym: str) -> dict:
    """Name, exchange, currency and type from Yahoo's chart data, which needs no session token
    (so it keeps working when Yahoo refuses company profiles to a cloud server)."""
    def load():
        md = yf.Ticker(sym).get_history_metadata() or {}
        keys = ("currency", "exchangeName", "fullExchangeName", "instrumentType", "longName", "shortName", "fiftyTwoWeekHigh", "fiftyTwoWeekLow", "timezone")
        return {k: md.get(k) for k in keys if md.get(k) is not None}
    return cached(f"chartmeta:{sym}", 12 * 3600, load, persist=True, keep_empty_for=600)


WIKI_UA = {"User-Agent": "AgulaTerminal/1.2 (market research terminal; https://github.com/) python-requests"}


def get_wiki_summary(name: str) -> dict:
    """First paragraph of the company's Wikipedia article (fallback company description)."""
    def load():
        r = http_get("https://en.wikipedia.org/w/api.php", params={"action": "query", "list": "search", "srsearch": name, "srlimit": 3, "format": "json"},
                     headers=WIKI_UA, timeout=10, tries=2)
        hits = (r.json().get("query") or {}).get("search") or []
        stop = {"inc", "corp", "corporation", "company", "co", "the", "plc", "ltd", "limited", "group", "holdings", "incorporated", "sa", "ag", "nv", "se"}
        core = [w for w in re.findall(r"[a-z0-9]+", name.lower()) if w not in stop]
        title = next((h["title"] for h in hits if core and core[0] in h["title"].lower()), None)
        if not title:
            return {}
        j = http_get("https://en.wikipedia.org/api/rest_v1/page/summary/" + requests.utils.quote(title.replace(" ", "_"), safe=""), headers=WIKI_UA, timeout=10, tries=2).json()
        if j.get("type") == "disambiguation" or not j.get("extract"):
            return {}
        return {"extract": j["extract"], "title": j.get("title") or title, "url": ((j.get("content_urls") or {}).get("desktop") or {}).get("page")}
    return cached(f"wiki:{name.lower()}", 7 * 86400, load, persist=True, keep_empty_for=3600)


def profile_with_fallbacks(sym: str) -> dict:
    """Yahoo's profile, completed from crumb-free sources when Yahoo refuses it:
    chart metadata (name, exchange, currency), annual statements + live price (valuation ratios), Wikipedia (description)."""
    info = dict(get_info(sym) or {})
    refused = not info.get("marketCap") and not info.get("longBusinessSummary")
    if not refused:
        return info
    try:
        cm = get_chart_meta(sym)
    except Exception as exc:
        log.info("chart meta %s failed: %s", sym, exc)
        cm = {}
    info.setdefault("longName", cm.get("longName") or cm.get("shortName"))
    info.setdefault("shortName", cm.get("shortName") or cm.get("longName"))
    info.setdefault("currency", cm.get("currency"))
    info.setdefault("fullExchangeName", cm.get("fullExchangeName") or cm.get("exchangeName"))
    info.setdefault("quoteType", cm.get("instrumentType"))
    info.setdefault("fiftyTwoWeekHigh", cm.get("fiftyTwoWeekHigh"))
    info.setdefault("fiftyTwoWeekLow", cm.get("fiftyTwoWeekLow"))
    info = {k: v for k, v in info.items() if v is not None}
    info["profileRefused"] = True
    if (info.get("quoteType") or "").upper() != "EQUITY":
        return info
    try:
        f = get_fundamentals(sym)
    except Exception as exc:
        log.info("statements %s failed: %s", sym, exc)
        f = {}
    ys = (f or {}).get("years") or []
    price = (get_quotes([sym]).get(sym) or {}).get("last")
    if ys and price and f.get("shares"):
        L, P = ys[-1], (ys[-2] if len(ys) > 1 else None)
        sh, debt, cash, mi = f["shares"], f.get("debt") or 0, f.get("cash") or 0, f.get("minority") or 0
        cap = price * sh
        ev = cap + debt - cash + mi
        rev, ebit, ni, gp, eq = L.get("revenue"), L.get("ebit"), L.get("netIncome"), L.get("grossProfit"), L.get("equityBook")
        ebitda = (ebit or 0) + (L.get("da") or 0)
        calc = {"marketCap": cap, "enterpriseValue": ev, "sharesOutstanding": sh, "totalCash": cash, "totalDebt": debt, "totalRevenue": rev, "ebitda": ebitda or None,
                "freeCashflow": L.get("fcf"), "trailingPE": cap / ni if ni and ni > 0 else None, "enterpriseToEbitda": ev / ebitda if ebitda > 0 else None,
                "enterpriseToRevenue": ev / rev if rev else None, "priceToSalesTrailing12Months": cap / rev if rev else None,
                "priceToBook": cap / eq if eq and eq > 0 else None, "profitMargins": ni / rev if ni is not None and rev else None,
                "operatingMargins": ebit / rev if ebit is not None and rev else None, "grossMargins": gp / rev if gp is not None and rev else None,
                "returnOnEquity": ni / eq if ni is not None and eq and eq > 0 else None, "revenueGrowth": rev / P["revenue"] - 1 if P and P.get("revenue") and rev else None,
                "debtToEquity": debt / eq * 100 if eq and eq > 0 else None, "trailingEps": ni / sh if ni is not None else None}
        for k, v in calc.items():
            if v is not None and info.get(k) is None:
                info[k] = v
        info["statsSource"] = f"Calculated from FY{L.get('year')} annual statements and the live price (Yahoo refused its company statistics to this server)"
    name = info.get("longName") or info.get("shortName")
    if name and not info.get("longBusinessSummary"):
        try:
            w = get_wiki_summary(name)
            if w.get("extract"):
                info["longBusinessSummary"] = w["extract"]
                info["descriptionSource"] = {"name": "Wikipedia", "url": w.get("url")}
        except Exception as exc:
            log.info("wikipedia %s failed: %s", name, exc)
    return info


def _row(df: pd.DataFrame, *names) -> pd.Series | None:
    if df is None or df.empty:
        return None
    idx = {str(i).strip().lower(): i for i in df.index}
    for n in names:
        k = idx.get(n.lower())
        if k is not None:
            return df.loc[k]
    return None


def _val(series: pd.Series | None, col):
    if series is None or col not in series.index:
        return None
    return fnum(series[col], 2)


def get_fundamentals(sym: str) -> dict:
    def load():
        t = yf.Ticker(sym)
        inc, bal, cf = t.financials, t.balance_sheet, t.cashflow
        if inc is None or inc.empty:
            return {}
        cols = sorted(inc.columns)
        R = {k: _row(inc, *v) for k, v in {
            "rev": ["Total Revenue", "Operating Revenue"], "gp": ["Gross Profit"], "op": ["Operating Income", "Total Operating Income As Reported"],
            "ebit": ["EBIT"], "int": ["Interest Expense", "Interest Expense Non Operating"], "pre": ["Pretax Income"], "tax": ["Tax Provision"],
            "ni": ["Net Income", "Net Income Common Stockholders"], "dep": ["Reconciled Depreciation", "Depreciation And Amortization In Income Statement"],
            "sh": ["Diluted Average Shares", "Basic Average Shares"]}.items()}
        C = {k: _row(cf, *v) for k, v in {
            "ocf": ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"], "capex": ["Capital Expenditure", "Purchase Of PPE"],
            "fcf": ["Free Cash Flow"], "da": ["Depreciation And Amortization", "Depreciation Amortization Depletion"], "wc": ["Change In Working Capital"]}.items()}
        B = {k: _row(bal, *v) for k, v in {
            "cash": ["Cash Cash Equivalents And Short Term Investments", "Cash And Cash Equivalents"], "debt": ["Total Debt"],
            "mi": ["Minority Interest"], "shares": ["Ordinary Shares Number", "Share Issued"],
            "eq": ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"]}.items()}
        years = []
        for c in cols:
            rev = _val(R["rev"], c)
            if not rev:
                continue
            op = _val(R["op"], c)
            ebit = op if op is not None else _val(R["ebit"], c)
            pre, tax = _val(R["pre"], c), _val(R["tax"], c)
            da = _val(C["da"], c) if c in (cf.columns if cf is not None else []) else None
            if da is None:
                da = _val(R["dep"], c)
            capex = _val(C["capex"], c) if cf is not None and c in cf.columns else None
            ocf = _val(C["ocf"], c) if cf is not None and c in cf.columns else None
            fcf = _val(C["fcf"], c) if cf is not None and c in cf.columns else None
            years.append({
                "year": int(pd.Timestamp(c).year), "date": str(pd.Timestamp(c).date()), "revenue": rev, "grossProfit": _val(R["gp"], c), "ebit": ebit,
                "da": abs(da) if da is not None else None, "capex": -abs(capex) if capex is not None else None, "interest": abs(_val(R["int"], c) or 0),
                "pretax": pre, "taxRate": (max(0.0, min(0.5, tax / pre)) if (pre and pre > 0 and tax is not None) else None), "netIncome": _val(R["ni"], c),
                "ocf": ocf, "fcf": fcf if fcf is not None else ((ocf + capex) if (ocf is not None and capex is not None) else None),
                "dWC": _val(C["wc"], c) if cf is not None and c in cf.columns else None, "shares": _val(R["sh"], c),
                # balance sheet at fiscal year end (for invested capital, ROIC and sales-to-capital)
                "equityBook": _val(B["eq"], c) if bal is not None and c in bal.columns else None,
                "debtBook": _val(B["debt"], c) if bal is not None and c in bal.columns else None,
                "cashBook": _val(B["cash"], c) if bal is not None and c in bal.columns else None,
            })
        if not years:
            return {}
        info = get_info(sym)
        last_bal = sorted(bal.columns)[-1] if bal is not None and not bal.empty else None
        cash = _val(B["cash"], last_bal) or info.get("totalCash") or 0
        debt = _val(B["debt"], last_bal) or info.get("totalDebt") or 0
        shares = info.get("sharesOutstanding") or _val(B["shares"], last_bal) or years[-1].get("shares")
        drev = [years[i]["revenue"] - years[i - 1]["revenue"] for i in range(1, len(years))]
        dwc = [-(years[i]["dWC"] or 0) for i in range(1, len(years))]
        ratios = [w / d for w, d in zip(dwc, drev) if d > 0]
        price = info.get("currentPrice") or info.get("regularMarketPrice")
        return {
            "name": info.get("longName") or info.get("shortName") or sym, "sector": info.get("sector") or "—", "industry": info.get("industry") or "—",
            "currency": info.get("financialCurrency") or info.get("currency") or "USD", "description": info.get("longBusinessSummary") or "",
            "years": years, "cash": cash, "debt": debt, "shares": shares, "minority": _val(B["mi"], last_bal) or 0,
            "nwcPct": max(0.0, min(0.3, float(np.mean(ratios)))) if ratios else 0.08,
            "costOfDebt": max(0.02, min(0.12, (years[-1]["interest"] or 0) / debt)) if debt else None,
            "divYield": (info.get("dividendRate") or 0) / price if price else (info.get("trailingAnnualDividendYield") or 0),
            "beta": info.get("beta"), "employees": info.get("fullTimeEmployees"), "source": "Yahoo Finance (annual company filings)",
            "country": info.get("country") or "United States", "marketCap": info.get("marketCap"), "quoteType": info.get("quoteType"),
        }
    return cached(f"fund2:{sym}", 24 * 3600, load, persist=True, keep_empty_for=300)


class SourceError(RuntimeError):
    """A data-source failure whose message is safe and useful to show to the visitor."""


def http_get(url: str, params: dict | None = None, timeout: float = 20, tries: int = 3, headers: dict | None = None) -> requests.Response:
    """GET with retries and backoff for timeouts, dropped connections and 429/5xx answers."""
    last: Exception | None = None
    for k in range(tries):
        try:
            r = requests.get(url, params=params, headers=headers or UA, timeout=timeout)
            if r.status_code in (429, 500, 502, 503, 504) and k < tries - 1:
                last = requests.HTTPError(f"HTTP {r.status_code}")
                time.sleep(1.5 * (k + 1))
                continue
            r.raise_for_status()
            return r
        except (requests.Timeout, requests.ConnectionError) as exc:
            last = exc
            if k < tries - 1:
                time.sleep(1.5 * (k + 1))
    raise last if last else RuntimeError("request failed")


# =============================================================================
# Options: Yahoo Finance first; Cboe's free delayed chains when Yahoo refuses
# =============================================================================
# Yahoo's options endpoint needs a session "crumb", which Yahoo often refuses to cloud
# servers (Render, Cloudflare...). yfinance then silently returns an empty list, which looks
# exactly like "this symbol has no options". So Agula asks Yahoo directly, tells a refusal
# apart from a genuine "none", and falls back to Cboe's public delayed quotes.
NO_LISTED_OPTIONS = re.compile(r"(=X|=F|-USD)$")          # FX pairs, futures, crypto
CBOE_INDEX = {"^SPX": "_SPX", "^GSPC": "_SPX", "^NDX": "_NDX", "^RUT": "_RUT", "^VIX": "_VIX", "^XSP": "_XSP", "^DJX": "_DJX", "^XND": "_XND"}
OCC_RE = re.compile(r"^(.+?)(\d{6})([CP])(\d{8})$")      # root + YYMMDD + C/P + strike x 1000
_OPT_SRC: dict[str, tuple[float, dict]] = {}


def _yahoo_options_raw(sym: str, epoch: int | None = None) -> dict | None:
    """Yahoo's option chain JSON for sym. {} = Yahoo says there are no options; None = Yahoo refused or failed."""
    client = getattr(yf.Ticker(sym), "_data", None)       # yfinance's session (handles cookies and crumb)
    if client is None or not hasattr(client, "get"):
        return None
    params = {"date": epoch} if epoch else None
    for host in ("query2", "query1"):
        try:
            r = client.get(url=f"https://{host}.finance.yahoo.com/v7/finance/options/{sym}", params=params, timeout=15)
            if r.status_code >= 400:
                log.info("yahoo options %s: HTTP %s", sym, r.status_code)
                continue
            j = r.json()
        except Exception as exc:
            log.info("yahoo options %s failed: %s", sym, exc)
            continue
        oc = j.get("optionChain") or {}
        if oc.get("error") or j.get("finance", {}).get("error"):
            continue
        res = oc.get("result") or []
        return res[0] if res else {}
    return None


def _cboe_candidates(sym: str) -> list[str]:
    if sym in CBOE_INDEX:
        return [CBOE_INDEX[sym]]
    if sym.startswith("^"):
        return ["_" + sym[1:]]
    if "-" in sym:                                        # BRK-B -> BRK.B / BRKB
        return [sym.replace("-", "."), sym.replace("-", "")]
    return [sym]


def get_cboe_chain(sym: str) -> dict:
    """All expiries from Cboe's public delayed (15 min) quotes: {'spot', 'expiries': {date: {'calls', 'puts'}}}."""
    def load():
        for c in _cboe_candidates(sym):
            r = requests.get(f"https://cdn.cboe.com/api/global/delayed_quotes/options/{c}.json", headers=UA, timeout=25)
            if r.status_code in (403, 404):                # symbol not on Cboe's list
                continue
            r.raise_for_status()
            d = (r.json() or {}).get("data") or {}
            spot = fnum(d.get("current_price") or d.get("close"), 4)
            raw = d.get("options") or []
            if not raw:
                continue
            ivs = [float(o["iv"]) for o in raw if isinstance(o.get("iv"), (int, float)) and o["iv"] > 0]
            iv_scale = 0.01 if ivs and float(np.median(ivs)) > 3 else 1.0     # guard against percent units
            today = date.today().isoformat()
            best: dict[tuple, dict] = {}
            for o in raw:
                m = OCC_RE.match(str(o.get("option", "")))
                if not m:
                    continue
                y = m.group(2)
                exp = f"20{y[:2]}-{y[2:4]}-{y[4:]}"
                if exp < today:
                    continue
                side, K = m.group(3), int(m.group(4)) / 1000
                iv = o.get("iv")
                row = {"K": K, "bid": fnum(o.get("bid"), 4), "ask": fnum(o.get("ask"), 4), "last": fnum(o.get("last_trade_price"), 4),
                       "iv": fnum(iv * iv_scale, 5) if isinstance(iv, (int, float)) and iv > 0 else None,
                       "oi": int(o.get("open_interest") or 0), "vol": int(o.get("volume") or 0),
                       "itm": bool(spot and ((K < spot) if side == "C" else (K > spot)))}
                key = (exp, side, K)                       # weekly + monthly roots can share a strike: keep the busier one
                if key not in best or row["oi"] + row["vol"] > best[key]["oi"] + best[key]["vol"]:
                    best[key] = row
            exps: dict[str, dict] = {}
            for (exp, side, _), row in best.items():
                e = exps.setdefault(exp, {"calls": [], "puts": []})
                e["calls" if side == "C" else "puts"].append(row)
            for e in exps.values():
                e["calls"].sort(key=lambda x: x["K"])
                e["puts"].sort(key=lambda x: x["K"])
            return {"symbol": c, "spot": spot, "expiries": dict(sorted(exps.items()))}
        return {}
    return cached(f"cboe:{sym}", 300, load, keep_empty_for=900)


def _probe_options(sym: str) -> dict:
    if NO_LISTED_OPTIONS.search(sym):
        return {"status": "none", "source": None, "expirations": [], "epochs": {}}
    y = _yahoo_options_raw(sym)
    if y and y.get("expirationDates"):
        epochs = {datetime.fromtimestamp(e, tz=timezone.utc).strftime("%Y-%m-%d"): int(e) for e in y["expirationDates"]}
        return {"status": "ok", "source": "Yahoo Finance", "expirations": sorted(epochs), "epochs": epochs}
    cboe_failed = False
    try:
        cb = get_cboe_chain(sym)
    except Exception as exc:
        log.info("cboe options %s failed: %s", sym, exc)
        cb, cboe_failed = {}, True
    if cb.get("expiries"):
        return {"status": "ok", "source": "Cboe (delayed 15 min)", "expirations": list(cb["expiries"]), "epochs": {}}
    # Yahoo answered "none" (y == {} or no dates) and Cboe has nothing: genuinely no listed options.
    if y is not None and not cboe_failed:
        return {"status": "none", "source": None, "expirations": [], "epochs": {}}
    return {"status": "unavailable", "source": None, "expirations": [], "epochs": {}}


def option_source(sym: str) -> dict:
    """Where sym's options come from; good answers are kept 30 min, failures retried after 1 min."""
    now, hit = time.time(), _OPT_SRC.get(sym)
    if hit and now - hit[0] < (60 if hit[1]["status"] == "unavailable" else 1800):
        return hit[1]
    res = cached(f"optprobe:{sym}", 5, lambda: _probe_options(sym))   # coalesce simultaneous probes
    if res["status"] == "unavailable" and hit and hit[1]["status"] == "ok":
        res = hit[1]                                       # keep the last good answer through a blip
    _OPT_SRC[sym] = (now, res)
    return res


def get_expirations(sym: str) -> list[str]:
    return option_source(sym)["expirations"]


def _yahoo_rows(lst: list[dict]) -> list[dict]:
    out = []
    for r in lst or []:
        out.append({"K": fnum(r.get("strike"), 4), "bid": fnum(r.get("bid"), 4), "ask": fnum(r.get("ask"), 4), "last": fnum(r.get("lastPrice"), 4),
                    "iv": fnum(r.get("impliedVolatility"), 5), "oi": int(r.get("openInterest") or 0), "vol": int(r.get("volume") or 0),
                    "itm": bool(r.get("inTheMoney"))})
    return sorted(out, key=lambda x: x["K"] or 0)


def get_chain(sym: str, expiry: str) -> dict:
    src = option_source(sym)
    if src["source"] == "Yahoo Finance" and expiry in src["epochs"]:
        def load():
            res = _yahoo_options_raw(sym, src["epochs"][expiry])
            opt = (res or {}).get("options") or []
            if not opt:
                return {}
            return {"expiry": expiry, "calls": _yahoo_rows(opt[0].get("calls")), "puts": _yahoo_rows(opt[0].get("puts")), "source": "Yahoo Finance"}
        ch = cached(f"chain:{sym}:{expiry}", 300, load)
        if ch and (ch["calls"] or ch["puts"]):
            return ch
    try:
        cb = get_cboe_chain(sym)
    except Exception as exc:
        log.info("cboe chain %s failed: %s", sym, exc)
        cb = {}
    e = (cb.get("expiries") or {}).get(expiry)
    if e:
        return {"expiry": expiry, "calls": e["calls"], "puts": e["puts"], "source": "Cboe (delayed 15 min)"}
    raise SourceError(f"Option prices for {sym} expiring {expiry} aren't available right now (Yahoo refused the request and Cboe has no data). Try again in a few minutes.")


def get_surface(sym: str, spot: float) -> list[dict]:
    exps = get_expirations(sym)[:10]
    futs = {e: POOL.submit(get_chain, sym, e) for e in exps}
    out = []
    for e, f in futs.items():
        try:
            ch = f.result(timeout=40)
        except Exception:
            continue
        pts = []
        for side, rows in (("P", ch["puts"]), ("C", ch["calls"])):
            for r in rows:
                K, iv = r["K"], r["iv"]
                if not K or not iv or iv < 0.01 or iv > 4:
                    continue
                if (side == "P" and K > spot) or (side == "C" and K < spot):   # out-of-the-money side only
                    continue
                if (r["bid"] or 0) <= 0 and (r["oi"] or 0) == 0:
                    continue
                pts.append([K / spot, iv])
        pts.sort()
        if len(pts) >= 3:
            out.append({"expiry": e, "points": pts})
    return out


# =============================================================================
# FRED: curve, macro dashboard, rates
# =============================================================================
_FRED_SLOTS = threading.Semaphore(4)       # FRED times out when hit with many parallel requests


def fred_series(sid: str, start: str | None = None) -> list[list]:
    """One FRED series as [[date, value]]. Uses the official API when FRED_API_KEY is set (more reliable)."""
    if sid.startswith("BAML") and (start is None or start < ICE_START()):
        start = ICE_START()                              # FRED serves ICE BofA data for the last 3 years only
    def load():
        with _FRED_SLOTS:
            if FRED_KEY:
                params = {"series_id": sid, "api_key": FRED_KEY, "file_type": "json"}
                if start:
                    params["observation_start"] = start
                r = http_get("https://api.stlouisfed.org/fred/series/observations", params=params, timeout=20, tries=3)
                out = []
                for o in r.json().get("observations", []):
                    try:
                        out.append([o["date"], float(o["value"])])
                    except (KeyError, ValueError):
                        continue                         # "." marks a missing value
                return out
            params = {"id": sid}
            if start:
                params["cosd"] = start
            r = http_get("https://fred.stlouisfed.org/graph/fredgraph.csv", params=params, timeout=20, tries=2)
        out = []
        for line in r.text.strip().splitlines()[1:]:
            parts = line.split(",")
            if len(parts) < 2:
                continue
            try:
                out.append([parts[0], float(parts[1])])
            except ValueError:
                continue
        return out
    return cached(f"fred:{sid}:{start}", 6 * 3600, load, persist=True)


CURVE_IDS = [("DGS1MO", 1 / 12), ("DGS3MO", 0.25), ("DGS6MO", 0.5), ("DGS1", 1), ("DGS2", 2), ("DGS3", 3), ("DGS5", 5), ("DGS7", 7), ("DGS10", 10), ("DGS20", 20), ("DGS30", 30)]
TENORS = [t for _, t in CURVE_IDS]
TREASURY_COLS = {"1 Mo": 1 / 12, "3 Mo": 0.25, "6 Mo": 0.5, "1 Yr": 1, "2 Yr": 2, "3 Yr": 3, "5 Yr": 5, "7 Yr": 7, "10 Yr": 10, "20 Yr": 20, "30 Yr": 30}


def _curve_payload(rows: dict[str, dict[float, float]], source: str) -> dict:
    """rows: ISO date -> {tenor in years: par yield in %}. Builds what the CURVE screen expects."""
    dates = sorted(d for d, v in rows.items() if 10 in v)
    if not dates:
        raise SourceError(f"{source} returned no 10-year yield")

    def at(days_ago):
        target = (datetime.fromisoformat(dates[-1]) - timedelta(days=days_ago)).date().isoformat()
        d = max([x for x in dates if x <= target] or [dates[0]])
        return d, [[t, rows[d][t] / 100] for t in TENORS if t in rows[d]]

    def spread(a, b):
        return [[d, round(rows[d][a] - rows[d][b], 4)] for d in dates if a in rows[d] and b in rows[d]]
    d0, now = at(0)
    return {"date": d0, "now": now, "w1": at(7)[1], "m1": at(30)[1], "y1": at(365)[1],
            "spreads": {"T10Y2Y": spread(10, 2), "T10Y3M": spread(10, 0.25)},
            "hist10": [[d, rows[d][10]] for d in dates[-756:]], "source": source}


def treasury_year(year: int) -> dict[str, dict[str, float]]:
    """US Treasury's official daily par yield curve for one year: ISO date -> {column: %}."""
    def load():
        r = http_get(f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all",
                     params={"type": "daily_treasury_yield_curve", "field_tdr_date_value": year, "page": "", "_format": "csv"}, timeout=20, tries=2)
        out: dict[str, dict[str, float]] = {}
        for row in csv.DictReader(io.StringIO(r.text.lstrip("﻿"))):
            try:
                d = datetime.strptime((row.get("Date") or "").strip(), "%m/%d/%Y").date().isoformat()
            except ValueError:
                continue
            vals = {}
            for col in TREASURY_COLS:
                try:
                    vals[col] = float(row.get(col) or "")
                except ValueError:
                    pass
            if vals:
                out[d] = vals
        return out
    current = year == date.today().year
    return cached(f"ust:{year}", 3 * 3600 if current else 7 * 86400, load, persist=True)


def get_curve_history(years: int = 6) -> dict:
    """Daily US Treasury par curve (all tenors) for the last `years` years, for curve PCA and
    short-rate model fitting. Source: US Treasury (no FRED)."""
    def load():
        y0 = date.today().year
        futs = {yr: POOL.submit(treasury_year, yr) for yr in range(y0, y0 - years, -1)}
        rows: dict[str, dict[str, float]] = {}
        errors: list[str] = []
        for yr, f in futs.items():
            try:
                rows.update(f.result(timeout=60))
            except Exception as exc:
                errors.append(f"US Treasury {yr}: {type(exc).__name__}")
        if not rows:
            raise SourceError("The US Treasury yield-curve files did not answer.")
        cols = list(TREASURY_COLS)
        dates = sorted(rows)
        return {"tenors": [TREASURY_COLS[c] for c in cols], "labels": cols, "dates": dates,
                "rows": [[rows[d].get(c) for c in cols] for d in dates], "errors": errors,
                "source": "US Treasury daily par yield curve"}
    return cached(f"curvehist:{years}", 3 * 3600, load, persist=True)


def _curve_treasury(deadline: float = 35) -> dict:
    y, t0 = date.today().year, time.time()
    futs = {yr: POOL.submit(treasury_year, yr) for yr in (y, y - 1, y - 2, y - 3)}   # one request per year, in parallel
    rows: dict[str, dict[float, float]] = {}
    for yr, f in futs.items():
        try:
            data = f.result(timeout=max(1.0, deadline - (time.time() - t0)))
        except Exception as exc:
            if yr >= y - 1:                               # the two most recent years are required
                raise
            log.info("treasury %s skipped: %s", yr, exc)   # older years only feed the spread history
            continue
        for d, vals in data.items():
            rows[d] = {TREASURY_COLS[c]: v for c, v in vals.items()}
    return _curve_payload(rows, "US Treasury, daily par yield curve (official)")


def _curve_fred(deadline: float = 40) -> dict:
    start, t0 = (date.today() - timedelta(days=3 * 365 + 30)).isoformat(), time.time()
    rows: dict[str, dict[float, float]] = defaultdict(dict)
    if not FRED_KEY:                                      # all 11 tenors in one request
        try:
            with _FRED_SLOTS:
                got = fred_batch([sid for sid, _ in CURVE_IDS], start, timeout=min(25, deadline))
            for sid, t in CURVE_IDS:
                for d, v in got.get(sid, []):
                    rows[d][t] = v
            if rows:
                return _curve_payload(rows, "FRED, US Treasury par yields (daily)")
        except Exception as exc:
            log.info("fred curve batch failed: %s", exc)
    futs = {t: POOL.submit(fred_series, sid, start) for sid, t in CURVE_IDS}
    for t, f in futs.items():                             # tenors still loading at the deadline are skipped (they finish into the cache)
        try:
            for d, v in f.result(timeout=max(0.5, deadline - (time.time() - t0))):
                rows[d][t] = v
        except Exception as exc:
            log.info("fred tenor %s failed: %s", t, exc)
    return _curve_payload(rows, "FRED, US Treasury par yields (daily)")


def _curve_yahoo() -> dict:
    rows: dict[str, dict[float, float]] = defaultdict(dict)
    for sym, t in (("^IRX", 0.25), ("^FVX", 5), ("^TNX", 10), ("^TYX", 30)):
        for b in get_history(sym, "1D"):
            rows[datetime.fromtimestamp(b[0] / 1000, tz=timezone.utc).date().isoformat()][t] = b[4]
    return _curve_payload(rows, "Yahoo Finance Treasury yield indices (4 tenors only: Treasury and FRED unavailable)")


def get_curve() -> dict:
    def load():
        errors = []
        for name, fn in (("US Treasury", _curve_treasury), ("FRED", _curve_fred), ("Yahoo", _curve_yahoo)):
            try:
                return fn()
            except Exception as exc:
                errors.append(f"{name}: {type(exc).__name__}")
                log.warning("curve source %s failed: %s", name, exc)
        raise SourceError("No Treasury yield source answered (" + "; ".join(errors) + "). Try again in a minute.")
    return cached("curve", 3 * 3600, load)


MACRO = [
    ("CPIAUCSL", "CPI inflation", "yoy", "%", "https://fred.stlouisfed.org/series/CPIAUCSL"),
    ("CPILFESL", "Core CPI inflation", "yoy", "%", "https://fred.stlouisfed.org/series/CPILFESL"),
    ("PCEPILFE", "Core PCE inflation", "yoy", "%", "https://fred.stlouisfed.org/series/PCEPILFE"),
    ("UNRATE", "Unemployment rate", "level", "%", "https://fred.stlouisfed.org/series/UNRATE"),
    ("PAYEMS", "Payroll change (thousands)", "diff", "k", "https://fred.stlouisfed.org/series/PAYEMS"),
    ("A191RL1Q225SBEA", "Real GDP growth (annualised)", "level", "%", "https://fred.stlouisfed.org/series/A191RL1Q225SBEA"),
    ("DFEDTARU", "Fed funds target (upper)", "level", "%", "https://fred.stlouisfed.org/series/DFEDTARU"),
    ("ICSA", "Initial jobless claims", "level_k", "k", "https://fred.stlouisfed.org/series/ICSA"),
    ("UMCSENT", "Consumer sentiment (UMich)", "level", "", "https://fred.stlouisfed.org/series/UMCSENT"),
    ("BAMLH0A0HYM2", "High-yield credit spread", "level", "%", "https://fred.stlouisfed.org/series/BAMLH0A0HYM2"),
    ("T10Y2Y", "10y minus 2y Treasury", "level", "%", "https://fred.stlouisfed.org/series/T10Y2Y"),
    ("DCOILWTICO", "WTI crude oil", "level", "$", "https://fred.stlouisfed.org/series/DCOILWTICO"),
]


def get_macro() -> list[dict]:
    def load():
        start = (date.today() - timedelta(days=6 * 365)).isoformat()
        futs = {m[0]: POOL.submit(fred_series, m[0], start) for m in MACRO}
        out = []
        for sid, label, kind, unit, url in MACRO:
            try:
                s = futs[sid].result(timeout=40)
            except Exception:
                s = []
            if len(s) < 3:
                continue
            vals = [v for _, v in s]
            dates = [d for d, _ in s]
            if kind == "yoy":
                lag = 12
                ser = [[dates[i], (vals[i] / vals[i - lag] - 1) * 100] for i in range(lag, len(vals))]
            elif kind == "diff":
                ser = [[dates[i], vals[i] - vals[i - 1]] for i in range(1, len(vals))]
            elif kind == "level_k":
                ser = [[d, v / 1000] for d, v in s]
            else:
                ser = s
            if len(ser) < 2:
                continue
            out.append({"id": sid, "label": label, "unit": unit, "date": ser[-1][0], "value": round(ser[-1][1], 3), "prior": round(ser[-2][1], 3),
                        "history": [[d, round(v, 3)] for d, v in ser[-60:]] if len(ser) > 60 else [[d, round(v, 3)] for d, v in ser], "url": url})
        return out
    return cached("macro", 6 * 3600, load)


# Short-term rates for FX carry: Fed and ECB from FRED; others OECD 3-month interbank rates (monthly).
RATE_SOURCES = {"USD": "DFEDTARU", "EUR": "ECBDFR", "GBP": "IR3TIB01GBM156N", "JPY": "IR3TIB01JPM156N", "CHF": "IR3TIB01CHM156N",
                "CAD": "IR3TIB01CAM156N", "AUD": "IR3TIB01AUM156N", "CNY": "IR3TIB01CNM156N"}
RATE_FALLBACK = {"USD": 4.0, "EUR": 2.0, "GBP": 3.75, "JPY": 0.75, "CHF": 0.0, "CAD": 2.5, "AUD": 3.6, "CNY": 1.4, "MNT": 12.5}


def get_fx_rates() -> dict:
    def load():
        start = (date.today() - timedelta(days=400)).isoformat()
        futs = {c: POOL.submit(fred_series, sid, start) for c, sid in RATE_SOURCES.items()}
        out = {}
        for c, sid in RATE_SOURCES.items():
            try:
                s = futs[c].result(timeout=30)
            except Exception:
                s = []
            if s:
                out[c] = {"rate": s[-1][1] / 100, "date": s[-1][0], "source": f"FRED {sid}"}
            else:
                out[c] = {"rate": RATE_FALLBACK[c] / 100, "date": None, "source": "fallback (edit if out of date)"}
        out["MNT"] = {"rate": RATE_FALLBACK["MNT"] / 100, "date": None, "source": "Bank of Mongolia policy rate (set in server; edit if changed)"}
        return out
    return cached("fxrates", 12 * 3600, load)


# =============================================================================
# BMKT: bond-market monitor (sovereigns, credit spreads, inflation, term premium)
# =============================================================================
# Sovereign 10-year yields: OECD long-term interest rates (monthly) via FRED.
BOND_SOVEREIGNS = [  # code, name, region
    ("US", "United States", "Americas"), ("CA", "Canada", "Americas"), ("MX", "Mexico", "Americas"),
    ("DE", "Germany", "Europe"), ("FR", "France", "Europe"), ("IT", "Italy", "Europe"), ("ES", "Spain", "Europe"),
    ("PT", "Portugal", "Europe"), ("GR", "Greece", "Europe"), ("NL", "Netherlands", "Europe"), ("IE", "Ireland", "Europe"),
    ("GB", "United Kingdom", "Europe"), ("CH", "Switzerland", "Europe"), ("SE", "Sweden", "Europe"), ("NO", "Norway", "Europe"),
    ("PL", "Poland", "Europe"), ("JP", "Japan", "Asia-Pacific"), ("KR", "South Korea", "Asia-Pacific"),
    ("AU", "Australia", "Asia-Pacific"), ("NZ", "New Zealand", "Asia-Pacific"), ("ZA", "South Africa", "Africa"),
]
# US daily series: real yields, breakevens, term premium, policy, ICE BofA option-adjusted spreads.
BOND_SERIES = {
    "DGS3MO": "3-month Treasury", "DGS2": "2-year Treasury", "DGS10": "10-year Treasury", "DGS30": "30-year Treasury",
    "T10Y3M": "10y − 3m spread", "T10Y2Y": "10y − 2y spread",
    "DFII5": "5-year TIPS real yield", "DFII10": "10-year TIPS real yield",
    "T5YIE": "5-year breakeven inflation", "T10YIE": "10-year breakeven inflation", "T5YIFR": "5y5y forward inflation",
    "THREEFYTP10": "10-year term premium (Kim–Wright)", "DFEDTARU": "Fed funds target (upper)", "DFEDTARL": "Fed funds target (lower)", "EFFR": "Effective fed funds rate", "SOFR": "SOFR",
    "BAMLC0A0CM": "US investment grade (all)", "BAMLC0A1CAAA": "AAA", "BAMLC0A2CAA": "AA", "BAMLC0A3CA": "A", "BAMLC0A4CBBB": "BBB",
    "BAMLH0A0HYM2": "US high yield (all)", "BAMLH0A1HYBB": "BB", "BAMLH0A2HYB": "B", "BAMLH0A3HYC": "CCC & lower",
    "BAMLEMCBPIOAS": "Emerging-market corporates", "BAMLHE00EHYIOAS": "Euro high yield",
    "BAMLC0A0CMEY": "US IG effective yield", "BAMLH0A0HYM2EY": "US HY effective yield",
}


# FOMC decision days (second day of each meeting). Past ones stay in the list: the odds calculation needs to know
# which months contain a meeting. 2027: revised tentative schedule of Nov 12, 2026 (October 26-27 has no policy
# decision; the December meeting moved to November 16-17). Edit here when the Fed confirms or changes dates.
FOMC_DECISIONS = ["2026-01-28", "2026-03-18", "2026-04-29", "2026-06-17", "2026-07-29", "2026-09-16", "2026-10-28", "2026-12-09",
                  "2027-01-27", "2027-03-17", "2027-04-28", "2027-06-09", "2027-07-28", "2027-09-15", "2027-11-17", "2028-01-26"]
FOMC_SOURCE = "federalreserve.gov FOMC calendar (2027 revised Nov 12, 2026; tentative until confirmed)"


def _thin(series: list[list], daily_keep: int = 300) -> list[list]:
    """Keep the last `daily_keep` points as they are and every 5th point before: smaller payload, same shape."""
    if len(series) <= daily_keep:
        return series
    head, tail = series[:-daily_keep], series[-daily_keep:]
    return head[::5] + tail


_BOND_POOL = ThreadPoolExecutor(max_workers=3, thread_name_prefix="agula-bonds")   # own threads: never starves the curve, quotes or macro
_BOND = {"lock": threading.Lock(), "thread": None, "series": {}, "sov": {}, "missing": [], "errors": [], "done": False,
         "started": 0.0, "finished": 0.0}
BOND_TTL = 2 * 3600


def fred_batch(ids: list[str], start: str | None = None, timeout: float = 25, cosd: str | None = None) -> dict[str, list[list]]:
    """Several FRED series in ONE request (fredgraph.csv?id=A,B,C): far fewer round trips than one per series.
    Every series found is also stored under fred_series' cache key, so later single lookups are instant.
    cosd (optional) asks FRED to start there; it is needed for series FRED only serves a window of (ICE BofA)."""
    params = {"id": ",".join(ids)}
    if cosd:
        params["cosd"] = ",".join([cosd] * len(ids))
    r = http_get("https://fred.stlouisfed.org/graph/fredgraph.csv", params=params, timeout=timeout, tries=2)
    lines = r.text.lstrip("﻿").strip().splitlines()
    if not lines:
        return {}
    head = [h.strip() for h in lines[0].split(",")]
    cols = head[1:]
    if not cols or not set(cols) & set(ids):
        raise SourceError("FRED returned an unexpected file (no series columns).")
    out: dict[str, list[list]] = {c: [] for c in cols}
    for line in lines[1:]:
        parts = line.split(",")
        d = parts[0]
        if start and d < start:
            continue
        for k, c in enumerate(cols, start=1):
            if k < len(parts):
                try:
                    out[c].append([d, float(parts[k])])
                except ValueError:
                    pass                                         # "" or "." = no observation that day
    now = time.time()
    for c, s in out.items():
        if s:
            _CACHE[f"fred:{c}:{start}"] = (now, s)
    return {c: s for c, s in out.items() if s}


_FRED_DOWN = {"until": 0.0}


def _fred_many(ids: list[str], start: str, sink, chunk: int = 10, deadline: float = 120, cosd: str | None = None) -> list[str]:
    """Fetch ids in batches; a batch that fails is retried one series at a time. Calls sink(id, series) as data
    arrives (so a partial answer can be served early). Returns the error messages met on the way."""
    errors: list[str] = []
    t0 = time.time()
    todo = [i for i in ids]
    cached_hits = [i for i in todo if (h := _CACHE.get(f"fred:{i}:{start}")) and time.time() - h[0] < 6 * 3600 and h[1]]
    for i in cached_hits:
        sink(i, _CACHE[f"fred:{i}:{start}"][1])
    todo = [i for i in todo if i not in cached_hits]
    batches = [todo[k:k + chunk] for k in range(0, len(todo), chunk)] if not FRED_KEY else []
    singles = list(todo) if FRED_KEY else []

    def run_batch(b):
        if _FRED_DOWN["until"] > time.time():
            return []                                            # FRED unreachable from this server: don't wait on it again
        try:
            with _FRED_SLOTS:
                got = fred_batch(b, start, cosd=cosd)
        except Exception as exc:
            errors.append(f"FRED batch: {type(exc).__name__}: {str(exc)[:120]}")
            if isinstance(exc, (requests.Timeout, requests.ConnectionError)):
                _FRED_DOWN["until"] = time.time() + 15 * 60      # blocked, firewalled or timing out: give up for 15 minutes
                return []
            return b                                             # fall back to one request per series
        for sid, s in got.items():
            sink(sid, s)
        return [sid for sid in b if sid not in got]

    for left in _BOND_POOL.map(run_batch, batches):
        singles.extend(left)
    def run_single(sid):
        if time.time() - t0 > deadline or _FRED_DOWN["until"] > time.time():
            return
        try:
            s = fred_series(sid, start)
        except Exception as exc:
            errors.append(f"FRED {sid}: {type(exc).__name__}")
            return
        if s:
            sink(sid, s)
    list(_BOND_POOL.map(run_single, singles))
    return errors


def ICE_START() -> str:
    """First date inside FRED's 3-year window for ICE BofA series (a few days of margin)."""
    return (date.today() - timedelta(days=3 * 365 - 10)).isoformat()


def _ice_rescue(ids: list[str], sink) -> list[str]:
    """Last tries for ICE BofA series: plain CSV with no start date (FRED returns whatever window it allows),
    then FRED's official API when FRED_API_KEY is set."""
    errors: list[str] = []
    if _FRED_DOWN["until"] > time.time():
        return errors
    for sid in ids:
        try:
            with _FRED_SLOTS:
                r = http_get("https://fred.stlouisfed.org/graph/fredgraph.csv", params={"id": sid}, timeout=20, tries=1)
            lines = r.text.lstrip("\ufeff").strip().splitlines()
            out = []
            for line in lines[1:]:
                parts = line.split(",")
                try:
                    out.append([parts[0], float(parts[1])])
                except (IndexError, ValueError):
                    pass
            if out:
                sink(sid, out)
                continue
            errors.append(f"FRED {sid}: empty file")
        except Exception as exc:
            errors.append(f"FRED {sid} (no start): {type(exc).__name__}")
        if FRED_KEY:
            try:
                s = fred_series(sid, ICE_START())
                if s:
                    sink(sid, s)
            except Exception as exc:
                errors.append(f"FRED API {sid}: {type(exc).__name__}")
    return errors


# -----------------------------------------------------------------------------
# Non-FRED sources for the bond monitor. Some hosts cannot reach FRED at all; the
# US Treasury (nominal and real par curves) and the New York Fed (EFFR, SOFR and
# the target range) then fill the core series.
# -----------------------------------------------------------------------------
NYFED = "https://markets.newyorkfed.org/api/rates"


def nyfed_rates(days: int = 3 * 366) -> dict[str, list[list]]:
    """EFFR, SOFR and the FOMC target range (daily) from the New York Fed's public API."""
    def load():
        start, end = (date.today() - timedelta(days=days)).isoformat(), date.today().isoformat()
        out: dict[str, list[list]] = {"EFFR": [], "SOFR": [], "DFEDTARL": [], "DFEDTARU": []}
        for kind, path in (("EFFR", "unsecured/effr"), ("SOFR", "secured/sofr")):
            try:
                r = http_get(f"{NYFED}/{path}/search.json", params={"startDate": start, "endDate": end}, timeout=20, tries=2)
                rows = r.json().get("refRates", [])
            except Exception as exc:
                log.info("nyfed %s failed: %s", kind, exc)
                continue
            for x in sorted(rows, key=lambda x: x.get("effectiveDate", "")):
                d = x.get("effectiveDate")
                try:
                    out[kind].append([d, float(x["percentRate"])])
                except (KeyError, TypeError, ValueError):
                    continue
                if kind == "EFFR":
                    try:
                        out["DFEDTARL"].append([d, float(x["targetRateFrom"])])
                        out["DFEDTARU"].append([d, float(x["targetRateTo"])])
                    except (KeyError, TypeError, ValueError):
                        pass
        if not out["EFFR"] and not out["SOFR"]:
            raise SourceError("The New York Fed's rates API did not answer.")
        return out
    return cached("nyfed:rates", 6 * 3600, load, persist=True)


def treasury_real_year(year: int) -> dict[str, dict[float, float]]:
    """US Treasury's daily par REAL yield curve (TIPS) for one year: ISO date -> {tenor in years: %}."""
    def load():
        r = http_get(f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{year}/all",
                     params={"type": "daily_treasury_real_yield_curve", "field_tdr_date_value": year, "page": "", "_format": "csv"}, timeout=20, tries=2)
        out: dict[str, dict[float, float]] = {}
        for row in csv.DictReader(io.StringIO(r.text.lstrip("\ufeff"))):
            try:
                d = datetime.strptime((row.get("Date") or "").strip(), "%m/%d/%Y").date().isoformat()
            except ValueError:
                continue
            vals = {}
            for col, v in row.items():
                m = re.match(r"\s*(\d+)\s*YR", col or "", re.I)
                if m:
                    try:
                        vals[float(m.group(1))] = float(v)
                    except (TypeError, ValueError):
                        pass
            if vals:
                out[d] = vals
        return out
    current = year == date.today().year
    return cached(f"ustreal:{year}", 3 * 3600 if current else 7 * 86400, load, persist=True)


def bond_fallback_series(years: int = 5) -> tuple[dict[str, list[list]], list[str]]:
    """Core bond series built without FRED. Returns (series, errors)."""
    out: dict[str, list[list]] = {}
    errors: list[str] = []
    y0 = date.today().year
    nom: dict[str, dict[float, float]] = {}
    real: dict[str, dict[float, float]] = {}
    for yr in range(y0, y0 - years, -1):
        try:
            for d, vals in treasury_year(yr).items():
                nom[d] = {TREASURY_COLS[c]: v for c, v in vals.items() if c in TREASURY_COLS}
        except Exception as exc:
            if yr >= y0 - 1:
                errors.append(f"US Treasury {yr}: {type(exc).__name__}")
        try:
            real.update(treasury_real_year(yr))
        except Exception as exc:
            if yr >= y0 - 1:
                errors.append(f"US Treasury real {yr}: {type(exc).__name__}")
    days = sorted(nom)
    pick = lambda t: [[d, nom[d][t]] for d in days if t in nom[d]]
    for sid, t in (("DGS3MO", 0.25), ("DGS2", 2), ("DGS10", 10), ("DGS30", 30)):
        out[sid] = pick(t)
    out["T10Y2Y"] = [[d, round(nom[d][10] - nom[d][2], 4)] for d in days if 10 in nom[d] and 2 in nom[d]]
    out["T10Y3M"] = [[d, round(nom[d][10] - nom[d][0.25], 4)] for d in days if 10 in nom[d] and 0.25 in nom[d]]
    rdays = sorted(real)
    for sid, t in (("DFII5", 5.0), ("DFII10", 10.0)):
        out[sid] = [[d, real[d][t]] for d in rdays if t in real[d]]
    for sid, t in (("T5YIE", 5.0), ("T10YIE", 10.0)):       # breakeven ≈ nominal par yield − real par yield
        out[sid] = [[d, round(nom[d][t] - real[d][t], 4)] for d in rdays if t in real[d] and d in nom and t in nom[d]]
    be5, be10 = dict(map(tuple, out.get("T5YIE", []))), out.get("T10YIE", [])
    out["T5YIFR"] = [[d, round(2 * v - be5[d], 4)] for d, v in be10 if d in be5]   # 5y5y forward ≈ 2 × 10y breakeven − 5y breakeven
    try:
        out.update(nyfed_rates())
    except Exception as exc:
        errors.append(f"New York Fed: {type(exc).__name__}")
    return {k: v for k, v in out.items() if v}, errors


# Sovereign 10-year yields without FRED: the ECB (EU members, "convergence" long-term rates) and the
# OECD's own SDMX API (everyone else); the US from the Treasury curve. Term premium: the Fed Board.
ECB_IRS = "https://data-api.ecb.europa.eu/service/data/IRS/M.{areas}.L.L40.CI.0000..N.Z"   # any currency: SE and PL report in SEK / PLN
OECD_FINMARK = "https://sdmx.oecd.org/public/rest/data/OECD.SDD.STES,DSD_STES@DF_FINMARK,/{areas}.M.IRLT.PA....."
ISO3 = {"US": "USA", "CA": "CAN", "MX": "MEX", "DE": "DEU", "FR": "FRA", "IT": "ITA", "ES": "ESP", "PT": "PRT", "GR": "GRC", "NL": "NLD",
        "IE": "IRL", "GB": "GBR", "CH": "CHE", "SE": "SWE", "NO": "NOR", "PL": "POL", "JP": "JPN", "KR": "KOR", "AU": "AUS", "NZ": "NZL", "ZA": "ZAF"}
ECB_AREAS = ["DE", "FR", "IT", "ES", "PT", "GR", "NL", "IE", "SE", "PL"]
FED_TP_PAGE = "https://www.federalreserve.gov/data/three-factor-nominal-term-structure-model.htm"


def _sdmx_csv(text: str, area_col: str = "REF_AREA") -> dict[str, list[list]]:
    """SDMX-CSV (ECB csvdata, OECD csv): area -> [[YYYY-MM-01, value]]. Finds columns by name, any delimiter."""
    text = text.lstrip("﻿")
    first = text.split("\n", 1)[0]
    delim = ";" if first.count(";") > first.count(",") else ","
    rows = csv.reader(io.StringIO(text), delimiter=delim)
    head = [h.strip() for h in next(rows, [])]
    def col(*names):
        for n in names:
            for i, h in enumerate(head):
                if h == n or h.split(":")[0].strip() == n:
                    return i
        return None
    ia, it, iv = col(area_col), col("TIME_PERIOD"), col("OBS_VALUE")
    if None in (ia, it, iv):
        raise SourceError("unexpected SDMX file (no REF_AREA / TIME_PERIOD / OBS_VALUE columns)")
    out: dict[str, list[list]] = defaultdict(list)
    for r in rows:
        try:
            area, per, v = r[ia].split(":")[0].strip(), r[it].strip(), float(r[iv])
        except (IndexError, ValueError):
            continue
        if not math.isfinite(v):
            continue
        if re.match(r"^\d{4}-\d{2}$", per):
            per += "-01"
        if re.match(r"^\d{4}-\d{2}-\d{2}$", per):
            out[area].append([per, v])
    return {a: sorted(v) for a, v in out.items()}


def sovereign_fallback(start_month: str) -> tuple[dict[str, tuple[list[list], str]], list[str]]:
    """Two-letter country code -> (monthly 10-year yield, source), without FRED. Returns (series, errors)."""
    def load():
        got: dict[str, list[list]] = {}
        src: dict[str, str] = {}
        errs: list[str] = []
        try:
            r = http_get(ECB_IRS.format(areas="+".join(ECB_AREAS)), params={"format": "csvdata", "startPeriod": start_month[:7]},
                         headers={**UA, "Accept": "text/csv"}, timeout=25, tries=2)
            for a, sr in _sdmx_csv(r.text).items():
                if a in ECB_AREAS and sr:
                    got[a], src[a] = sr, "ECB"
        except Exception as exc:
            errs.append(f"ECB: {type(exc).__name__}")
        need = [c for c in ISO3 if c not in got and c != "US"]
        if need:
            back = {v: k for k, v in ISO3.items()}
            for fmt in ("csvfile", "csv"):
                try:
                    r = http_get(OECD_FINMARK.format(areas="+".join(ISO3[c] for c in need)), params={"startPeriod": start_month[:7], "format": fmt},
                                 headers={**UA, "Accept": "text/csv"}, timeout=30, tries=1)
                    for a, sr in _sdmx_csv(r.text).items():
                        if a in back and sr and back[a] not in got:
                            got[back[a]], src[back[a]] = sr, "OECD"
                    break
                except Exception as exc:
                    errs.append(f"OECD ({fmt}): {type(exc).__name__}")
        if not got:
            raise SourceError("; ".join(errs) or "no sovereign data")
        return {"series": got, "src": src, "errors": errs}
    try:
        j = cached(f"sovfb:{start_month[:7]}", 24 * 3600, load, persist=True)
        return {c: (v, j["src"].get(c, "OECD")) for c, v in j["series"].items()}, j["errors"]
    except Exception as exc:
        return {}, [str(exc)[:200]]


def fed_term_premium(start: str) -> list[list]:
    """Kim–Wright 10-year term premium from the Fed Board's CSV (the page links the current file)."""
    def load():
        page = http_get(FED_TP_PAGE, timeout=20, tries=2).text
        links = re.findall(r'href="([^"]+\.csv[^"]*)"', page, re.I)
        if not links:
            raise SourceError("Fed term-premium page has no CSV link")
        url = links[0] if links[0].startswith("http") else "https://www.federalreserve.gov" + ("" if links[0].startswith("/") else "/data/") + links[0]
        lines = http_get(url, timeout=30, tries=2).text.lstrip("﻿").splitlines()
        hi = next((i for i, l in enumerate(lines[:40]) if re.match(r'^"?(date|series description)', l, re.I)), None)
        if hi is None:
            raise SourceError("Fed term-premium CSV: header row not found")
        head = [h.strip().strip('"') for h in next(csv.reader([lines[hi]]))]
        k = next((i for i, h in enumerate(head) if re.search(r"(TP|term premium).*\b10\b|^TPY?10$|THREEFYTP10", h, re.I)), None)
        if k is None:
            raise SourceError("Fed term-premium CSV: no 10-year term premium column")
        out = []
        for row in csv.reader(lines[hi + 1:]):
            try:
                d = row[0].strip()
                d = datetime.strptime(d, "%m/%d/%Y").date().isoformat() if "/" in d else d
                out.append([d, float(row[k])])
            except (IndexError, ValueError):
                continue
        return out
    s = cached("fedtp10", 24 * 3600, load, persist=True)
    return [p for p in s if p[0] >= start]


def _monthly_avg(series: list[list]) -> list[list]:
    acc: dict[str, list[float]] = defaultdict(list)
    for d, v in series:
        acc[d[:7]].append(v)
    return [[m + "-01", round(sum(v) / len(v), 4)] for m, v in sorted(acc.items())]


# Daily benchmark yields and credit spreads that don't come from FRED. These are extra series on top of
# BOND_SERIES (FRED is never asked for them), so they load on every host.
BOND_EXTRA = {
    "EA10AAA": "Euro area 10y govt yield, AAA issuers (ECB curve)", "EA10ALL": "Euro area 10y govt yield, all issuers (ECB curve)",
    "EA10SPR": "Euro area 10y: all issuers − AAA", "GB5": "UK 5y gilt (BoE zero-coupon)", "GB10": "UK 10y gilt (BoE zero-coupon)",
    "JP2": "Japan 2y JGB (MOF)", "JP10": "Japan 10y JGB (MOF)", "JP30": "Japan 30y JGB (MOF)",
    "GZSPREAD": "Gilchrist–Zakrajšek US corporate spread", "EBP": "Excess bond premium", "EBPPROB": "Recession probability (EBP model, 12m ahead)",
}
EXTRA_SRC = {"EA10AAA": "ECB", "EA10ALL": "ECB", "EA10SPR": "ECB", "GB5": "Bank of England", "GB10": "Bank of England",
             "JP2": "Japan MOF", "JP10": "Japan MOF", "JP30": "Japan MOF", "GZSPREAD": "Federal Reserve Board (EBP)",
             "EBP": "Federal Reserve Board (EBP)", "EBPPROB": "Federal Reserve Board (EBP)"}
ECB_YC = "https://data-api.ecb.europa.eu/service/data/YC/B.U2.EUR.4F.G_N_A+G_N_C.SV_C_YM.SR_10Y"
BOE_IADB = "https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp"
MOF_JGB = "https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/"
FED_EBP = "https://www.federalreserve.gov/econres/notes/feds-notes/ebp_csv.csv"
BROWSER_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36"}


def _wide_csv(text: str, cols: dict[str, str]) -> dict[str, list[list]]:
    """CSV with a 'Date'/'DATE'/'date' header row somewhere and one column per series: {our_id: header} -> {our_id: [[ISO date, value]]}.
    Reads dates as YYYY-MM-DD, YYYY/M/D or DD Mon YYYY; skips notes, blanks and '-' cells."""
    lines = text.lstrip("\ufeff").splitlines()
    hi = next((i for i, l in enumerate(lines[:60]) if re.match(r'^"?date"?,', l, re.I)), None)
    if hi is None:
        raise SourceError("CSV header row (Date, ...) not found")
    head = [h.strip().strip('"') for h in next(csv.reader([lines[hi]]))]
    idx = {k: head.index(h) for k, h in cols.items() if h in head}
    if not idx:
        raise SourceError(f"CSV has none of the columns {', '.join(cols.values())}")
    out: dict[str, list[list]] = {k: [] for k in idx}
    for row in csv.reader(lines[hi + 1:]):
        if not row:
            continue
        d = row[0].strip()
        try:
            if re.match(r"^\d{4}-\d{2}-\d{2}$", d):
                iso = d
            elif re.match(r"^\d{4}/\d{1,2}/\d{1,2}$", d):
                iso = datetime.strptime(d, "%Y/%m/%d").date().isoformat()
            elif re.match(r"^\d{1,2} [A-Za-z]{3} \d{4}$", d):
                iso = datetime.strptime(d, "%d %b %Y").date().isoformat()
            else:
                continue
        except ValueError:
            continue
        for k, i in idx.items():
            try:
                v = float(row[i])
            except (IndexError, ValueError):
                continue
            if math.isfinite(v):
                out[k].append([iso, v])
    return {k: sorted({p[0]: p for p in v}.values()) for k, v in out.items() if v}


def ecb_euro_curve(start: str) -> dict[str, list[list]]:
    """ECB euro-area government yield curves, 10y spot: AAA issuers vs all issuers, and the gap (a euro sovereign credit spread)."""
    def load():
        r = http_get(ECB_YC, params={"format": "csvdata", "startPeriod": start}, headers={**UA, "Accept": "text/csv"}, timeout=40, tries=2)
        got = _sdmx_csv(r.text, area_col="INSTRUMENT_FM")
        aaa, allc = got.get("G_N_A", []), got.get("G_N_C", [])
        if not aaa and not allc:
            raise SourceError("ECB yield-curve file had no 10y rows")
        m = dict(map(tuple, aaa))
        return {"EA10AAA": aaa, "EA10ALL": allc, "EA10SPR": [[d, round(v - m[d], 4)] for d, v in allc if d in m]}
    return {k: v for k, v in cached(f"ecbyc10:{start[:7]}", 12 * 3600, load, persist=True).items() if v}


def boe_gilts(start: str) -> dict[str, list[list]]:
    """Bank of England nominal zero-coupon gilt yields (5y, 10y), daily, from the IADB CSV service."""
    def load():
        d0 = datetime.strptime(start, "%Y-%m-%d").strftime("%d/%b/%Y")
        r = http_get(BOE_IADB, params={"csv.x": "yes", "Datefrom": d0, "Dateto": "now", "SeriesCodes": "IUDSNZC,IUDMNZC",
                                       "CSVF": "TN", "UsingCodes": "Y", "VPD": "Y", "VFD": "N"}, headers=BROWSER_UA, timeout=40, tries=2)
        return _wide_csv(r.text, {"GB5": "IUDSNZC", "GB10": "IUDMNZC"})
    return cached(f"boegilt:{start[:7]}", 12 * 3600, load, persist=True)


def mof_jgb(start: str) -> dict[str, list[list]]:
    """Japan Ministry of Finance JGB benchmark yields (2y, 10y, 30y): the history file (to last month) + the current month."""
    def load():
        cols = {"JP2": "2Y", "JP10": "10Y", "JP30": "30Y"}
        hist = _wide_csv(http_get(MOF_JGB + "historical/jgbcme_all.csv", headers=BROWSER_UA, timeout=60, tries=2).text, cols)
        try:
            cur = _wide_csv(http_get(MOF_JGB + "jgbcme.csv", headers=BROWSER_UA, timeout=30, tries=2).text, cols)
        except Exception:
            cur = {}
        out = {}
        for k in cols:
            pts = {p[0]: p for p in hist.get(k, []) + cur.get(k, [])}
            out[k] = [p for d, p in sorted(pts.items()) if d >= start]
        return {k: v for k, v in out.items() if v}
    return cached(f"mofjgb:{start[:7]}", 12 * 3600, load, persist=True)


def fed_ebp() -> dict[str, list[list]]:
    """Gilchrist–Zakrajšek spread, excess bond premium and the implied 12-month recession probability (monthly, Fed Board)."""
    def load():
        got = _wide_csv(http_get(FED_EBP, headers=BROWSER_UA, timeout=30, tries=2).text, {"GZSPREAD": "gz_spread", "EBP": "ebp", "EBPPROB": "est_prob"})
        if "EBPPROB" in got:
            got["EBPPROB"] = [[d, round(v * 100, 2)] for d, v in got["EBPPROB"]]     # probability -> percent
        return got
    return cached("fedebp", 24 * 3600, load, persist=True)


EXTRA_LOADERS = [("ECB yield curve", ecb_euro_curve), ("Bank of England", boe_gilts), ("Japan MOF", mof_jgb), ("Fed EBP", lambda start: fed_ebp())]


FALLBACK_SRC = {"DGS3MO": "US Treasury par curve", "DGS2": "US Treasury par curve", "DGS10": "US Treasury par curve", "DGS30": "US Treasury par curve",
                "T10Y2Y": "US Treasury par curve", "T10Y3M": "US Treasury par curve", "DFII5": "US Treasury real par curve",
                "DFII10": "US Treasury real par curve", "T5YIE": "Treasury nominal − real par yield", "T10YIE": "Treasury nominal − real par yield", "T5YIFR": "Treasury nominal − real par yield",
                "EFFR": "New York Fed", "SOFR": "New York Fed", "DFEDTARL": "New York Fed", "DFEDTARU": "New York Fed"}


# -----------------------------------------------------------------------------
# Money markets (MMKT): overnight benchmark rates and funding gauges, straight from
# the central banks, no FRED. New York Fed (SOFR with its percentiles and volume,
# BGCR, TGCR, EFFR, OBFR, target range, ON RRP take-up), ECB (€STR with its 25th and
# 75th percentiles, deposit facility rate), Bank of England (SONIA, Bank Rate) and
# Bank of Japan (uncollateralized overnight call rate, the TONA). Every source loads
# on its own: one that fails is listed in "errors" and the rest still answer.
# -----------------------------------------------------------------------------
ECB_API = "https://data-api.ecb.europa.eu/service/data"
BOE_IADB = "https://www.bankofengland.co.uk/boeapps/database/_iadb-fromshowcolumns.asp"
BOJ_API = "https://www.stat-search.boj.or.jp/api/v1/getDataCode"
BROWSER_UA = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
              "Accept": "text/csv,application/json,text/plain,*/*"}
# Bank of Japan policy rate (the target for the uncollateralized overnight call rate), by the
# date it took effect. The BoJ's API has no clean policy-rate series, so this table is kept by
# hand: add a row after each change. The screen warns when TONA drifts away from it for weeks.
BOJ_POLICY = [("2016-02-16", -0.10), ("2024-03-21", 0.05), ("2024-08-01", 0.25), ("2025-01-27", 0.50),
              ("2025-12-22", 0.75), ("2026-06-17", 1.00), ("2026-09-22", 1.25)]
BOJ_POLICY_CHECKED = "2026-12-11"


def _mm_nyfed(days: int) -> dict[str, list[list]]:
    start, end = (date.today() - timedelta(days=days)).isoformat(), date.today().isoformat()
    out: dict[str, list[list]] = {}
    pct_fields = (("p1", "percentPercentile1"), ("p25", "percentPercentile25"), ("p75", "percentPercentile75"), ("p99", "percentPercentile99"))
    for path in ("secured/all", "unsecured/all"):
        r = http_get(f"{NYFED}/{path}/search.json", params={"startDate": start, "endDate": end}, timeout=25, tries=2)
        for x in sorted(r.json().get("refRates", []), key=lambda x: x.get("effectiveDate", "")):
            d, kind = x.get("effectiveDate"), str(x.get("type") or "").upper()
            if not d or kind not in ("SOFR", "BGCR", "TGCR", "EFFR", "OBFR"):
                continue
            try:
                out.setdefault(kind, []).append([d, float(x["percentRate"])])
            except (KeyError, TypeError, ValueError):
                continue
            for key, f in pct_fields:
                if x.get(f) is not None:
                    try:
                        out.setdefault(f"{kind}_{key}", []).append([d, float(x[f])])
                    except (TypeError, ValueError):
                        pass
            if x.get("volumeInBillions") is not None:
                try:
                    out.setdefault(f"{kind}_VOL", []).append([d, float(x["volumeInBillions"])])
                except (TypeError, ValueError):
                    pass
            if kind == "EFFR":
                try:
                    out.setdefault("FED_LO", []).append([d, float(x["targetRateFrom"])])
                    out.setdefault("FED_HI", []).append([d, float(x["targetRateTo"])])
                except (KeyError, TypeError, ValueError):
                    pass
    if not out.get("SOFR") and not out.get("EFFR"):
        raise SourceError("The New York Fed's reference-rate API returned no data.")
    return out


def _mm_nyfed_rrp(days: int) -> list[list]:
    """Overnight reverse repo take-up ($bn) from the New York Fed's operations API."""
    start, end = (date.today() - timedelta(days=days)).isoformat(), date.today().isoformat()
    r = http_get("https://markets.newyorkfed.org/api/rp/reverserepo/propositions/search.json",
                 params={"startDate": start, "endDate": end}, timeout=25, tries=2)
    j = r.json()
    ops = (j.get("repo") or {}).get("operations") or j.get("operations") or []
    by_day: dict[str, float] = {}
    for op in ops:
        d = op.get("operationDate")
        amt = op.get("totalAmtAccepted")
        if not d or amt is None:
            continue
        try:
            by_day[d] = by_day.get(d, 0.0) + float(amt) / 1e9
        except (TypeError, ValueError):
            continue
    return [[d, round(v, 3)] for d, v in sorted(by_day.items())]


def _ecb_series(flow_key: str, start: str) -> list[list]:
    """One ECB Data Portal series as [[ISO date, value]]. flow_key is e.g. 'EST/B.EU000A2X2A25.WT'."""
    r = http_get(f"{ECB_API}/{flow_key}", params={"format": "csvdata", "startPeriod": start, "detail": "dataonly"},
                 timeout=25, tries=2, headers=BROWSER_UA)
    rows = []
    for row in csv.DictReader(io.StringIO(r.text.lstrip("﻿"))):
        d, v = (row.get("TIME_PERIOD") or "").strip(), (row.get("OBS_VALUE") or "").strip()
        if re.match(r"^\d{4}-\d{2}-\d{2}$", d) and v:
            try:
                rows.append([d, float(v)])
            except ValueError:
                pass
    rows.sort()
    if not rows:
        raise SourceError(f"ECB {flow_key}: no observations.")
    return rows


def _boe_parse(text: str) -> dict[str, list[list]]:
    """Parse an IADB CSV (CSVF=TN: a DATE column then one column per series code)."""
    if "<html" in text[:500].lower():
        raise SourceError("The Bank of England database returned a web page instead of data.")
    out: dict[str, list[list]] = {}
    for row in csv.DictReader(io.StringIO(text.lstrip("﻿"))):
        raw = (row.get("DATE") or row.get("Date") or "").strip()
        d = None
        for fmt in ("%d %b %Y", "%d/%b/%Y", "%Y-%m-%d", "%d/%m/%Y"):
            try:
                d = datetime.strptime(raw, fmt).date().isoformat()
                break
            except ValueError:
                continue
        if not d:
            continue
        for col, v in row.items():
            if not col or col.upper() == "DATE":
                continue
            try:
                out.setdefault(col.strip(), []).append([d, float(v)])
            except (TypeError, ValueError):
                pass
    for v in out.values():
        v.sort()
    return out


def _mm_boe(days: int) -> dict[str, list[list]]:
    start = (date.today() - timedelta(days=days)).strftime("%d/%b/%Y")
    r = http_get(BOE_IADB, params={"csv.x": "yes", "SeriesCodes": "IUDSOIA,IUDBEDR", "UsingCodes": "Y", "CSVF": "TN",
                                   "Datefrom": start, "Dateto": "now"}, timeout=25, tries=2, headers=BROWSER_UA)
    out = _boe_parse(r.text)
    if not out.get("IUDSOIA"):
        raise SourceError("The Bank of England database returned no SONIA data.")
    return out


def _boj_parse(j) -> dict[str, list[list]]:
    """Find every {SERIES_CODE, SURVEY_DATES, VALUES} record in a BoJ API answer, however it is nested."""
    out: dict[str, list[list]] = {}

    def walk(node, code=None):
        if isinstance(node, dict):
            code = node.get("SERIES_CODE", code)
            dates, vals = node.get("SURVEY_DATES"), node.get("VALUES")
            if isinstance(dates, list) and isinstance(vals, list) and code:
                for d, v in zip(dates, vals):
                    s = str(d)
                    if v is None or not re.match(r"^\d{8}$", s):
                        continue
                    try:
                        out.setdefault(code, []).append([f"{s[:4]}-{s[4:6]}-{s[6:]}", float(v)])
                    except (TypeError, ValueError):
                        pass
            for v in node.values():
                if isinstance(v, (dict, list)):
                    walk(v, code)
        elif isinstance(node, list):
            for v in node:
                walk(v, code)
    walk(j)
    for v in out.values():
        v.sort()
    return out


def _mm_boj(days: int) -> dict[str, list[list]]:
    start = (date.today() - timedelta(days=days)).strftime("%Y%m")
    out: dict[str, list[list]] = {}
    pos = 1
    for _ in range(6):                                       # NEXTPOSITION paging; a few pages at most
        r = http_get(BOJ_API, params={"format": "json", "lang": "en", "db": "FM01", "code": "STRDCLUCON",
                                      "startDate": start, "startPosition": pos}, timeout=25, tries=2, headers=BROWSER_UA)
        j = r.json()
        if str(j.get("STATUS", 200)) not in ("200",):
            raise SourceError(f"Bank of Japan API: {j.get('MESSAGE') or j.get('STATUS')}")
        for k, v in _boj_parse(j).items():
            out.setdefault(k, []).extend(v)
        nxt = j.get("NEXTPOSITION")
        if not nxt:
            break
        pos = int(nxt)
        time.sleep(1.0)                                      # the BoJ asks for spacing between calls
    if not out.get("STRDCLUCON"):
        raise SourceError("The Bank of Japan API returned no call-rate data.")
    for k in out:
        out[k] = sorted({d: v for d, v in out[k]}.items())
        out[k] = [list(x) for x in out[k]]
    return out


def _mm_bills(years: int = 3) -> dict[str, list[list]]:
    """1- and 3-month Treasury bill yields (bond-equivalent, %) from the US Treasury's par curve."""
    rows: dict[str, dict[str, float]] = {}
    y0 = date.today().year
    for yr in range(y0, y0 - years, -1):
        try:
            rows.update(treasury_year(yr))
        except Exception as exc:
            if yr == y0:
                raise
            log.info("treasury %s for bills failed: %s", yr, exc)
    days = sorted(rows)
    return {"BILL1M": [[d, rows[d]["1 Mo"]] for d in days if "1 Mo" in rows[d]],
            "BILL3M": [[d, rows[d]["3 Mo"]] for d in days if "3 Mo" in rows[d]]}


def get_money_markets(days: int = 3 * 366) -> dict:
    """Overnight benchmark rates and funding gauges for USD, EUR, GBP and JPY."""
    def load():
        start = (date.today() - timedelta(days=days)).isoformat()
        jobs = {
            "nyfed": POOL.submit(_mm_nyfed, days),
            "rrp": POOL.submit(_mm_nyfed_rrp, days),
            "bills": POOL.submit(_mm_bills),
            "estr": POOL.submit(_ecb_series, "EST/B.EU000A2X2A25.WT", start),
            "estr25": POOL.submit(_ecb_series, "EST/B.EU000A2X2A25.R25", start),
            "estr75": POOL.submit(_ecb_series, "EST/B.EU000A2X2A25.R75", start),
            "dfr": POOL.submit(_ecb_series, "FM/D.U2.EUR.4F.KR.DFR.LEV", (date.today() - timedelta(days=days + 400)).isoformat()),
            "boe": POOL.submit(_mm_boe, days),
            "boj": POOL.submit(_mm_boj, days),
        }
        label = {"nyfed": "New York Fed reference rates", "rrp": "New York Fed ON RRP operations", "bills": "US Treasury bills",
                 "estr": "ECB €STR", "estr25": "ECB €STR 25th percentile", "estr75": "ECB €STR 75th percentile", "dfr": "ECB deposit facility rate",
                 "boe": "Bank of England SONIA / Bank Rate", "boj": "Bank of Japan call rate"}
        s: dict[str, list[list]] = {}
        errors: list[str] = []
        for k, f in jobs.items():
            try:
                v = f.result(timeout=60)
            except Exception as exc:
                errors.append(f"{label[k]}: {str(exc)[:120] if isinstance(exc, SourceError) else type(exc).__name__}")
                continue
            if k == "nyfed":
                s.update(v)
            elif k == "rrp":
                s["RRP"] = v
            elif k == "bills":
                s.update(v)
            elif k == "estr":
                s["ESTR"] = v
            elif k == "estr25":
                s["ESTR_p25"] = v
            elif k == "estr75":
                s["ESTR_p75"] = v
            elif k == "dfr":
                s["ECB_DFR"] = v
            elif k == "boe":
                if v.get("IUDSOIA"):
                    s["SONIA"] = v["IUDSOIA"]
                if v.get("IUDBEDR"):
                    s["BOE_BANK"] = v["IUDBEDR"]
            elif k == "boj":
                s["TONA"] = v["STRDCLUCON"]
        if not s:
            raise SourceError("No money-market source answered: " + "; ".join(errors[:4]))
        return {"series": {k: v for k, v in s.items() if v}, "errors": errors, "bojPolicy": BOJ_POLICY, "bojPolicyChecked": BOJ_POLICY_CHECKED,
                "asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "sources": ["New York Fed", "ECB Data Portal", "Bank of England IADB", "Bank of Japan time-series API", "US Treasury"]}
    hit = _CACHE.get("mm:v1")
    ttl = 900 if hit and isinstance(hit[1], dict) and hit[1].get("errors") else 3 * 3600   # retry missing sources sooner
    return cached("mm:v1", ttl, load, persist=True, keep_empty_for=120)


# -----------------------------------------------------------------------------
# World government curves (WCRV), straight from official sources, no FRED:
# US Treasury, ECB (euro-area AAA and all-issuer curves, Svensson spot rates; EU 10-year
# convergence yields by country, monthly), Bank of England (gilt par yields), Japan's
# Ministry of Finance (JGB curve), Bank of Canada (benchmark bonds) and the Reserve Bank of
# Australia (F2 table). Each source loads on its own.
# -----------------------------------------------------------------------------
ECB_YC_TENORS = ["3M", "6M", "1Y", "2Y", "3Y", "5Y", "7Y", "10Y", "20Y", "30Y"]
EU_SOV = {"EUR": ["DE", "FR", "IT", "ES", "PT", "GR", "NL", "BE", "AT", "IE", "FI"], "OTHER": ["PL", "HU", "CZ", "RO", "SE", "DK"]}


def _tenor_years(lbl: str) -> float | None:
    m = re.match(r"^\s*(\d+)\s*([MY])", lbl.upper())
    if not m:
        return None
    n = float(m.group(1))
    return n / 12 if m.group(2) == "M" else n


def _ecb_multi(flow_key: str, start: str, key_part: int) -> dict[str, list[list]]:
    """Several ECB series in one request; returns {code taken from the series KEY: [[date, v]]}."""
    r = http_get(f"{ECB_API}/{flow_key}", params={"format": "csvdata", "startPeriod": start}, timeout=40, tries=2, headers=BROWSER_UA)
    out: dict[str, list[list]] = {}
    for row in csv.DictReader(io.StringIO(r.text.lstrip("﻿"))):
        key, d, v = (row.get("KEY") or "").split("."), (row.get("TIME_PERIOD") or "").strip(), (row.get("OBS_VALUE") or "").strip()
        if len(key) <= key_part or not d or not v:
            continue
        try:
            out.setdefault(key[key_part], []).append([d, float(v)])
        except ValueError:
            pass
    for v in out.values():
        v.sort()
    if not out:
        raise SourceError(f"ECB {flow_key.split('/')[0]}: no observations.")
    return out


def _wc_ecb_curve(issuers: str, start: str) -> dict[str, list[list]]:
    codes = "+".join("SR_" + t for t in ECB_YC_TENORS)
    raw = _ecb_multi(f"YC/B.U2.EUR.4F.{issuers}.SV_C_YM.{codes}", start, 7)
    return {k.replace("SR_", ""): v for k, v in raw.items()}


def _wc_boe(start: date) -> dict[str, list[list]]:
    r = http_get(BOE_IADB, params={"csv.x": "yes", "SeriesCodes": "IUDSNPY,IUDMNPY,IUDLNPY", "UsingCodes": "Y", "CSVF": "TN",
                                   "Datefrom": start.strftime("%d/%b/%Y"), "Dateto": "now"}, timeout=30, tries=2, headers=BROWSER_UA)
    raw = _boe_parse(r.text)
    out = {lbl: raw[c] for c, lbl in (("IUDSNPY", "5Y"), ("IUDMNPY", "10Y"), ("IUDLNPY", "20Y")) if raw.get(c)}
    if not out:
        raise SourceError("The Bank of England database returned no gilt yields.")
    return out


def _mof_parse(text: str, start: str) -> dict[str, list[list]]:
    lines = text.splitlines()
    hdr_i = next((i for i, l in enumerate(lines) if l.strip().lower().startswith("date")), None)
    if hdr_i is None:
        raise SourceError("Japan MoF JGB file: header not found.")
    out: dict[str, list[list]] = {}
    for row in csv.DictReader(io.StringIO("\n".join(lines[hdr_i:]))):
        raw = (row.get("Date") or row.get("DATE") or "").strip()
        try:
            d = datetime.strptime(raw, "%Y/%m/%d").date().isoformat()
        except ValueError:
            continue
        if d < start:
            continue
        for col, v in row.items():
            if not col or _tenor_years(col) is None:
                continue
            try:
                out.setdefault(col.strip().upper(), []).append([d, float(v)])
            except (TypeError, ValueError):
                pass
    return out


def _wc_mof(start: str) -> dict[str, list[list]]:
    out: dict[str, dict[str, float]] = {}
    errs = []
    for url in ("https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/historical/jgbcme_all.csv",
                "https://www.mof.go.jp/english/policy/jgbs/reference/interest_rate/jgbcme.csv"):
        try:
            r = http_get(url, timeout=40, tries=2, headers=BROWSER_UA)
            for k, v in _mof_parse(r.content.decode("utf-8", "replace"), start).items():
                out.setdefault(k, {}).update(dict(v))
        except Exception as exc:
            errs.append(type(exc).__name__)
    if not out:
        raise SourceError("Japan MoF JGB files did not answer" + (f" ({', '.join(errs)})" if errs else "") + ".")
    return {k: sorted([d, x] for d, x in v.items()) for k, v in out.items()}


def _wc_boc(start: str) -> dict[str, list[list]]:
    r = http_get("https://www.bankofcanada.ca/valet/observations/group/bond_yields_benchmark/json", params={"start_date": start}, timeout=30, tries=2, headers=BROWSER_UA)
    labels = {"BD.CDN.2YR.DQ.YLD": "2Y", "BD.CDN.3YR.DQ.YLD": "3Y", "BD.CDN.5YR.DQ.YLD": "5Y", "BD.CDN.7YR.DQ.YLD": "7Y", "BD.CDN.10YR.DQ.YLD": "10Y", "BD.CDN.LONG.DQ.YLD": "30Y"}
    out: dict[str, list[list]] = {}
    for ob in r.json().get("observations", []):
        d = ob.get("d")
        for code, lbl in labels.items():
            try:
                out.setdefault(lbl, []).append([d, float(ob[code]["v"])])
            except (KeyError, TypeError, ValueError):
                pass
    if not out:
        raise SourceError("Bank of Canada Valet returned no bond yields.")
    return out


def _wc_rba(start: str) -> dict[str, list[list]]:
    r = http_get("https://www.rba.gov.au/statistics/tables/csv/f2-data.csv", timeout=30, tries=2, headers=BROWSER_UA)
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig", "replace"))))
    ids = next((row for row in rows if row and row[0].strip().lower() == "series id"), None)
    if not ids:
        raise SourceError("RBA F2: series row not found.")
    want = {"FCMYGBAG2": "2Y", "FCMYGBAG3": "3Y", "FCMYGBAG5": "5Y", "FCMYGBAG10": "10Y"}
    cols = {i: want[c.strip()] for i, c in enumerate(ids) if c.strip() in want}
    out: dict[str, list[list]] = {}
    for row in rows:
        if not row:
            continue
        try:
            d = datetime.strptime(row[0].strip(), "%d-%b-%Y").date().isoformat()
        except ValueError:
            continue
        if d < start:
            continue
        for i, lbl in cols.items():
            try:
                out.setdefault(lbl, []).append([d, float(row[i])])
            except (IndexError, ValueError):
                pass
    if not out:
        raise SourceError("RBA F2 returned no yields.")
    return out


def _wc_us(start: str) -> dict[str, list[list]]:
    h = get_curve_history(4)
    out: dict[str, list[list]] = {}
    for j, lbl in enumerate(h["labels"]):
        key = lbl.replace(" Mo", "M").replace(" Yr", "Y")
        out[key] = [[d, r[j]] for d, r in zip(h["dates"], h["rows"]) if r[j] is not None and d >= start]
    return out


def get_world_curves(years: int = 3) -> dict:
    """Government yield curves for the US, euro area, UK, Japan, Canada and Australia, plus EU 10-year yields by country."""
    def load():
        st = date.today() - timedelta(days=int(years * 365.25))
        s = st.isoformat()
        jobs = {
            "US": POOL.submit(_wc_us, s),
            "EA_AAA": POOL.submit(_wc_ecb_curve, "G_N_A", s),
            "EA_ALL": POOL.submit(_wc_ecb_curve, "G_N_C", s),
            "UK": POOL.submit(_wc_boe, st),
            "JP": POOL.submit(_wc_mof, s),
            "CA": POOL.submit(_wc_boc, s),
            "AU": POOL.submit(_wc_rba, s),
            "EU_EUR": POOL.submit(_ecb_multi, f"IRS/M.{'+'.join(EU_SOV['EUR'])}.L.L40.CI.0000.EUR.N.Z", (st - timedelta(days=3650)).strftime("%Y-%m"), 2),
            "EU_OTHER": POOL.submit(_ecb_multi, f"IRS/M.{'+'.join(EU_SOV['OTHER'])}.L.L40.CI.0000..N.Z", (st - timedelta(days=3650)).strftime("%Y-%m"), 2),
        }
        label = {"US": "US Treasury", "EA_AAA": "ECB euro-area AAA curve", "EA_ALL": "ECB euro-area all-issuer curve", "UK": "Bank of England gilt yields",
                 "JP": "Japan MoF JGB curve", "CA": "Bank of Canada benchmark bonds", "AU": "RBA government bond yields", "EU_EUR": "ECB EU 10-year yields (euro area)", "EU_OTHER": "ECB EU 10-year yields (non-euro)"}
        curves: dict[str, dict] = {}
        eu: dict[str, list[list]] = {}
        errors: list[str] = []
        for k, f in jobs.items():
            try:
                v = f.result(timeout=90)
            except Exception as exc:
                errors.append(f"{label[k]}: {str(exc)[:120] if isinstance(exc, SourceError) else type(exc).__name__}")
                continue
            if k.startswith("EU_"):
                eu.update({c: x for c, x in v.items() if x})
            else:
                v = {lbl: x for lbl, x in v.items() if x}
                curves[k] = {"series": v, "tenors": {lbl: _tenor_years(lbl) for lbl in v}}
        if not curves and not eu:
            raise SourceError("No government-curve source answered: " + "; ".join(errors[:4]))
        return {"curves": curves, "eu10y": eu, "errors": errors, "asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"),
                "names": {"US": "United States", "EA_AAA": "Euro area (AAA)", "EA_ALL": "Euro area (all issuers)", "UK": "United Kingdom", "JP": "Japan", "CA": "Canada", "AU": "Australia"}}
    hit = _CACHE.get("wcurves:v1")
    ttl = 900 if hit and isinstance(hit[1], dict) and hit[1].get("errors") else 6 * 3600
    return cached("wcurves:v1", ttl, load, persist=True, keep_empty_for=120)


def _bond_load():
    st = _BOND
    start_d = (date.today() - timedelta(days=10 * 366)).isoformat()
    series: dict = {}
    sov: dict = {}
    sov_ids = {f"IRLTLT01{c}M156N": (c, n, r) for c, n, r in BOND_SOVEREIGNS}

    def sink(sid, s, src="FRED"):
        with st["lock"]:
            if sid in BOND_SERIES:
                if src != "FRED" and series.get(sid, {}).get("src") == "FRED":
                    return                                       # FRED data wins over the fallback
                series[sid] = {"label": BOND_SERIES[sid], "data": _thin(s), "src": src}
                st["series"] = dict(series)
            elif sid in sov_ids:
                c, n, r = sov_ids[sid]
                if src != "FRED" and sov.get(c, {}).get("src") == "FRED":
                    return
                sov[c] = {"name": n, "region": r, "series": s, "src": src}
                st["sov"] = dict(sov)
            elif sid in BOND_EXTRA:
                series[sid] = {"label": BOND_EXTRA[sid], "data": _thin(s), "src": src}
                st["series"] = dict(series)
    ice = [k for k in BOND_SERIES if k.startswith("BAML")]
    fb_errs: list[str] = []

    def fallback():                                              # runs alongside FRED, so the screen fills even if FRED never answers
        try:
            got, e = bond_fallback_series()
            fb_errs.extend(e)
            for sid, data in got.items():
                sink(sid, data, FALLBACK_SRC.get(sid, "fallback"))
            if "DGS10" in got:                                   # US sovereign line = monthly average of the Treasury 10y
                sink("IRLTLT01USM156N", _monthly_avg(got["DGS10"]), "US Treasury par curve")
        except Exception as exc:
            fb_errs.append(f"fallback: {type(exc).__name__}")
        try:
            sv, e = sovereign_fallback(start_d)
            fb_errs.extend(e)
            for c, (data, src) in sv.items():
                sink(f"IRLTLT01{c}M156N", data, src)
        except Exception as exc:
            fb_errs.append(f"sovereigns: {type(exc).__name__}")
        try:
            tp = fed_term_premium(start_d)
            if tp:
                sink("THREEFYTP10", tp, "Federal Reserve Board (Kim–Wright)")
        except Exception as exc:
            fb_errs.append(f"Fed term premium: {type(exc).__name__}")
        x_start = (date.today() - timedelta(days=5 * 366)).isoformat()
        def extra(item):                                         # daily non-US benchmarks and public credit spreads
            name, fn = item
            try:
                for sid, data in fn(x_start).items():
                    sink(sid, data, EXTRA_SRC.get(sid, name))
            except Exception as exc:
                fb_errs.append(f"{name}: {type(exc).__name__}: {str(exc)[:80]}")
        with ThreadPoolExecutor(max_workers=max(1, len(EXTRA_LOADERS)), thread_name_prefix="agula-bond-extra") as ex:
            list(ex.map(extra, EXTRA_LOADERS))
    fb = threading.Thread(target=fallback, name="agula-bond-fallback", daemon=True)
    fb.start()
    try:
        errs = _fred_many([k for k in BOND_SERIES if k not in ice], start_d, sink)     # US rates first: the overview needs these
        # ICE BofA spreads: since April 2026 FRED serves only the last 3 years, and a request that starts
        # earlier can fail. Ask for that window, in a batch of their own, then one by one, then with no start.
        errs += _fred_many(ice, ICE_START(), sink, chunk=6, cosd=ICE_START())
        left = [k for k in ice if k not in series]
        if left:
            errs += _ice_rescue(left, sink)
        errs += _fred_many(list(sov_ids), start_d, sink)
    except Exception as exc:                                            # never leave the state stuck in "loading"
        errs = [f"{type(exc).__name__}: {exc}"]
    fb.join(150)
    errs += fb_errs
    with st["lock"]:
        st["missing"] = [i for i in list(BOND_SERIES) + list(BOND_EXTRA) if i not in series] + [i for i, (c, _, _) in sov_ids.items() if c not in sov]
        st["errors"] = errs[:12]
        st["done"], st["finished"] = True, time.time()
        if series or sov:
            p = _disk("bondmkt")
            if p:
                try:
                    p.parent.mkdir(parents=True, exist_ok=True)
                    p.write_text(json.dumps({"series": series, "sovereigns": sov}))
                except Exception:
                    pass
    log.info("bond market loaded: %d series, %d sovereigns, %d errors in %.1fs", len(series), len(sov), len(errs), time.time() - st["started"])


def _bond_kick() -> None:
    """Start a background refresh unless one is running or the data is fresh."""
    st = _BOND
    with st["lock"]:
        running = st["thread"] is not None and st["thread"].is_alive()
        fresh = st["done"] and (st["series"] or st["sov"]) and time.time() - st["finished"] < BOND_TTL
        failed_recently = st["done"] and not (st["series"] or st["sov"]) and time.time() - st["finished"] < 60
        if running or fresh or failed_recently:
            return
        if not st["series"] and not st["sov"]:                         # first run: warm from disk so the screen fills at once
            p = _disk("bondmkt")
            if p and p.exists():
                try:
                    j = json.loads(p.read_text())
                    st["series"], st["sov"] = j.get("series", {}), j.get("sovereigns", {})
                except Exception:
                    pass
        st["done"], st["started"] = False, time.time()
        st["thread"] = threading.Thread(target=_bond_load, name="agula-bond-load", daemon=True)
        st["thread"].start()


def get_bond_market(wait: float = 6) -> dict:
    """Never blocks for long: returns what has arrived so far, with loading=true while FRED is still answering."""
    _bond_kick()
    st, t0 = _BOND, time.time()
    while time.time() - t0 < wait:
        with st["lock"]:
            if st["done"] or len(st["series"]) >= len(BOND_SERIES):
                break
        time.sleep(0.25)
    with st["lock"]:
        series, sov, done = dict(st["series"]), dict(st["sov"]), st["done"]
        missing, errors = list(st["missing"]) if done else [], list(st["errors"])
    if done and not series and not sov:
        raise SourceError("FRED (fred.stlouisfed.org) did not answer for any bond series" + (f" ({errors[0]})" if errors else "") + ". Open /api/diag/sources to test this server's connections.")
    fb_used = sorted({v.get("src") for v in list(series.values()) + list(sov.values()) if v.get("src") and v.get("src") != "FRED"})
    return {"series": series, "sovereigns": sov, "missing": missing, "loading": not done, "errors": errors, "fallback": fb_used,
            "fredDown": _FRED_DOWN["until"] > time.time(),
            "asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"),
            "source": "FRED (St. Louis Fed): US Treasury, TIPS, breakevens, Kim–Wright term premium, ICE BofA option-adjusted spreads; OECD long-term rates for sovereigns. "
                      "ECB, Bank of England and Japan MOF for daily European, UK and Japanese yields; Fed Board for the GZ spread and excess bond premium"}


SOURCE_PROBES = [
    ("FRED", "https://fred.stlouisfed.org/graph/fredgraph.csv?id=DGS10&cosd=" + (date.today() - timedelta(days=14)).isoformat(), "BMKT, CURVE fallback, macro"),
    ("FRED API", "https://api.stlouisfed.org/fred/series?series_id=DGS10&file_type=json&api_key=" + (FRED_KEY or "x"), "used when FRED_API_KEY is set"),
    ("US Treasury", f"https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/{date.today().year}/all?type=daily_treasury_yield_curve&field_tdr_date_value={date.today().year}&page=&_format=csv", "CURVE (primary)"),
    ("New York Fed", "https://markets.newyorkfed.org/api/rates/unsecured/effr/last/1.json", "EFFR, SOFR, Fed target range (FRED fallback)"),
    ("ECB", "https://data-api.ecb.europa.eu/service/data/IRS/M.DE.L.L40.CI.0000..N.Z?format=csvdata&lastNObservations=1", "EU sovereign yields (FRED fallback), euro-area AAA vs all-issuer curve"),
    ("OECD", "https://sdmx.oecd.org/public/rest/dataflow/OECD.SDD.STES/DSD_STES@DF_FINMARK/latest", "other sovereign yields (FRED fallback)"),
    ("Federal Reserve Board", "https://www.federalreserve.gov/data/three-factor-nominal-term-structure-model.htm", "10y term premium (FRED fallback)"),
    ("Fed Board EBP", FED_EBP, "GZ credit spread, excess bond premium, recession probability"),
    ("Bank of England", BOE_IADB + "?csv.x=yes&Datefrom=01/Jan/2026&Dateto=now&SeriesCodes=IUDMNZC&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N", "UK gilt yields (daily)"),
    ("Japan MOF", MOF_JGB + "jgbcme.csv", "JGB yields (daily)"),
    ("Yahoo Finance", "https://query1.finance.yahoo.com/v8/finance/chart/%5ETNX?range=5d&interval=1d", "quotes, futures, Fed odds, CURVE last resort"),
]


def probe_sources(timeout: float = 8) -> list[dict]:
    def one(p):
        name, url, used = p
        t0 = time.time()
        try:
            r = requests.get(url, headers=BROWSER_UA if name in ("Bank of England", "Japan MOF", "Fed Board EBP") else UA, timeout=timeout)
            ok = r.status_code < 400 or (name == "FRED API" and r.status_code == 400)   # 400 = reachable, key rejected
            return {"source": name, "ok": ok, "status": r.status_code, "ms": round((time.time() - t0) * 1000), "usedFor": used,
                    "host": url.split("/")[2]}
        except Exception as exc:
            return {"source": name, "ok": False, "status": None, "ms": round((time.time() - t0) * 1000), "usedFor": used,
                    "host": url.split("/")[2], "error": ("timed out" if isinstance(exc, requests.Timeout) else
                                                    "blocked by proxy/firewall" if isinstance(exc, requests.exceptions.ProxyError) else
                                                    "cannot connect (DNS, firewall or host down)" if isinstance(exc, requests.ConnectionError) else
                                                    type(exc).__name__)}
    with ThreadPoolExecutor(max_workers=len(SOURCE_PROBES)) as ex:
        return list(ex.map(one, SOURCE_PROBES))


# =============================================================================
# Damodaran (NYU Stern) data: cost of capital and industry benchmarks for the DCF
# =============================================================================
# Aswath Damodaran publishes, every January, industry averages for US companies
# (betas, cost of capital, margins, reinvestment, working capital, tax rates,
# returns on capital), a table of country risk premiums, and the interest-coverage
# table behind synthetic credit ratings. He also updates the implied equity risk
# premium of the S&P 500 every month. Agula downloads those files, keeps them for
# a day (on disk too, if AGULA_CACHE_DIR is set) and uses them as the defaults of
# the DCF's cost of capital and industry comparisons.
DAMO_ROOT = os.environ.get("AGULA_DAMODARAN_URL", "https://pages.stern.nyu.edu/~adamodar").rstrip("/")
DAMO_FILES = {   # key -> (path under DAMO_ROOT, first header cell, page with the same data as HTML)
    "betas": ("pc/datasets/betas.xls", "industry name", "New_Home_Page/datafile/Betas.html"),
    "wacc": ("pc/datasets/wacc.xls", "industry name", "New_Home_Page/datafile/wacc.html"),
    "margin": ("pc/datasets/margin.xls", "industry name", "New_Home_Page/datafile/margin.html"),
    "capex": ("pc/datasets/capex.xls", "industry name", "New_Home_Page/datafile/capex.html"),
    "wc": ("pc/datasets/wcdata.xls", "industry name", "New_Home_Page/datafile/wcdata.html"),
    "tax": ("pc/datasets/taxrate.xls", "industry name", "New_Home_Page/datafile/taxrate.html"),
    "eva": ("pc/datasets/EVA.xls", "industry name", "New_Home_Page/datafile/EVA.html"),
    "histgr": ("pc/datasets/histgr.xls", "industry name", "New_Home_Page/datafile/histgr.html"),
    "country": ("pc/datasets/ctryprem.xlsx", "country", "New_Home_Page/datafile/ctryprem.html"),
    "ratings": ("pc/ratings.xls", None, "New_Home_Page/datafile/ratings.html"),
    "erp": ("pc/implprem/ERPbymonth.xlsx", None, "New_Home_Page/home.htm"),
}
DAMO_LARGE_FIRM = 5e9          # Damodaran's cut-off between the large-firm and small-firm coverage tables
# January 2026 interest-coverage tables (ratings.html), used only if ratings.xls can't be read.
DAMO_RATINGS_2026 = {
    "large": [[-1e5, 0.2, "D2/D", 0.19], [0.2, 0.65, "C2/C", 0.16], [0.65, 0.8, "Ca2/CC", 0.1261], [0.8, 1.25, "Caa/CCC", 0.0885], [1.25, 1.5, "B3/B-", 0.0509],
              [1.5, 1.75, "B2/B", 0.0321], [1.75, 2.0, "B1/B+", 0.0275], [2.0, 2.25, "Ba2/BB", 0.0184], [2.25, 2.5, "Ba1/BB+", 0.0138], [2.5, 3.0, "Baa2/BBB", 0.0111],
              [3.0, 4.25, "A3/A-", 0.0089], [4.25, 5.5, "A2/A", 0.0078], [5.5, 6.5, "A1/A+", 0.007], [6.5, 8.5, "Aa2/AA", 0.0055], [8.5, 1e5, "Aaa/AAA", 0.004]],
    "financial": [[-1e5, 0.05, "D2/D", 0.19], [0.05, 0.1, "C2/C", 0.16], [0.1, 0.2, "Ca2/CC", 0.1261], [0.2, 0.3, "Caa/CCC", 0.0885], [0.3, 0.4, "B3/B-", 0.0509],
                  [0.4, 0.5, "B2/B", 0.0321], [0.5, 0.6, "B1/B+", 0.0275], [0.6, 0.75, "Ba2/BB", 0.0184], [0.75, 0.9, "Ba1/BB+", 0.0138], [0.9, 1.2, "Baa2/BBB", 0.0111],
                  [1.2, 1.5, "A3/A-", 0.0089], [1.5, 2.0, "A2/A", 0.0078], [2.0, 2.5, "A1/A+", 0.007], [2.5, 3.0, "Aa2/AA", 0.0055], [3.0, 1e5, "Aaa/AAA", 0.004]],
}
RATING_RE = re.compile(r"^(Aaa|Aa\d|A\d|Baa\d|Ba\d|B\d|Caa\d?|Ca\d?|C\d?|D\d?)\s*/\s*[A-D][A-D+\-]*$")
_DAMO_SLOTS = threading.Semaphore(3)


def _norm(t) -> str:
    """Header text -> lowercase, single spaces, no spaces around / and parentheses."""
    t = re.sub(r"\s+", " ", str(t or "")).strip().lower()
    return re.sub(r"\s*([/()])\s*", r"\1", t)


def _num(v):
    if v is None:
        return None
    if isinstance(v, (int, float, np.integer, np.floating)):
        f = float(v)
        return f if math.isfinite(f) else None
    s = str(v).strip().replace(",", "").replace("$", "")
    pct = s.endswith("%")
    try:
        f = float(s.rstrip("%"))
    except ValueError:
        return None
    return f / 100 if pct else f


def _damo_download(key: str) -> bytes:
    path = DAMO_FILES[key][0]
    with _DAMO_SLOTS:
        r = http_get(f"{DAMO_ROOT}/{path}", timeout=40, tries=2)
    if len(r.content) < 500:
        raise SourceError(f"Damodaran {path} looked empty")
    return r.content


def _excel_sheets(content: bytes, path: str) -> dict:
    engine = "xlrd" if path.endswith(".xls") else "openpyxl"
    return pd.read_excel(io.BytesIO(content), sheet_name=None, header=None, engine=engine)


class _TableHTML(HTMLParser):
    """Collects every <table> on a page as rows of cell text (colspans repeated), stdlib only."""
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.tables, self._row, self._cell, self._span = [], None, None, 1

    def handle_starttag(self, tag, attrs):
        if tag == "table":
            self.tables.append([])
        elif tag == "tr" and self.tables:
            self._row = []
        elif tag in ("td", "th") and self._row is not None:
            self._cell, self._span = [], int(dict(attrs).get("colspan") or 1) if str(dict(attrs).get("colspan") or "1").isdigit() else 1

    def handle_endtag(self, tag):
        if tag in ("td", "th") and self._cell is not None and self._row is not None:
            text = re.sub(r"\s+", " ", "".join(self._cell).replace("\xa0", " ")).strip()
            self._row.extend([text or None] + [None] * (self._span - 1))
            self._cell = None
        elif tag == "tr" and self._row is not None:
            if self.tables and any(c for c in self._row):
                self.tables[-1].append(self._row)
            self._row = None

    def handle_data(self, data):
        if self._cell is not None:
            self._cell.append(data)


def _html_sheets(text: str) -> dict:
    p = _TableHTML()
    p.feed(text)
    return {f"table{i}": pd.DataFrame(t) for i, t in enumerate(p.tables) if len(t) > 3}


def _damo_sheets(key: str) -> dict:
    """Damodaran's Excel file for `key` as {sheet: DataFrame}; his HTML page of the same data if the file can't be read."""
    path, _, page = DAMO_FILES[key]
    try:
        return _excel_sheets(_damo_download(key), path)
    except (requests.Timeout, requests.ConnectionError):
        raise                                    # the site is unreachable: the HTML page won't load either
    except Exception as exc:
        log.info("damodaran %s: Excel unavailable (%s); trying the HTML page", key, exc)
        with _DAMO_SLOTS:
            r = http_get(f"{DAMO_ROOT}/{page}", timeout=40, tries=2)
        sheets = _html_sheets(r.text)
        if not sheets:
            raise SourceError(f"Damodaran {path} and {page} were both unreadable")
        return sheets


def _parse_table(sheets: dict, path: str, first: str, want: tuple = ()) -> tuple[list[str], dict]:
    """Find the sheet whose header row starts with `first` (e.g. "Industry Name") and return
    (column names, {row name: {column: value}}). Duplicate column names get a ".1" suffix."""
    best = None
    for name, df in sheets.items():
        vals = df.values.tolist()
        for i, row in enumerate(vals[:60]):
            cells = [_norm(c) if isinstance(c, str) else "" for c in row]
            if first not in cells:
                continue
            j0 = cells.index(first)
            heads = cells[j0:]
            if want and not all(any(w in h for h in heads) for w in want):
                continue
            cols, seen = [], {}
            for h in heads:
                k = h or f"col{len(cols)}"
                n = seen.get(k, 0)
                seen[k] = n + 1
                cols.append(k if n == 0 else f"{k}.{n}")
            data = {}
            for r in vals[i + 1:]:
                label = r[j0] if j0 < len(r) else None
                if not isinstance(label, str) or not label.strip():
                    if data:
                        break
                    continue
                data[label.strip()] = {c: r[j0 + k] if j0 + k < len(r) else None for k, c in enumerate(cols)}
            if data and (best is None or len(data) > len(best[1])):
                best = (cols, data, name)
            break
    if not best:
        raise SourceError(f"Couldn't find the '{first}' table in Damodaran's {path}")
    return best[0], best[1]


def _pick(cols: list[str], *needles: str, exclude: tuple = ()) -> str | None:
    """First column whose normalized name contains every needle and none of `exclude`."""
    nd = [_norm(n) for n in needles]
    for c in cols:
        if all(n in c for n in nd) and not any(_norm(x) in c for x in exclude):
            return c
    return None


DAMO_FIELDS = {   # dataset -> output field -> (needles, excluded words); first match wins
    "betas": {"firms": (("number of firms",), ()), "beta": (("beta",), ("unlevered", "hilo", "corrected")), "de": (("d/e",), ()),
              "taxEffective": (("effective tax",), ()), "betaU": (("unlevered beta",), ("corrected",)), "cashFirmValue": (("cash/firm",), ()),
              "betaUCash": (("unlevered beta corrected for cash",), ()), "sdEquity": (("standard deviation of equity",), ())},
    "wacc": {"ke": (("cost of equity",), ()), "kdPre": (("cost of debt",), ("after",)), "kdAfter": (("after-tax cost of debt",), ()),
             "debtRatio": (("d/(d+e)",), ()), "wacc": (("cost of capital",), ())},
    "margin": {"grossMargin": (("gross margin",), ()), "netMargin": (("net margin",), ()), "opMargin": (("pre-tax unadjusted operating margin",), ()),
               "opMarginAfterTax": (("after-tax unadjusted operating margin",), ()), "ebitdaMargin": (("ebitda/sales",), ("sg&a", "r&d"))},
    "capex": {"netCapexSales": (("net cap ex/sales",), ()), "salesToCapital": (("sales/invested capital",), ()), "capexDep": (("cap ex/deprecn",), ())},
    "wc": {"nwcSales": (("non-cash wc/sales",), ())},
    "tax": {"taxAvg": (("average across all companies",), ()), "taxAggregate": (("aggregate tax rate",), ())},
    "eva": {"roc": (("roc",), ("wacc",)), "roe": (("roe",), ("coe",))},
    "histgr": {"revGrowthHist": (("revenue",), ("next", "expected")), "revGrowthExp": (("revenue", "next"), ())},
}


def _industry_dataset(key: str) -> dict:
    path, first, _ = DAMO_FILES[key]
    cols, rows = _parse_table(_damo_sheets(key), path, first)
    picks = {f: _pick(cols, *nd, exclude=ex) for f, (nd, ex) in DAMO_FIELDS[key].items()}
    out = {}
    for name, r in rows.items():
        out[name] = {f: _num(r.get(c)) for f, c in picks.items() if c}
    return out


def _country_dataset() -> dict:
    path, first, _ = DAMO_FILES["country"]
    cols, rows = _parse_table(_damo_sheets("country"), path, first, want=("country risk premium",))
    c_rating = _pick(cols, "rating")
    c_spread = _pick(cols, "default spread")
    c_crp = _pick(cols, "country risk premium")
    c_erp = _pick(cols, "equity risk premium", exclude=("cds",))
    c_tax = _pick(cols, "tax")
    out = {}
    for name, r in rows.items():
        n = re.sub(r"[*†]+$", "", name).strip()
        out[n] = {"rating": str(r.get(c_rating) or "").strip() or None, "defaultSpread": _num(r.get(c_spread)), "crp": _num(r.get(c_crp)),
                  "erp": _num(r.get(c_erp)), "tax": _num(r.get(c_tax))}
    if not out:
        raise SourceError("Damodaran's country table was empty")
    return out


def _ratings_dataset() -> dict:
    """Interest coverage -> rating -> default spread tables (large firms, small firms, financial firms)."""
    path = DAMO_FILES["ratings"][0]
    tables = []
    for _, df in _damo_sheets("ratings").items():
        vals = df.values.tolist()
        found: dict[int, list] = defaultdict(list)          # column offset -> rows
        for row in vals:
            for j in range(len(row) - 3):
                lo, hi, rt, sp = row[j:j + 4]
                if isinstance(rt, str) and RATING_RE.match(rt.strip()) and _num(lo) is not None and _num(hi) is not None and _num(sp) is not None:
                    found[j].append([_num(lo), _num(hi), rt.strip(), _num(sp) if _num(sp) < 1 else _num(sp) / 100])
        tables += [t for t in found.values() if len(t) >= 10]
    out = {}
    for t in tables:
        t.sort(key=lambda x: x[0])
        top = t[-1][0]                                        # lower bound of the AAA bucket
        kind = "financial" if top < 5 else "small" if top > 10 else "large"
        out.setdefault(kind, t)
    if "large" not in out:
        raise SourceError("Couldn't find the interest-coverage table in Damodaran's ratings.xls")
    return out


MONTHS = "January|February|March|April|May|June|July|August|September|October|November|December"


def _erp_dataset() -> dict:
    """Latest monthly implied ERP of the S&P 500 (ERPbymonth.xlsx; the home page as a fallback)."""
    path = DAMO_FILES["erp"][0]
    try:
        for _, df in _excel_sheets(_damo_download("erp"), path).items():
            vals = df.values.tolist()
            for i, row in enumerate(vals[:30]):
                heads = [_norm(c) if isinstance(c, str) else "" for c in row]
                cand = [j for j, h in enumerate(heads) if "erp" in h or "premium" in h]
                if not cand:
                    continue
                hz = {j: heads[j].replace(" ", "") for j in cand}       # "T12 m" and "T12m" both occur
                pref = [j for j in cand if "t12m" in hz[j] and ("adjust" in hz[j] or "sustainable" in hz[j])] or \
                       [j for j in cand if "adjust" in hz[j] or "sustainable" in hz[j]] or [j for j in cand if "t12m" in hz[j]] or cand
                j = pref[0]
                last = None
                for r in vals[i + 1:]:
                    d = next((x for x in r if isinstance(x, (datetime, pd.Timestamp))), None)
                    v = _num(r[j]) if j < len(r) else None
                    if d is not None and v is not None:
                        last = (pd.Timestamp(d).date().isoformat(), v if v < 1 else v / 100)
                if last:
                    return {"value": last[1], "date": last[0], "source": f"Damodaran implied ERP by month ({heads[j]})", "url": f"{DAMO_ROOT}/{path}"}
    except Exception as exc:
        log.info("ERPbymonth unreadable: %s", exc)
    r = http_get(f"{DAMO_ROOT}/{DAMO_FILES['erp'][2]}", timeout=25, tries=2)
    text = re.sub(r"<[^>]+>", " ", r.text)
    text = re.sub(r"\s+", " ", _html.unescape(text))
    m = re.search(rf"(?:implied\s+)?(?:ERP|equity risk premium)[^%]{{0,160}}?((?:{MONTHS})\s+\d{{1,2}},\s*20\d\d)[^%]{{0,80}}?(\d{{1,2}}\.\d{{1,2}})\s*%", text, re.I) or \
        re.search(rf"((?:{MONTHS})\s+\d{{1,2}},\s*20\d\d)[^%]{{0,120}}?(?:implied\s+)?(?:ERP|equity risk premium)[^%]{{0,80}}?(\d{{1,2}}\.\d{{1,2}})\s*%", text, re.I)
    if not m:
        raise SourceError("Couldn't read the implied ERP from Damodaran's site")
    when = datetime.strptime(re.sub(r"\s+", " ", m.group(1).replace(",", ", ")).replace(" ,", ","), "%B %d, %Y").date().isoformat()
    return {"value": float(m.group(2)) / 100, "date": when, "source": "Damodaran home page (current implied ERP)", "url": f"{DAMO_ROOT}/{DAMO_FILES['erp'][2]}"}


_DAMO_FAILED: dict[str, tuple[float, str]] = {}   # dataset -> (time of failure, message); retried after 5 minutes


def get_damodaran() -> dict:
    """Everything the DCF needs from Damodaran, each piece cached for a day. Parts that fail are listed in `errors`."""
    loaders = {k: (lambda k=k: _industry_dataset(k)) for k in DAMO_FIELDS}
    loaders.update({"country": _country_dataset, "ratings": _ratings_dataset, "erp": _erp_dataset})
    now, futs, parts, errors = time.time(), {}, {}, {}
    for k, fn in loaders.items():
        failed = _DAMO_FAILED.get(k)
        if failed and now - failed[0] < 300 and peek(f"damo:{k}") is None:
            errors[k] = failed[1]                      # failed moments ago: don't make every visitor wait for it again
            parts[k] = {}
            continue
        futs[k] = POOL.submit(cached, f"damo:{k}", 24 * 3600, fn, True, 300)
    for k, f in futs.items():
        try:
            parts[k] = f.result(timeout=90)
            _DAMO_FAILED.pop(k, None)
        except Exception as exc:
            log.warning("damodaran %s failed: %s", k, exc)
            errors[k] = f"{type(exc).__name__}: {str(exc)[:160]}"
            _DAMO_FAILED[k] = (time.time(), errors[k])
            parts[k] = peek(f"damo:{k}") or {}
    industries: dict[str, dict] = defaultdict(dict)
    for k in DAMO_FIELDS:
        for name, vals in (parts.get(k) or {}).items():
            industries[name].update({f: v for f, v in vals.items() if v is not None})
    ratings = parts.get("ratings") or {}
    if "large" not in ratings:
        ratings = {**DAMO_RATINGS_2026, "note": "January 2026 table (ratings.xls was unavailable)"}
    links = {k: f"{DAMO_ROOT}/{v[2]}" for k, v in DAMO_FILES.items()}
    downloads = {k: f"{DAMO_ROOT}/{v[0]}" for k, v in DAMO_FILES.items()}
    return {"industries": dict(industries), "countries": parts.get("country") or {}, "ratings": ratings, "erp": parts.get("erp") or None,
            "errors": errors, "links": links, "downloads": downloads, "asof": int(time.time() * 1000),
            "source": "Aswath Damodaran, NYU Stern (pages.stern.nyu.edu/~adamodar)"}


# Yahoo Finance industry -> Damodaran industry. Anything not listed is matched by words, then by sector.
YAHOO_TO_DAMO = {
    "advertising agencies": "Advertising", "aerospace & defense": "Aerospace/Defense", "agricultural inputs": "Chemical (Specialty)",
    "airlines": "Air Transport", "airports & air services": "Air Transport", "aluminum": "Metals & Mining", "apparel manufacturing": "Apparel",
    "apparel retail": "Retail (Special Lines)", "asset management": "Investments & Asset Management", "auto & truck dealerships": "Retail (Automotive)",
    "auto manufacturers": "Auto & Truck", "auto parts": "Auto Parts", "banks - diversified": "Bank (Money Center)", "banks - regional": "Banks (Regional)",
    "beverages - brewers": "Beverage (Alcoholic)", "beverages - non-alcoholic": "Beverage (Soft)", "beverages - wineries & distilleries": "Beverage (Alcoholic)",
    "biotechnology": "Drugs (Biotechnology)", "broadcasting": "Broadcasting", "building materials": "Building Materials",
    "building products & equipment": "Building Materials", "business equipment & supplies": "Office Equipment & Services", "capital markets": "Brokerage & Investment Banking",
    "chemicals": "Chemical (Basic)", "coking coal": "Coal & Related Energy", "communication equipment": "Telecom. Equipment", "computer hardware": "Computers/Peripherals",
    "confectioners": "Food Processing", "conglomerates": "Diversified", "consulting services": "Business & Consumer Services", "consumer electronics": "Electronics (Consumer & Office)",
    "copper": "Metals & Mining", "credit services": "Financial Svcs. (Non-bank & Insurance)", "department stores": "Retail (General)", "diagnostics & research": "Healthcare Products",
    "discount stores": "Retail (General)", "drug manufacturers - general": "Drugs (Pharmaceutical)", "drug manufacturers - specialty & generic": "Drugs (Pharmaceutical)",
    "education & training services": "Education", "electrical equipment & parts": "Electrical Equipment", "electronic components": "Electronics (General)",
    "electronic gaming & multimedia": "Software (Entertainment)", "electronics & computer distribution": "Retail (Distributors)", "engineering & construction": "Engineering/Construction",
    "entertainment": "Entertainment", "farm & heavy construction machinery": "Machinery", "farm products": "Farming/Agriculture", "financial conglomerates": "Financial Svcs. (Non-bank & Insurance)",
    "financial data & stock exchanges": "Information Services", "food distribution": "Food Wholesalers", "footwear & accessories": "Shoe",
    "furnishings, fixtures & appliances": "Furn/Home Furnishings", "gambling": "Hotel/Gaming", "gold": "Precious Metals", "grocery stores": "Retail (Grocery and Food)",
    "health information services": "Heathcare Information and Technology", "healthcare plans": "Healthcare Support Services", "home improvement retail": "Retail (Building Supply)",
    "household & personal products": "Household Products", "industrial distribution": "Retail (Distributors)", "information technology services": "Computer Services",
    "infrastructure operations": "Engineering/Construction", "insurance - diversified": "Insurance (General)", "insurance - life": "Insurance (Life)",
    "insurance - property & casualty": "Insurance (Prop/Cas.)", "insurance - reinsurance": "Reinsurance", "insurance - specialty": "Insurance (General)",
    "insurance brokers": "Insurance (General)", "integrated freight & logistics": "Transportation", "internet content & information": "Software (Internet)",
    "internet retail": "Retail (Special Lines)", "leisure": "Recreation", "lodging": "Hotel/Gaming", "lumber & wood production": "Paper/Forest Products",
    "luxury goods": "Apparel", "marine shipping": "Shipbuilding & Marine", "medical care facilities": "Hospitals/Healthcare Facilities", "medical devices": "Healthcare Products",
    "medical distribution": "Healthcare Support Services", "medical instruments & supplies": "Healthcare Products", "metal fabrication": "Steel",
    "mortgage finance": "Financial Svcs. (Non-bank & Insurance)", "oil & gas drilling": "Oilfield Svcs/Equip.", "oil & gas e&p": "Oil/Gas (Production and Exploration)",
    "oil & gas equipment & services": "Oilfield Svcs/Equip.", "oil & gas integrated": "Oil/Gas (Integrated)", "oil & gas midstream": "Oil/Gas Distribution",
    "oil & gas refining & marketing": "Oil/Gas (Integrated)", "other industrial metals & mining": "Metals & Mining", "other precious metals & mining": "Precious Metals",
    "packaged foods": "Food Processing", "packaging & containers": "Packaging & Container", "paper & paper products": "Paper/Forest Products",
    "personal services": "Business & Consumer Services", "pharmaceutical retailers": "Retail (Special Lines)", "pollution & treatment controls": "Environmental & Waste Services",
    "publishing": "Publishing & Newspapers", "railroads": "Transportation (Railroads)", "real estate - development": "Real Estate (Development)",
    "real estate - diversified": "Real Estate (General/Diversified)", "real estate services": "Real Estate (Operations & Services)", "recreational vehicles": "Recreation",
    "reit - diversified": "R.E.I.T.", "reit - healthcare facilities": "R.E.I.T.", "reit - hotel & motel": "R.E.I.T.", "reit - industrial": "R.E.I.T.",
    "reit - mortgage": "R.E.I.T.", "reit - office": "R.E.I.T.", "reit - residential": "R.E.I.T.", "reit - retail": "Retail (REITs)", "reit - specialty": "R.E.I.T.",
    "rental & leasing services": "Business & Consumer Services", "residential construction": "Homebuilding", "resorts & casinos": "Hotel/Gaming",
    "restaurants": "Restaurant/Dining", "scientific & technical instruments": "Electronics (General)", "security & protection services": "Business & Consumer Services",
    "semiconductor equipment & materials": "Semiconductor Equip", "semiconductors": "Semiconductor", "shell companies": "Diversified", "silver": "Precious Metals",
    "software - application": "Software (System & Application)", "software - infrastructure": "Software (System & Application)", "solar": "Green & Renewable Energy",
    "specialty business services": "Business & Consumer Services", "specialty chemicals": "Chemical (Specialty)", "specialty industrial machinery": "Machinery",
    "specialty retail": "Retail (Special Lines)", "staffing & employment services": "Business & Consumer Services", "steel": "Steel",
    "telecom services": "Telecom. Services", "textile manufacturing": "Apparel", "thermal coal": "Coal & Related Energy", "tobacco": "Tobacco",
    "tools & accessories": "Machinery", "travel services": "Hotel/Gaming", "trucking": "Trucking", "uranium": "Metals & Mining",
    "utilities - diversified": "Utility (General)", "utilities - independent power producers": "Power", "utilities - regulated electric": "Utility (General)",
    "utilities - regulated gas": "Oil/Gas Distribution", "utilities - regulated water": "Utility (Water)", "utilities - renewable": "Green & Renewable Energy",
    "waste management": "Environmental & Waste Services",
}
SECTOR_TO_DAMO = {
    "technology": "Software (System & Application)", "communication services": "Telecom. Services", "consumer cyclical": "Retail (General)",
    "consumer defensive": "Food Processing", "healthcare": "Healthcare Products", "financial services": "Financial Svcs. (Non-bank & Insurance)",
    "industrials": "Machinery", "energy": "Oil/Gas (Integrated)", "basic materials": "Chemical (Basic)", "utilities": "Utility (General)", "real estate": "R.E.I.T.",
}
COUNTRY_ALIASES = {"South Korea": "Korea", "Republic of Korea": "Korea", "Czechia": "Czech Republic", "Türkiye": "Turkey", "Russia": "Russia",
                   "Hong Kong SAR": "Hong Kong", "Macao": "Macao", "UAE": "United Arab Emirates", "Ivory Coast": "Cote d'Ivoire"}


def match_damodaran_industry(industry: str | None, sector: str | None, names: list[str]) -> tuple[str | None, str]:
    """Pick the Damodaran industry for a Yahoo industry/sector. Returns (name, how it was chosen)."""
    if not names:
        return None, "Damodaran industry data unavailable"
    lookup = {n.lower(): n for n in names}
    y = (industry or "").strip().lower()
    if y in YAHOO_TO_DAMO and YAHOO_TO_DAMO[y].lower() in lookup:
        return lookup[YAHOO_TO_DAMO[y].lower()], f"Yahoo industry '{industry}'"
    words = {w for w in re.findall(r"[a-z]+", y) if len(w) > 2 and w not in {"and", "the", "services", "other", "general"}}
    if words:
        best = max(names, key=lambda n: (len(words & set(re.findall(r"[a-z]+", n.lower()))), -len(n)))
        if words & set(re.findall(r"[a-z]+", best.lower())):
            return best, f"closest name to Yahoo industry '{industry}'"
    s = (sector or "").strip().lower()
    if s in SECTOR_TO_DAMO and SECTOR_TO_DAMO[s].lower() in lookup:
        return lookup[SECTOR_TO_DAMO[s].lower()], f"Yahoo sector '{sector}'"
    tm = next((n for n in names if n.lower() == "total market (without financials)"), None)
    return tm, "no close match: whole US market (without financials)"


def match_country(country: str | None, countries: dict) -> str | None:
    if not countries:
        return None
    c = COUNTRY_ALIASES.get(country or "", country or "United States")
    if c in countries:
        return c
    low = {k.lower(): k for k in countries}
    return low.get(c.lower()) or next((k for k in countries if k.lower().startswith(c.lower()[:6])), None)


# =============================================================================
# Economic calendar (FRED schedule with key; published Fed/BLS dates otherwise)
# =============================================================================
RELEASES = [  # regex on FRED release name -> code, label, ET time
    (r"^consumer price index$", "CPI", "Consumer Price Index", "08:30"), (r"^employment situation$", "NFP", "Jobs report (Employment Situation)", "08:30"),
    (r"^producer price index$", "PPI", "Producer Price Index", "08:30"), (r"^personal income and outlays$", "PCE", "PCE inflation & spending", "08:30"),
    (r"^gross domestic product$", "GDP", "GDP", "08:30"), (r"^advance monthly sales for retail and food services$", "RETAIL", "Retail sales", "08:30"),
    (r"^job openings and labor turnover survey$", "JOLTS", "JOLTS job openings", "10:00"), (r"industrial production and capacity utilization", "IP", "Industrial production", "09:15"),
    (r"^surveys of consumers$", "UMICH", "UMich consumer sentiment", "10:00"), (r"^new residential construction$", "HOUSING", "Housing starts", "08:30"),
    (r"^employment cost index$", "ECI", "Employment Cost Index", "08:30"), (r"^fomc press release$", "FOMC", "FOMC rate decision", "14:00"),
    (r"^unemployment insurance weekly claims", "CLAIMS", "Initial jobless claims", "08:30"),
]
KNOWN_EVENTS = [  # published schedules (Federal Reserve 2026–27; BLS 2026)
    ("2026-10-28", "14:00", "FOMC", "FOMC rate decision"), ("2026-12-09", "14:00", "FOMC", "FOMC rate decision + projections"),
    ("2027-01-27", "14:00", "FOMC", "FOMC rate decision"), ("2027-03-17", "14:00", "FOMC", "FOMC rate decision + projections"),
    ("2027-04-28", "14:00", "FOMC", "FOMC rate decision"), ("2027-06-09", "14:00", "FOMC", "FOMC rate decision + projections"),
    ("2027-07-28", "14:00", "FOMC", "FOMC rate decision"), ("2027-09-15", "14:00", "FOMC", "FOMC rate decision + projections"),
    ("2027-10-27", "14:00", "FOMC", "FOMC rate decision"), ("2027-12-08", "14:00", "FOMC", "FOMC rate decision + projections"),
    ("2026-10-30", "08:30", "ECI", "Employment Cost Index Q3"), ("2026-12-04", "08:30", "NFP", "Jobs report (November)"),
    ("2026-12-10", "08:30", "CPI", "Consumer Price Index (November)"), ("2026-12-15", "08:30", "PPI", "Producer Price Index (November)"),
]


def _et_to_utc(d: str, hhmm: str) -> int:
    y, m, dd = map(int, d.split("-"))
    hh, mm = map(int, hhmm.split(":"))
    mar = date(y, 3, 8 + (6 - date(y, 3, 8).weekday()) % 7)        # 2nd Sunday of March
    nov = date(y, 11, 1 + (6 - date(y, 11, 1).weekday()) % 7)      # 1st Sunday of November
    off = 4 if mar <= date(y, m, dd) < nov else 5
    return int(datetime(y, m, dd, hh, mm, tzinfo=timezone.utc).timestamp() * 1000) + off * 3600 * 1000


def get_calendar() -> dict:
    def load():
        events, src = [], "Published Fed and BLS schedules"
        if FRED_KEY:
            try:
                r = requests.get("https://api.stlouisfed.org/fred/releases/dates", headers=UA, timeout=12, params={
                    "api_key": FRED_KEY, "file_type": "json", "include_release_dates_with_no_data": "true", "sort_order": "asc", "limit": 1000,
                    "realtime_start": (date.today() - timedelta(days=2)).isoformat(), "realtime_end": (date.today() + timedelta(days=90)).isoformat()})
                r.raise_for_status()
                for row in r.json().get("release_dates", []):
                    name = re.sub(r"\s+", " ", str(row.get("release_name", "")).lower()).strip()
                    for pat, code, label, tm in RELEASES:
                        if re.search(pat, name):
                            events.append({"date": row["date"], "time": tm, "code": code, "label": label, "src": "FRED release calendar", "est": False})
                            break
                src = "FRED release calendar"
            except Exception as exc:
                log.info("FRED calendar unavailable: %s", exc)
        have = {(e["code"], e["date"]) for e in events}
        for d, tm, code, label in KNOWN_EVENTS:
            if (code, d) not in have:
                events.append({"date": d, "time": tm, "code": code, "label": label, "src": "Federal Reserve / BLS schedule", "est": False})
        today = date.today()
        if not FRED_KEY:   # conventions fill the gaps, marked as estimates
            for k in range(4):
                y, m = today.year + (today.month - 1 + k) // 12, (today.month - 1 + k) % 12 + 1
                d = date(y, m, 1)
                while d.weekday() != 4:
                    d += timedelta(days=1)
                if not any(e["code"] == "NFP" and e["date"][:7] == d.isoformat()[:7] for e in events):
                    events.append({"date": d.isoformat(), "time": "08:30", "code": "NFP", "label": "Jobs report", "src": "First-Friday convention", "est": True})
            d = today
            while d < today + timedelta(days=60):
                if d.weekday() == 3:
                    events.append({"date": d.isoformat(), "time": "08:30", "code": "CLAIMS", "label": "Initial jobless claims", "src": "Weekly (Thursday)", "est": True})
                d += timedelta(days=1)
        for e in events:
            e["ts"] = _et_to_utc(e["date"], e["time"])
        events = [e for e in events if e["ts"] > (time.time() - 2 * 86400) * 1000]
        events.sort(key=lambda e: e["ts"])
        return {"events": events[:80], "source": src, "fredKey": bool(FRED_KEY)}
    return cached("calendar", 6 * 3600, load)


# =============================================================================
# Universe (screener, heatmap, comparables)
# =============================================================================
def _rsi(c: np.ndarray, n=14) -> float | None:
    if len(c) < n + 2:
        return None
    d = np.diff(c)
    up, dn = np.clip(d, 0, None), np.clip(-d, 0, None)
    au, ad = up[:n].mean(), dn[:n].mean()
    for i in range(n, len(d)):
        au, ad = (au * (n - 1) + up[i]) / n, (ad * (n - 1) + dn[i]) / n
    return 100.0 if ad == 0 else float(100 - 100 / (1 + au / ad))


def get_universe() -> dict:
    def prices():
        df = _download(UNIVERSE + [BENCH], period="1y", interval="1d")
        out = {}
        b = _frame_for(df, BENCH, 2)["Close"].dropna() if not _frame_for(df, BENCH, 2).empty else pd.Series(dtype=float)
        br = b.pct_change().dropna()
        for s in UNIVERSE:
            f = _frame_for(df, s, 2)
            if f.empty:
                continue
            c = f["Close"].dropna()
            if len(c) < 60:
                continue
            r = c.pct_change().dropna()
            j = r.index.intersection(br.index)
            beta = float(np.cov(r[j], br[j])[0, 1] / np.var(br[j], ddof=1)) if len(j) > 60 else None
            arr = c.values
            out[s] = {"mom1m": float(arr[-1] / arr[-22] - 1), "mom6m": float(arr[-1] / arr[-127] - 1) if len(arr) > 127 else None,
                      "mom12m": float(arr[-1] / arr[0] - 1), "vol": float(r.std() * math.sqrt(252)), "beta": beta, "rsi": _rsi(arr),
                      "above50": bool(arr[-1] > arr[-50:].mean()), "above200": bool(arr[-1] > arr[-200:].mean()) if len(arr) >= 200 else None}
        return out

    def load():
        px = cached("universe:prices", 3600, prices)
        quotes0 = get_quotes(UNIVERSE)
        infos = {}
        futs = {s: POOL.submit(get_info, s) for s in UNIVERSE}
        for s, f in futs.items():
            try:
                infos[s] = f.result(timeout=60)
            except Exception:
                infos[s] = {}
        quotes = quotes0
        rows, refused, from_statements, pending = [], 0, 0, 0
        for s in UNIVERSE:
            i, p, q = infos.get(s) or {}, px.get(s) or {}, quotes.get(s) or {}
            price = q.get("last") or i.get("currentPrice") or i.get("regularMarketPrice")
            cap = i.get("marketCap")
            if not cap:                                   # profile refused: use annual statements instead
                refused += 1
                m = _statement_metrics(s, price)
                if m:
                    from_statements += 1
                    rows.append({"sym": s, "name": i.get("shortName") or s, "sector": i.get("sector") or "—", "industry": i.get("industry") or "—",
                                 "price": price, "chg": q.get("chgPct"), "fpe": None, "pb": None, "tgtup": None, "src": "statements", **m, **p})
                    continue
                if peek(f"fund2:{s}") is None:            # statements not fetched yet (not: fetched and empty)
                    pending += 1
            rows.append({"sym": s, "name": i.get("shortName") or s, "sector": i.get("sector") or "—", "industry": i.get("industry") or "—",
                         "price": price, "chg": q.get("chgPct"), "cap": cap / 1e9 if cap else None,
                         "pe": i.get("trailingPE"), "fpe": i.get("forwardPE"), "evebitda": i.get("enterpriseToEbitda") if (i.get("enterpriseToEbitda") or 0) > 0 else None,
                         "evsales": i.get("enterpriseToRevenue"), "ps": i.get("priceToSalesTrailing12Months"), "pb": i.get("priceToBook"),
                         "growth": i.get("revenueGrowth"), "margin": i.get("operatingMargins"),
                         "fcfy": (i.get("freeCashflow") / cap) if (i.get("freeCashflow") and cap) else None,
                         "dy": (i.get("dividendRate") or 0) / price if price else None,
                         "tgtup": (i.get("targetMeanPrice") / price - 1) if (i.get("targetMeanPrice") and price) else None, **p})
        note = None
        if refused:
            note = (f"Yahoo refused company statistics for {refused} of {len(UNIVERSE)} companies (it often does for cloud servers). "
                    f"For {from_statements} of them, market cap, P/E, EV/EBITDA, P/S, growth, margin and FCF yield are calculated from annual statements"
                    + (f"; {pending} more are loading and appear on refresh." if pending else ".") + " Forward P/E, P/B and analyst targets need Yahoo's profile.")
        return {"rows": rows, "asof": int(time.time() * 1000), "complete": sum(1 for r in rows if r.get("cap")) > len(rows) * 0.8, "note": note, "pending": pending}
    out = cached("universe", 1800, load)
    if out.get("pending"):                                # statements still loading: recompute in 90 seconds
        hit = _CACHE.get("universe")
        if hit and hit[1] is out and time.time() - hit[0] < 1800 - 90:
            _CACHE["universe"] = (time.time() - 1800 + 90, out)
    return out


_FILL_POOL = ThreadPoolExecutor(max_workers=2, thread_name_prefix="agula-fill")
_FILLING: set = set()


def _statement_metrics(sym: str, price) -> dict | None:
    """Valuation figures from annual statements (Yahoo's fundamentals-timeseries, which usually still answers
    when profiles are refused). Loads in the background the first time; None until it is ready."""
    key = f"fund2:{sym}"
    f = peek(key)
    if f is None:
        if sym not in _FILLING:
            _FILLING.add(sym)

            def job():
                try:
                    get_fundamentals(sym)
                except Exception as exc:
                    log.info("statements %s failed: %s", sym, exc)
                finally:
                    _FILLING.discard(sym)
            _FILL_POOL.submit(job)
        return None
    ys = (f or {}).get("years") or []
    if not ys or not price:
        return None
    L, P = ys[-1], (ys[-2] if len(ys) > 1 else None)
    shares = f.get("shares") or L.get("shares")
    if not shares:
        return None
    cap = price * shares
    ev = cap + (f.get("debt") or 0) - (f.get("cash") or 0)
    rev, ebit, ni, fcf, da = L.get("revenue"), L.get("ebit"), L.get("netIncome"), L.get("fcf"), L.get("da") or 0
    ebitda = (ebit or 0) + da
    return {"cap": cap / 1e9, "pe": cap / ni if ni and ni > 0 else None, "evebitda": ev / ebitda if ebitda > 0 else None,
            "evsales": ev / rev if rev else None, "ps": cap / rev if rev else None,
            "growth": rev / P["revenue"] - 1 if P and P.get("revenue") and rev else None, "margin": ebit / rev if ebit is not None and rev else None,
            "fcfy": fcf / cap if fcf is not None else None, "dy": f.get("divYield") or None}


# =============================================================================
# News, crypto book, search
# =============================================================================
def get_news(sym: str) -> list[dict]:
    def load():
        items = []
        try:
            for n in (yf.Ticker(sym).news or [])[:15]:
                c = n.get("content", n)
                url = (c.get("canonicalUrl") or {}).get("url") if isinstance(c.get("canonicalUrl"), dict) else c.get("link")
                items.append({"title": c.get("title"), "url": url or n.get("link"), "site": (c.get("provider") or {}).get("displayName") if isinstance(c.get("provider"), dict) else n.get("publisher"),
                              "date": c.get("pubDate") or n.get("providerPublishTime"), "summary": (c.get("summary") or "")[:280]})
        except Exception as exc:
            log.info("yahoo news failed for %s: %s", sym, exc)
        name = (get_info(sym) or {}).get("shortName") or sym
        try:
            items += google_news(f'"{name}" when:7d' if name != sym else f"{sym} stock when:7d", 15)
        except Exception as exc:
            log.info("google news failed for %s: %s", sym, exc)
        return _dedupe(items)[:25]
    return cached(f"news:{sym}", 900, load)


def _dedupe(items: list[dict]) -> list[dict]:
    seen, out = set(), []
    for it in items:
        k = re.sub(r"\W+", " ", (it.get("title") or "").lower()).strip()[:70]
        if it.get("title") and it.get("url") and k not in seen:
            seen.add(k)
            out.append(it)
    return out


def google_news(query: str, n: int = 20) -> list[dict]:
    """Headlines from Google News RSS search: [{title, url, site, date (RSS text), ts (ms)}], newest first."""
    r = http_get("https://news.google.com/rss/search", params={"q": query, "hl": "en-US", "gl": "US", "ceid": "US:en"}, timeout=12, tries=2)
    out = []
    for it in ET.fromstring(r.text).findall(".//item")[: n * 2]:
        src = it.find("source")
        title = _html.unescape(it.findtext("title") or "").strip()
        site = ((src.text if src is not None else "") or "Google News").strip()
        if site and title.endswith(" - " + site):
            title = title[: -len(site) - 3]
        pub = it.findtext("pubDate") or ""
        try:
            ts = int(parsedate_to_datetime(pub).timestamp() * 1000)
        except (TypeError, ValueError):
            ts = None
        out.append({"title": title, "url": it.findtext("link"), "site": site, "date": pub, "ts": ts, "summary": ""})
    out.sort(key=lambda x: x["ts"] or 0, reverse=True)
    return _dedupe(out)[:n]


# Market news by theme (NEWS screen). Each theme lists the prices it tends to move,
# so the screen can show headlines next to the market's reaction.
NEWS_THEMES = [
    ("markets", "Markets", '"stock market" OR "Wall Street" OR "S&P 500" OR Nasdaq when:1d', ["^GSPC", "^NDX", "^RUT", "^VIX"]),
    ("fed", "Fed & rates", '"Federal Reserve" OR "Treasury yields" OR "rate cut" OR "rate hike" OR Powell when:2d', ["^IRX", "^TNX", "^TYX", "DX-Y.NYB"]),
    ("economy", "Inflation & economy", 'inflation OR CPI OR "jobs report" OR payrolls OR GDP OR recession when:3d', ["^TNX", "^GSPC", "GC=F", "DX-Y.NYB"]),
    ("geopolitics", "Geopolitics & trade", 'tariffs OR sanctions OR geopolitical OR "trade war" OR conflict markets when:2d', ["CL=F", "GC=F", "^VIX", "DX-Y.NYB"]),
    ("energy", "Energy & commodities", '"oil prices" OR OPEC OR "natural gas" OR "gold price" OR copper when:2d', ["CL=F", "BZ=F", "NG=F", "GC=F", "HG=F"]),
    ("asia", "China & Asia", '"China economy" OR yuan OR "Hang Seng" OR Nikkei OR "Bank of Japan" when:2d', ["^HSI", "^N225", "CNY=X", "JPY=X"]),
    ("tech", "Tech & AI", 'Nvidia OR "artificial intelligence" OR semiconductor OR "big tech" stocks when:2d', ["NVDA", "MSFT", "AAPL", "^NDX"]),
    ("earnings", "Earnings", 'earnings results guidance quarter when:2d', ["^GSPC", "^NDX", "^RUT"]),
    ("crypto", "Crypto", 'bitcoin OR ethereum OR "crypto market" when:1d', ["BTC-USD", "ETH-USD", "SOL-USD"]),
    ("mongolia", "Mongolia", 'Mongolia economy OR tugrik OR "Bank of Mongolia" OR "Oyu Tolgoi" OR "Mongolian coal" when:14d', ["MNT=X", "HG=F", "CNY=X"]),
]


def get_headlines() -> dict:
    """All news themes (each cached 10 min). A theme that fails comes back with an error, not an exception."""
    def one(key, query):
        return cached(f"theme:{key}", 600, lambda: google_news(query, 20), keep_empty_for=120)
    futs = {key: POOL.submit(one, key, q) for key, _, q, _ in NEWS_THEMES}
    themes = []
    for key, label, _, watch in NEWS_THEMES:
        try:
            items, err = futs[key].result(timeout=30), None
        except Exception as exc:
            log.info("news theme %s failed: %s", key, exc)
            items = peek(f"theme:{key}") or []
            err = "Google News didn't answer; showing the last headlines we had." if items else "Google News didn't answer. Try again in a minute."
        if not items and not err:
            err = "No headlines for this theme right now."
        themes.append({"key": key, "label": label, "watch": watch, "items": items, "error": err})
    return {"themes": themes, "asof": int(time.time() * 1000), "source": "Google News"}


def binance_symbol(sym: str) -> str | None:
    m = re.match(r"^([A-Z0-9]{2,10})-USD$", sym)
    return m.group(1) + "USDT" if m else None


def get_book(sym: str) -> dict:
    bs = binance_symbol(sym)
    if not bs:
        return {"level1": True}

    def load():
        base = "https://data-api.binance.vision/api/v3"
        d = requests.get(f"{base}/depth", params={"symbol": bs, "limit": 20}, headers=UA, timeout=6)
        t = requests.get(f"{base}/trades", params={"symbol": bs, "limit": 40}, headers=UA, timeout=6)
        d.raise_for_status()
        t.raise_for_status()
        dj, tj = d.json(), t.json()
        return {"pair": bs, "bids": [[float(p), float(q)] for p, q in dj.get("bids", [])], "asks": [[float(p), float(q)] for p, q in dj.get("asks", [])],
                "trades": [{"t": x["time"], "p": float(x["price"]), "q": float(x["qty"]), "side": "S" if x.get("isBuyerMaker") else "B"} for x in reversed(tj)],
                "src": "Binance public market data"}
    return cached(f"book:{bs}", 2, load)


def search_symbols(q: str) -> list[dict]:
    def load():
        res = yf.Search(q, max_results=10, news_count=0, lists_count=0, recommended=0, raise_errors=False)
        out = []
        for r in (res.quotes or [])[:10]:
            if r.get("symbol"):
                out.append({"sym": r["symbol"], "name": r.get("shortname") or r.get("longname") or "", "type": r.get("quoteType") or "", "exch": r.get("exchDisp") or r.get("exchange") or ""})
        return out
    return cached(f"search:{q.lower()}", 3600, load)


# =============================================================================
# Routes
# =============================================================================
def guard(fn):
    try:
        return fn()
    except HTTPException:
        raise
    except SourceError as exc:
        log.warning("request failed: %s", exc)
        raise HTTPException(502, str(exc))
    except Exception as exc:
        log.warning("request failed: %s: %s", type(exc).__name__, exc)
        if "ratelimit" in type(exc).__name__.lower() or "too many requests" in str(exc).lower():
            raise HTTPException(503, "Yahoo Finance is rate-limiting this server right now. Cached data is still served; new data returns in a few minutes.")
        raise HTTPException(502, f"Data provider error ({type(exc).__name__}). The source may be down or rate-limiting; try again in a minute.")


@app.get("/", response_class=HTMLResponse)
def page():
    if PAGE.exists():                 # development: serve the freshly built file
        return FileResponse(PAGE, media_type="text/html")
    if PAGE_HTML:                     # single-file build (agula.py): page is embedded below
        return HTMLResponse(PAGE_HTML)
    return HTMLResponse("<h1>agula_terminal.html is missing</h1><p>Run python build.py, or deploy the single-file agula.py.</p>", status_code=500)


@app.get("/health")
def health():
    return {"status": "ok", "app": "Agula Terminal", "version": VERSION, "fredKey": bool(FRED_KEY), "yahooProfiles": dict(PROFILE_STATS),
            "cached": len(_CACHE), "quotes": len(_QUOTES), "stats": dict(STATS), "universe": len(UNIVERSE),
            "bots": {"count": len(_BOTS), "running": sum(1 for b in _BOTS.values() if b["status"] == "running"), "engine": _BOT_ENGINE.get("owner"),
                     "protected": bool(BOT_TOKEN), "persistent": bool(os.environ.get("AGULA_DATA_DIR"))}}


@app.get("/api/quotes")
def api_quotes(symbols: str = Query(...)):
    syms = syms_ok(symbols, 120)
    if not syms:
        raise HTTPException(400, "No valid symbols.")
    return {"quotes": guard(lambda: get_quotes(syms)), "ttl": QUOTE_TTL}


@app.get("/api/history")
def api_history(symbol: str, tf: str = "1D"):
    s = sym_ok(symbol)
    if tf not in TF:
        raise HTTPException(400, "tf must be one of " + ", ".join(TF))
    bars = guard(lambda: get_history(s, tf))
    if not bars:
        raise HTTPException(404, f"No price history for {s}. Check the symbol (Yahoo format, e.g. AAPL, ^GSPC, EURUSD=X, GC=F, BTC-USD).")
    return {"symbol": s, "tf": tf, "bars": bars}


@app.get("/api/sparks")
def api_sparks(symbols: str):
    syms = syms_ok(symbols, 80)

    def load():
        df = _download(syms, period="1d", interval="5m")
        out = {}
        for s in syms:
            f = _frame_for(df, s, len(syms))
            if not f.empty and "Close" in f:
                c = f["Close"].dropna()
                k = 0.1 if (s in RATE_SYMS and len(c) and c.iloc[-1] > 20) else 1
                out[s] = [round(float(x) * k, 6) for x in c.values[-90:]]
        return out
    return {"sparks": guard(lambda: cached("sparks:" + ",".join(sorted(syms)), 120, load))}


@app.get("/api/meta")
def api_meta(symbols: str):
    syms = syms_ok(symbols, 40)
    futs = {s: POOL.submit(get_info, s) for s in syms}
    out = {}
    for s, f in futs.items():
        try:
            i = f.result(timeout=40)
        except Exception:
            i = {}
        if i:
            out[s] = {"name": i.get("shortName") or i.get("longName") or s, "type": i.get("quoteType"), "currency": i.get("currency"),
                      "exchange": i.get("fullExchangeName") or i.get("exchange"), "sector": i.get("sector"), "industry": i.get("industry")}
    return {"meta": out}


@app.get("/api/profile")
def api_profile(symbol: str):
    s = sym_ok(symbol)
    info = guard(lambda: profile_with_fallbacks(s))
    if not info:
        raise HTTPException(404, f"Yahoo Finance has no profile for {s}.")
    return {"symbol": s, "info": info}


@app.get("/api/fundamentals")
def api_fundamentals(symbol: str):
    s = sym_ok(symbol)
    f = guard(lambda: get_fundamentals(s))
    if not f:
        raise HTTPException(404, f"No annual financial statements for {s}. DCF works for operating companies (e.g. AAPL, MSFT, KO).")
    return f


@app.get("/api/options")
def api_options(symbol: str):
    s = sym_ok(symbol)
    src = guard(lambda: option_source(s))
    return {"symbol": s, "expirations": src["expirations"], "status": src["status"], "source": src["source"]}


@app.get("/api/options/chain")
def api_chain(symbol: str, expiry: str):
    s = sym_ok(symbol)
    if not re.match(r"^\d{4}-\d{2}-\d{2}$", expiry):
        raise HTTPException(400, "expiry must be YYYY-MM-DD")
    return guard(lambda: get_chain(s, expiry))


@app.get("/api/options/surface")
def api_surface(symbol: str, spot: float):
    s = sym_ok(symbol)
    return {"symbol": s, "slices": guard(lambda: cached(f"surface:{s}:{round(spot, 2)}", 600, lambda: get_surface(s, spot)))}


@app.get("/api/curve")
def api_curve():
    return guard(get_curve)


@app.get("/api/curve/history")
def api_curve_history(years: int = Query(6, ge=1, le=30)):
    """Daily US Treasury par yields, every tenor, for the last `years` years (default 6)."""
    return guard(lambda: get_curve_history(years))


@app.get("/api/curves/world")
def api_world_curves():
    """Government yield curves by region and EU 10-year yields by country (official sources, no FRED)."""
    return guard(get_world_curves)


# ---- SOVR: long-run monthly 10-year sovereign yields for research (crises, regimes, analogs, short backtests)
SOV_LR_OECD = {"US": "USA", "GB": "GBR", "JP": "JPN", "CA": "CAN", "AU": "AUS", "NZ": "NZL", "CH": "CHE", "NO": "NOR", "KR": "KOR", "MX": "MEX",
               "ZA": "ZAF", "IS": "ISL", "IL": "ISR", "CL": "CHL", "CO": "COL", "TR": "TUR"}
SOV_LR_EU = EU_SOV["EUR"] + EU_SOV["OTHER"]


def get_sovereign_longrun() -> dict:
    """Monthly 10-year government yields since 1960 (OECD) / 1990 (ECB) for ~33 countries: code -> [[YYYY-MM, %]]."""
    def load():
        got: dict[str, list[list]] = {}
        src: dict[str, str] = {}
        errs: list[str] = []
        try:
            r = http_get(ECB_IRS.format(areas="+".join(SOV_LR_EU)), params={"format": "csvdata", "startPeriod": "1990-01"},
                         headers={**BROWSER_UA, "Accept": "text/csv"}, timeout=45, tries=2)
            for a, sr in _sdmx_csv(r.text).items():
                if a in SOV_LR_EU and sr:
                    got[a], src[a] = sr, "ECB"
        except Exception as exc:
            errs.append(f"ECB: {str(exc)[:120] if isinstance(exc, SourceError) else type(exc).__name__}")
        iso = {**ISO3, **SOV_LR_OECD, "BE": "BEL", "AT": "AUT", "FI": "FIN", "HU": "HUN", "CZ": "CZE", "DK": "DNK"}
        need = [c for c in list(SOV_LR_OECD) + SOV_LR_EU if c not in got and c in iso]
        back = {iso[c]: c for c in need}
        for fmt in ("csvfile", "csv"):
            try:
                r = http_get(OECD_FINMARK.format(areas="+".join(iso[c] for c in need)), params={"startPeriod": "1960-01", "format": fmt},
                             headers={**UA, "Accept": "text/csv"}, timeout=45, tries=1)
                for a, sr in _sdmx_csv(r.text).items():
                    if a in back and sr and back[a] not in got:
                        got[back[a]], src[back[a]] = sr, "OECD"
                break
            except Exception as exc:
                errs.append(f"OECD ({fmt}): {str(exc)[:120] if isinstance(exc, SourceError) else type(exc).__name__}")
        if not got:
            raise SourceError("Neither the ECB nor the OECD returned sovereign yields: " + "; ".join(errs))
        series = {c: [[d[:7], round(v, 4)] for d, v in sr] for c, sr in got.items()}
        return {"asOf": datetime.now(timezone.utc).isoformat(timespec="seconds"), "series": series, "src": src, "errors": errs}
    return cached("sovlr:v1", 24 * 3600, load, persist=True)


@app.get("/api/sovereign/longrun")
def api_sovereign_longrun():
    """Long monthly 10-year sovereign yield history (ECB convergence yields, OECD long-term rates)."""
    return guard(get_sovereign_longrun)


@app.get("/api/bonds")
def api_bonds():
    return guard(get_bond_market)


@app.get("/api/diag/sources")
def api_diag_sources():
    """Can this server reach each data provider? (Answers in under ~10 s.)"""
    with _BOND["lock"]:
        by_src: dict[str, int] = defaultdict(int)
        for v in list(_BOND["series"].values()) + list(_BOND["sov"].values()):
            by_src[v.get("src") or "?"] += 1
        bond = {"loading": not _BOND["done"], "series": len(_BOND["series"]), "sovereigns": len(_BOND["sov"]), "bySource": dict(sorted(by_src.items())),
                "missing": _BOND["missing"][:60], "errors": _BOND["errors"][:8]}
    return {"probes": probe_sources(), "fredApiKey": bool(FRED_KEY), "bondLoader": bond,
            "hint": "If FRED or US Treasury fail here, the host blocks or throttles them: set FRED_API_KEY (free at fred.stlouisfed.org) or run Agula on another host."}


@app.get("/api/bonds/fed")
def api_bonds_fed():
    """30-day fed funds futures and the FOMC decision calendar, for meeting-by-meeting odds."""
    zq = guard(lambda: get_futures_curve("ZQ")) or {}
    target = None
    try:
        nf = nyfed_rates()
        if nf["DFEDTARL"] and nf["DFEDTARU"]:
            target = {"lo": nf["DFEDTARL"][-1][1], "hi": nf["DFEDTARU"][-1][1], "effr": nf["EFFR"][-1][1] if nf["EFFR"] else None,
                      "date": nf["DFEDTARL"][-1][0], "source": "New York Fed (EFFR and target range)"}
    except Exception as exc:
        log.info("nyfed target failed: %s", exc)
    return {"contracts": zq.get("contracts", []), "decisions": FOMC_DECISIONS, "calendarSource": FOMC_SOURCE, "target": target,
            "source": "CME 30-day fed funds futures via Yahoo Finance (delayed)"}


@app.get("/api/mm")
def api_money_markets():
    """Overnight benchmark rates (SOFR, €STR, SONIA, TONA), policy rates and funding gauges."""
    return guard(get_money_markets)


@app.get("/api/macro")
def api_macro():
    return {"indicators": guard(get_macro), "source": "FRED (Federal Reserve Bank of St. Louis)"}


@app.get("/api/calendar")
def api_calendar():
    return guard(get_calendar)


@app.get("/api/fx/rates")
def api_fx_rates():
    return {"rates": guard(get_fx_rates)}


@app.get("/api/universe")
def api_universe():
    return guard(get_universe)


@app.get("/api/news")
def api_news(symbol: str):
    s = sym_ok(symbol)
    return {"symbol": s, "news": guard(lambda: get_news(s))}


@app.get("/api/damodaran")
def api_damodaran(industry: str = "", sector: str = "", country: str = ""):
    """Damodaran's data plus the industry and country matched to a company (from Yahoo's industry, sector and country)."""
    d = guard(get_damodaran)
    name, how = match_damodaran_industry(industry[:80], sector[:80], sorted(d["industries"]))
    ctry = match_country(country[:60], d["countries"])
    return {**d, "match": {"industry": name, "how": how, "country": ctry, "us": "United States" if "United States" in d["countries"] else None}}


@app.post("/api/dcf/xlsx")
async def api_dcf_xlsx(request: Request):
    """Build the DCF Excel model (formulas, charts, tables) from the model shown in the browser."""
    raw = await request.body()
    if len(raw) > 3_000_000:
        raise HTTPException(413, "Model too large to export.")
    try:
        payload = json.loads(raw)
    except ValueError:
        raise HTTPException(400, "The export request wasn't valid JSON.")
    try:
        data = await asyncio.to_thread(build_dcf_workbook, payload)
    except HTTPException:
        raise
    except Exception as exc:
        log.exception("xlsx export failed")
        raise HTTPException(500, f"Couldn't build the Excel file ({type(exc).__name__}). CSV export still works.")
    sym = re.sub(r"[^A-Za-z0-9._-]", "", str((payload.get("meta") or {}).get("sym") or "model"))[:20] or "model"
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": f'attachment; filename="{sym}_DCF_model.xlsx"', "Cache-Control": "no-store"})


@app.get("/api/headlines")
def api_headlines():
    return guard(get_headlines)


@app.get("/api/book")
def api_book(symbol: str):
    s = sym_ok(symbol)
    return guard(lambda: get_book(s))


@app.get("/api/search")
def api_search(q: str = Query(..., min_length=1, max_length=40)):
    return {"results": guard(lambda: search_symbols(q.strip()))}


# =============================================================================
# DCF Excel model (XlsxWriter): live formulas, native charts, formatted tables
# =============================================================================
# The browser posts the model it shows; this builds a workbook whose formulas
# reproduce that model (each formula also stores the browser's value, so the
# file reads correctly even before Excel recalculates). Blue cells are inputs.
def _q(sheet: str) -> str:
    return f"'{sheet}'" if re.search(r"[^A-Za-z0-9_]", sheet) else sheet


def _cell(r: int, c: int, abs_: bool = False) -> str:
    from xlsxwriter.utility import xl_rowcol_to_cell
    return xl_rowcol_to_cell(r, c, row_abs=abs_, col_abs=abs_)


def _f(x, default=None):
    try:
        v = float(x)
        return v if math.isfinite(v) else default
    except (TypeError, ValueError):
        return default


class _DcfBook:
    MONEY, PCT, PCT2, MULT, NUM2, PRICE, YEAR = "#,##0;[Red]-#,##0", "0.0%", "0.00%", '0.00"x"', "0.00", "#,##0.00", "0"

    def __init__(self, p: dict):
        import xlsxwriter
        self.p, self.A = p, p.get("A") or {}
        self.buf = io.BytesIO()
        self.wb = xlsxwriter.Workbook(self.buf, {"in_memory": True, "nan_inf_to_errors": True, "strings_to_numbers": False, "strings_to_formulas": True})
        self.wb.set_properties({"title": f"DCF model {p['meta'].get('sym')}", "author": "Agula Terminal", "comments": "Generated by Agula Terminal"})
        self.fmts: dict = {}
        self.names: dict = {}
        base = {"font_name": "Calibri", "font_size": 10}
        self.F = lambda **k: self._fmt(base, k)

    def _fmt(self, base, k):
        key = tuple(sorted({**base, **k}.items()))
        if key not in self.fmts:
            self.fmts[key] = self.wb.add_format({**base, **k})
        return self.fmts[key]

    # styles
    def title(self): return self.F(bold=True, font_size=15, font_color="#1F2937")
    def sub(self): return self.F(italic=True, font_color="#6B7280")
    def head(self): return self.F(bold=True, font_color="#FFFFFF", bg_color="#1F3A5F", border=1, border_color="#1F3A5F", align="center", valign="vcenter", text_wrap=True)
    def sect(self): return self.F(bold=True, font_color="#1F3A5F", bottom=2, bottom_color="#1F3A5F")
    def lab(self, bold=False, indent=0): return self.F(bold=bold, indent=indent)
    def inp(self, nf): return self.F(num_format=nf, font_color="#1D4ED8", bg_color="#FFF7D6", border=1, border_color="#E5D9A8")
    def calc(self, nf, bold=False, top=False): return self.F(num_format=nf, bold=bold, top=1 if top else 0, top_color="#9CA3AF")
    def link(self, nf): return self.F(num_format=nf, font_color="#047857")
    def key(self, nf): return self.F(num_format=nf, bold=True, font_size=12, font_color="#1F3A5F", bg_color="#E8F0FB", border=1, border_color="#9DB5D9")
    def note(self): return self.F(font_color="#6B7280", italic=True, text_wrap=True, valign="top")

    def name(self, nm: str, sheet: str, r: int, c: int):
        self.wb.define_name(nm, f"={_q(sheet)}!{_cell(r, c, True)}")
        self.names[nm] = (sheet, r, c)

    def ref(self, sheet: str, r: int, c: int, abs_=True) -> str:
        return f"{_q(sheet)}!{_cell(r, c, abs_)}"

    def build(self) -> bytes:
        p, A = self.p, self.A
        self.hist = sorted([y for y in p.get("hist") or [] if _f(y.get("revenue"))], key=lambda y: y["year"])
        self.rows = p.get("rows") or []
        self.N = len(self.rows)
        # sheet order shown to the user
        self.ws = {n: self.wb.add_worksheet(n) for n in ("Summary", "Inputs", "Cost of capital", "DCF", "Drivers", "Sensitivity", "Scenarios", "Historicals", "Peers & industry", "Damodaran", "Chart data", "Notes")}
        for nm, ws in self.ws.items():
            ws.hide_gridlines(2)
            ws.set_zoom(90)
            ws.set_landscape()
            ws.set_paper(9)                      # A4
            ws.fit_to_pages(1, 0)                # one page wide, as many tall as needed
            ws.set_margins(left=0.4, right=0.4, top=0.5, bottom=0.5)
            ws.set_footer(f"&L&8Agula Terminal · {self.p['meta'].get('sym')} DCF&R&8&A · page &P of &N")
        self.ws["Summary"].activate()
        self.sheet_historicals()
        self.sheet_damodaran()
        self.sheet_drivers()
        self.sheet_inputs()
        self.sheet_coc()
        self.sheet_dcf()
        self.sheet_sensitivity()
        self.sheet_scenarios()
        self.sheet_peers()
        self.sheet_chartdata()
        self.sheet_summary()
        self.sheet_notes()
        self.wb.close()
        return self.buf.getvalue()

    # ------------------------------------------------------------------ Historicals (Excel table)
    def sheet_historicals(self):
        ws, M = self.ws["Historicals"], 1e6
        ws.write(0, 0, "Historical financials ($ millions)", self.title())
        ws.write(1, 0, f"Source: {self.p['meta'].get('source') or 'Yahoo Finance'}. Invested capital = book equity + debt − cash.", self.sub())
        cols = [("Fiscal year", "year", self.YEAR, 1), ("Revenue", "revenue", self.MONEY, M), ("Gross profit", "grossProfit", self.MONEY, M), ("EBIT", "ebit", self.MONEY, M),
                ("D&A", "da", self.MONEY, M), ("Capex", "capex", self.MONEY, M), ("Interest expense", "interest", self.MONEY, M), ("Pre-tax income", "pretax", self.MONEY, M),
                ("Effective tax rate", "taxRate", self.PCT, 1), ("Net income", "netIncome", self.MONEY, M), ("Operating cash flow", "ocf", self.MONEY, M), ("Free cash flow", "fcf", self.MONEY, M),
                ("Change in working capital (cash flow)", "dWC", self.MONEY, M), ("Book equity", "equityBook", self.MONEY, M), ("Total debt", "debtBook", self.MONEY, M), ("Cash & investments", "cashBook", self.MONEY, M)]
        self.hcol = {k: j for j, (_, k, _, _) in enumerate(cols)}
        n = len(cols)
        self.hcol.update({"ic": n, "margin": n + 1, "growth": n + 2})
        r0 = 3
        self.hrow = {}
        data = []
        for i, y in enumerate(self.hist):
            r = r0 + 1 + i
            self.hrow[y["year"]] = r
            row = []
            for _, k, _, sc in cols:
                v = _f(y.get(k))
                row.append(None if v is None else (v / sc if sc != 1 else v))
            eq, de, ca = (_cell(r, self.hcol[k]) for k in ("equityBook", "debtBook", "cashBook"))
            row.append(f"=IF(AND(ISNUMBER({eq}),ISNUMBER({de}),ISNUMBER({ca})),{eq}+{de}-{ca},\"\")")
            row.append(f"=IF(ISNUMBER({_cell(r, 3)}),{_cell(r, 3)}/{_cell(r, 1)},\"\")")
            row.append(f"={_cell(r, 1)}/{_cell(r - 1, 1)}-1" if i else "")
            data.append(row)
        headers = [{"header": h, "format": self.F(num_format=nf)} for h, _, nf, _ in cols] + [
            {"header": "Invested capital", "format": self.F(num_format=self.MONEY)}, {"header": "EBIT margin", "format": self.F(num_format=self.PCT)}, {"header": "Revenue growth", "format": self.F(num_format=self.PCT)}]
        if data:
            ws.add_table(r0, 0, r0 + len(data), n + 2, {"data": data, "columns": headers, "style": "Table Style Medium 2", "name": "Historicals", "autofilter": False})
        ws.set_column(0, 0, 11)
        ws.set_column(1, n + 2, 14)
        ws.freeze_panes(r0 + 1, 1)

    def H(self, year: int, key: str) -> str | None:
        r = self.hrow.get(year)
        return None if r is None else self.ref("Historicals", r, self.hcol[key], False)

    # ------------------------------------------------------------------ Damodaran data
    def sheet_damodaran(self):
        ws, d = self.ws["Damodaran"], self.p.get("damodaran") or {}
        ws.write(0, 0, "Damodaran data used (NYU Stern, pages.stern.nyu.edu/~adamodar)", self.title())
        ws.write(1, 0, "Industry averages are January data for US companies; the implied equity risk premium is updated monthly.", self.sub())
        self.dref = {}
        if not d:
            ws.write(3, 0, "Damodaran's data was unavailable when this model was built; fallbacks were used (see Inputs).", self.note())
            self.rating_rng = None
            return
        ind, mk = d.get("industry") or {}, d.get("market") or {}
        fields = [("Number of firms", "firms", "#,##0"), ("Levered beta", "beta", self.NUM2), ("Debt / equity", "de", self.PCT), ("Unlevered beta", "betaU", self.NUM2),
                  ("Unlevered beta corrected for cash", "betaUCash", self.NUM2), ("Effective tax rate", "taxEffective", self.PCT), ("Cost of equity", "ke", self.PCT2),
                  ("Pre-tax cost of debt", "kdPre", self.PCT2), ("Debt / (debt + equity)", "debtRatio", self.PCT), ("Cost of capital", "wacc", self.PCT2),
                  ("Gross margin", "grossMargin", self.PCT), ("Pre-tax operating margin", "opMargin", self.PCT), ("Net margin", "netMargin", self.PCT), ("EBITDA / sales", "ebitdaMargin", self.PCT),
                  ("Net capex / sales", "netCapexSales", self.PCT), ("Sales / invested capital", "salesToCapital", self.NUM2), ("Non-cash working capital / sales", "nwcSales", self.PCT),
                  ("Return on capital", "roc", self.PCT), ("Revenue growth, last 5 years", "revGrowthHist", self.PCT), ("Expected revenue growth, next 5 years", "revGrowthExp", self.PCT)]
        ws.write_row(3, 0, ["Measure", d.get("industryName") or "Industry", "Total market"], self.head())
        for i, (lab, k, nf) in enumerate(fields):
            r = 4 + i
            ws.write(r, 0, lab, self.lab())
            for j, src in ((1, ind), (2, mk)):
                v = _f(src.get(k))
                ws.write(r, j, v if v is not None else "n/a", self.F(num_format=nf))
            self.dref[k] = (r, 1)
        r = 4 + len(fields) + 1
        ws.write(r, 0, "Country", self.sect())
        c, us = d.get("country") or {}, d.get("us") or {}
        ws.write_row(r + 1, 0, ["Measure", c.get("name") or "Country", "United States"], self.head())
        for i, (lab, k, nf) in enumerate([("Moody's rating", "rating", "@"), ("Default spread", "defaultSpread", self.PCT2), ("Country risk premium", "crp", self.PCT2), ("Equity risk premium", "erp", self.PCT2), ("Corporate tax rate", "tax", self.PCT)]):
            ws.write(r + 2 + i, 0, lab, self.lab())
            for j, src in ((1, c), (2, us)):
                v = src.get(k)
                ws.write(r + 2 + i, j, v if isinstance(v, str) else (_f(v) if _f(v) is not None else "n/a"), self.F(num_format=nf))
        r += 9
        erp = d.get("erp") or {}
        ws.write(r, 0, "Implied equity risk premium (S&P 500)", self.sect())
        ws.write(r + 1, 0, "Value", self.lab())
        ws.write(r + 1, 1, _f(erp.get("value")), self.F(num_format=self.PCT2))
        ws.write(r + 2, 0, "As of", self.lab())
        ws.write(r + 2, 1, str(erp.get("date") or ""))
        ws.write(r + 3, 0, "Source", self.lab())
        ws.write(r + 3, 1, str(erp.get("source") or ""))
        r += 5
        # synthetic rating table actually used (sorted by lower bound for LOOKUP)
        ratings = d.get("ratings") or {}
        A = self.A
        mcap = (_f(A.get("price"), 0) or 0) * (_f(A.get("shares"), 0) or 0)
        key = "financial" if A.get("financial") and ratings.get("financial") else "small" if mcap < 5e9 and ratings.get("small") else "large"
        tab = sorted(ratings.get(key) or [], key=lambda x: x[0])
        ws.write(r, 0, f"Interest coverage → rating → default spread ({'financial firms' if key == 'financial' else 'smaller firms' if key == 'small' else 'large non-financial firms'})", self.sect())
        if tab:
            ws.add_table(r + 1, 0, r + 1 + len(tab), 3, {"data": [[t[0], t[1], t[2], t[3]] for t in tab], "name": "SyntheticRatings", "style": "Table Style Light 9", "autofilter": False,
                                                       "columns": [{"header": "Coverage greater than", "format": self.F(num_format="0.00")}, {"header": "Up to", "format": self.F(num_format="0.00")},
                                                                   {"header": "Rating"}, {"header": "Default spread", "format": self.F(num_format=self.PCT2)}]})
            self.rating_rng = (r + 2, r + 1 + len(tab))
        else:
            self.rating_rng = None
        r += len(tab) + 3
        links = d.get("links") or {}
        ws.write(r, 0, "Source pages", self.sect())
        for i, (k, u) in enumerate(sorted(links.items())):
            ws.write_url(r + 1 + i, 0, u, string=f"{k}: {u}")
        ws.set_column(0, 0, 42)
        ws.set_column(1, 2, 22)
        ws.set_column(3, 3, 16)

    def D(self, k: str) -> str | None:
        rc = self.dref.get(k)
        return None if not rc else self.ref("Damodaran", *rc)

    # ------------------------------------------------------------------ Drivers (history -> assumptions)
    def sheet_drivers(self):
        ws, A = self.ws["Drivers"], self.A
        ws.write(0, 0, "Forecast drivers derived from history", self.title())
        ws.write(1, 0, "Each method column is an Excel formula over the historical ratios to its left (clamped to a sane range). The 'Used' column feeds the Inputs sheet; blue = typed by hand.", self.sub())
        drivers = self.p.get("drivers") or []
        years = sorted({h["year"] for d in drivers for h in d.get("hist") or []})
        meth = ["avg", "wavg", "median", "latest", "trend", "cagr", "industry"]
        mlab = {"avg": "Average", "wavg": "Recent-weighted", "median": "Median", "latest": "Latest", "trend": "Linear trend", "cagr": "CAGR", "industry": "Industry (Damodaran)"}
        hdr = ["Driver"] + [f"FY{y}" for y in years] + [mlab[m] for m in meth] + ["Method used", "Used"]
        r0 = 3
        ws.write_row(r0, 0, hdr, self.head())
        ws.write(r0 + 1, 0, "Fiscal year", self.lab(True))
        ycol = {y: 1 + j for j, y in enumerate(years)}
        for y, c in ycol.items():
            ws.write(r0 + 1, c, y, self.F(num_format="0", bold=True, align="right"))
        mcol = {m: 1 + len(years) + j for j, m in enumerate(meth)}
        c_used_m, c_used = 1 + len(years) + len(meth), 2 + len(years) + len(meth)
        self.drv_used = {}
        lo_hi = {"growth": (-0.3, 0.6), "margin": (-0.3, 0.7), "taxEff": (0, 0.45), "s2c": (0.2, 12), "daPct": (0, 0.4), "capexPct": (0, 0.6), "nwcPct": (-0.3, 0.5)}
        for i, d in enumerate(drivers):
            r, key = r0 + 2 + i, d["key"]
            nf = self.PCT if d.get("unit") == "%" else self.MULT
            lo, hi = lo_hi.get(key, (-1e9, 1e9))
            clamp = lambda e: f"MAX({lo},MIN({hi},{e}))"
            ws.write(r, 0, d["label"], self.lab())
            present = []
            for h in d.get("hist") or []:
                y, c = h["year"], ycol[h["year"]]
                fx = self._hist_formula(key, y)
                v = _f(h.get("v"))
                if fx:
                    ws.write_formula(r, c, fx, self.link(nf), v)
                else:
                    ws.write(r, c, v, self.F(num_format=nf))
                present.append((y, c))
            cand = d.get("cand") or {}
            cells = [_cell(r, c) for _, c in present]
            contiguous = len(present) > 0 and all(present[k + 1][1] == present[k][1] + 1 for k in range(len(present) - 1))
            rng = f"{cells[0]}:{cells[-1]}" if contiguous and cells else ",".join(cells)
            yrs = f"{_cell(r0 + 1, present[0][1], True)}:{_cell(r0 + 1, present[-1][1], True)}" if contiguous and cells else None
            fm = {}
            if cells and key != "nwcPct":
                fm["avg"] = clamp(f"AVERAGE({rng})")
                fm["median"] = clamp(f"MEDIAN({rng})")
                fm["latest"] = clamp(cells[-1])
                fm["wavg"] = clamp("(" + "+".join(f"{c}*{k + 1}" for k, c in enumerate(cells)) + f")/{sum(range(1, len(cells) + 1))}")
                if len(cells) >= 3 and yrs and key != "growth":
                    fm["trend"] = clamp(f"FORECAST({_cell(r0 + 1, present[-1][1])}+{3 if key == 'margin' else 1},{rng},{yrs})")
            if key == "nwcPct" and present:
                num = "+".join(f"{self.H(y, 'dWC')}" for y, _ in present if self.H(y, "dWC"))
                den = "+".join(f"({self.H(y, 'revenue')}-{self.H(self._prev(y), 'revenue')})" for y, _ in present if self._prev(y) is not None)
                if num and den:
                    fm["avg"] = clamp(f"-({num})/({den})")
            if key == "growth":
                win = self._window()
                if len(win) >= 2:
                    f0, f1 = win[0], win[-1]
                    fm["cagr"] = clamp(f"({self.H(f1, 'revenue')}/{self.H(f0, 'revenue')})^(1/({self.H(f1, 'year')}-{self.H(f0, 'year')}))-1")
                if len(win) >= 3:
                    revs = f"{self.H(win[0], 'revenue')}:{_cell(self.hrow[win[-1]], self.hcol['revenue'])}"
                    yrsH = f"{self.H(win[0], 'year')}:{_cell(self.hrow[win[-1]], self.hcol['year'])}"
                    fm["trend"] = clamp(f"FORECAST({self.H(win[-1], 'year')}+1,{revs},{yrsH})/{self.H(win[-1], 'revenue')}-1")
            ind = self._industry_formula(key)
            if ind and cand.get("industry") is not None:
                fm["industry"] = clamp(ind)
            for m in meth:
                c = mcol[m]
                v = _f(cand.get(m))
                if v is None:
                    ws.write(r, c, "", self.F())
                elif m in fm:
                    ws.write_formula(r, c, "=" + fm[m], self.calc(nf), v)
                else:
                    ws.write(r, c, v, self.F(num_format=nf))
            m = d.get("method") or "manual"
            ws.write(r, c_used_m, d.get("methodLabel") or m, self.lab())
            val = _f(d.get("value"))
            if m == "manual" or m not in mcol:
                ws.write(r, c_used, val, self.inp(nf))
            else:
                ws.write_formula(r, c_used, f"={_cell(r, mcol[m])}", self.calc(nf, bold=True), val)
            self.drv_used[key] = (r, c_used)
        ws.set_column(0, 0, 40)
        ws.set_column(1, c_used, 12)
        ws.set_column(c_used_m, c_used_m, 24)
        ws.freeze_panes(r0 + 2, 1)
        ws.write(r0 + 3 + len(drivers), 0, "Recent-weighted gives the latest year the most weight (1, 2, 3 …). Linear trend extrapolates a least-squares line one year ahead (three years for the margin; for growth, the fitted revenue).", self.sub())

    def _window(self):
        look = int(_f(self.A.get("look"), 5) or 5)
        ys = [y["year"] for y in self.hist]
        return ys[-min(look, len(ys)):]

    def _prev(self, y):
        ys = [h["year"] for h in self.hist]
        i = ys.index(y) if y in ys else -1
        return ys[i - 1] if i > 0 else None

    def _hist_formula(self, key, y):
        H, p = self.H, self._prev(y)
        if H(y, "revenue") is None:
            return None
        if key == "growth" and p is not None:
            return f"={H(y, 'revenue')}/{H(p, 'revenue')}-1"
        if key == "margin":
            return f"={H(y, 'ebit')}/{H(y, 'revenue')}"
        if key == "taxEff":
            return f"={H(y, 'taxRate')}"
        if key == "s2c":
            return f"={H(y, 'revenue')}/{H(y, 'ic')}"
        if key == "daPct":
            return f"={H(y, 'da')}/{H(y, 'revenue')}"
        if key == "capexPct":
            return f"=ABS({H(y, 'capex')})/{H(y, 'revenue')}"
        if key == "nwcPct" and p is not None:
            return f"=-{H(y, 'dWC')}/({H(y, 'revenue')}-{H(p, 'revenue')})"
        return None

    def _industry_formula(self, key):
        D = self.D
        if key == "growth":
            return D("revGrowthExp") if self._dv("revGrowthExp") is not None else D("revGrowthHist")
        if key == "margin":
            return D("opMargin")
        if key == "taxEff":
            return D("taxEffective")
        if key == "s2c":
            return D("salesToCapital")
        if key == "nwcPct":
            return D("nwcSales")
        if key == "daPct" and D("ebitdaMargin") and D("opMargin"):
            return f"MAX(0,{D('ebitdaMargin')}-{D('opMargin')})"
        if key == "capexPct" and D("netCapexSales") and D("ebitdaMargin") and D("opMargin"):
            return f"{D('netCapexSales')}+MAX(0,{D('ebitdaMargin')}-{D('opMargin')})"
        return None

    def _dv(self, k):
        return _f(((self.p.get("damodaran") or {}).get("industry") or {}).get(k))

    # ------------------------------------------------------------------ Inputs
    def sheet_inputs(self):
        ws, A, p, M = self.ws["Inputs"], self.A, self.p, 1e6
        meta, coc = p["meta"], p.get("coc") or {}
        ws.write(0, 0, f"{meta.get('name')} ({meta.get('sym')}) — model inputs", self.title())
        ws.write(1, 0, "Blue cells are inputs: change them and every sheet recalculates. Green cells link to other sheets; black cells are formulas.", self.sub())
        ws.write_row(3, 0, ["Input", "Value", "Source / note"], self.head())
        r = [4]

        def sec(t):
            r[0] += 1
            ws.write(r[0], 0, t, self.sect())
            r[0] += 1

        def put(label, nm, value, nf, note="", kind="inp", formula=None):
            fmt = self.inp(nf) if kind == "inp" else self.link(nf) if kind == "link" else self.calc(nf)
            ws.write(r[0], 0, label, self.lab(indent=1))
            if formula:
                ws.write_formula(r[0], 1, formula, fmt, value if value is not None else "")
            else:
                ws.write(r[0], 1, value if value is not None else "", fmt)
            if note:
                ws.write_string(r[0], 2, note, self.F(font_color="#6B7280"))
            if nm:
                self.name(nm, "Inputs", r[0], 1)
            r[0] += 1

        sec("Company")
        put("Company", None, meta.get("name"), "@", meta.get("sector") or "", "calc")
        put("Ticker", None, meta.get("sym"), "@", meta.get("currency") or "", "calc")
        put("Share price", "SharePrice", _f(A.get("price")), self.PRICE, "Yahoo Finance, delayed")
        put("Diluted shares (m)", "Shares", _f(A.get("shares"), 0) / M, "#,##0.0", "latest filing")
        put("Total debt ($m)", "Debt", max(_f(A.get("debt"), 0), 0) / M, self.MONEY, "latest balance sheet")
        put("Net debt ($m)", "NetDebt", _f(A.get("netDebt"), 0) / M, self.MONEY, "debt − cash")
        put("Minority interest ($m)", "Minority", _f(A.get("minority"), 0) / M, self.MONEY)
        put("Non-operating assets ($m)", "NonOperating", _f(A.get("investments"), 0) / M, self.MONEY)
        put("Market capitalisation ($m)", "MarketCap", (_f(A.get("price"), 0) * _f(A.get("shares"), 0)) / M, self.MONEY, "price × shares", "calc", "=SharePrice*Shares")
        sec(f"Base year (FY{A.get('baseYear')})")
        put("Base fiscal year", "BaseYear", int(A.get("baseYear") or 0), "0", "", "calc")
        by = int(A.get("baseYear") or 0)
        put("Revenue ($m)", "Revenue0", _f(A.get("revenue0"), 0) / M, self.MONEY, "Historicals", "link", f"={self.H(by, 'revenue')}" if self.H(by, "revenue") else None)
        put("EBIT margin", "Margin0", _f(A.get("margin0")), self.PCT, "Historicals", "link", f"={self.H(by, 'ebit')}/{self.H(by, 'revenue')}" if self.H(by, "ebit") else None)
        L = self.hist[-1] if self.hist else {}
        put("EBIT ($m)", "EBIT0", _f(L.get("ebit"), 0) / M, self.MONEY, "Historicals", "link", f"={self.H(by, 'ebit')}" if self.H(by, "ebit") else None)
        put("Interest expense ($m)", "Interest0", _f(L.get("interest"), 0) / M, self.MONEY, "Historicals", "link", f"={self.H(by, 'interest')}" if self.H(by, "interest") else None)
        ic_note = "book equity + debt − cash" if self.H(by, "ic") and _f(L.get("equityBook")) is not None else "estimated: revenue ÷ sales-to-capital"
        put("Invested capital ($m)", "InvestedCapital0", _f(A.get("ic0"), 0) / M, self.MONEY, ic_note, "link" if "book" in ic_note else "inp",
            f"={self.H(by, 'ic')}" if "book" in ic_note else None)
        sec("Operating drivers (from the Drivers sheet)")
        for key, nm, lab, nf in (("growth", "GrowthHigh", "Revenue growth, high-growth years", self.PCT2), ("margin", "MarginTarget", "Target EBIT margin", self.PCT2),
                                 ("taxEff", "TaxEffective", "Effective tax rate (early years)", self.PCT2), ("s2c", "SalesToCapital", "Sales-to-capital ratio", self.NUM2),
                                 ("daPct", "DAPct", "D&A, % of revenue", self.PCT2), ("capexPct", "CapexPct", "Capex, % of revenue", self.PCT2), ("nwcPct", "NWCPct", "Working capital, % of revenue change", self.PCT2)):
            rc = self.drv_used.get(key)
            field = {"growth": "g1", "margin": "marginTarget"}.get(key, key)
            v = _f(A.get(field))
            if rc:
                put(lab, nm, v, nf, "Drivers sheet", "link", f"={self.ref('Drivers', *rc)}")
            else:
                put(lab, nm, v, nf)
        sec("Model structure")
        put("Forecast years", "YearsN", self.N, "0", "fixed by the model's columns (change it in Agula)", "calc")
        put("High-growth years", "YearsHigh", int(A.get("hgYears") or 5), "0", "then growth, tax and cost of capital fade to stable")
        put("Margin reaches target in year", "MarginYear", int(A.get("convYear") or 5), "0")
        put("Reinvestment method (1 sales-to-capital, 2 capex − D&A + working capital)", "ReinvMethod", 2 if A.get("reinvMethod") == "items" else 1, "0")
        put("Terminal value method (1 stable growth, 2 exit multiple, 3 average)", "TVMethod", {"exit": 2, "blend": 3}.get(A.get("tvMethod"), 1), "0")
        put("Mid-year discounting (1 yes, 0 no)", "MidYear", 1 if A.get("midYear") else 0, "0")
        put("Exit EV/EBITDA", "ExitMultiple", _f(A.get("exitMultiple")), self.MULT, "median of comparable companies")
        self._tg_row = r[0]
        r[0] += 1                                           # terminal growth (formula needs the stable WACC)
        self._roic_row = r[0]
        r[0] += 1
        sec("Cost of capital inputs")
        dam = bool(self.p.get("damodaran"))
        put("Risk-free rate (10-year Treasury)", "RiskFree", _f(A.get("rf")), self.PCT2, "US Treasury / FRED")
        put("Implied equity risk premium", "ERPImplied", _f(A.get("erp")), self.PCT2, (A.get("src") or {}).get("erp", ""))
        put("Country risk adjustment", "CountryRisk", _f(A.get("crp")), self.PCT2, (A.get("src") or {}).get("crp", ""))
        put("Unlevered beta (cash-corrected)", "BetaUnlevered", _f(A.get("betaU")), self.NUM2, (A.get("src") or {}).get("betaU", ""),
            "link" if dam and self.D("betaUCash") and A.get("betaMethod") == "bottomup" else "inp", f"={self.D('betaUCash')}" if dam and self.D("betaUCash") and abs((_f(A.get("betaU"), 0) or 0) - (self._dv("betaUCash") or -9)) < 1e-9 else None)
        de_formula = "=Debt/MarketCap" if A.get("deMethod") == "company" else (f"={self.D('de')}" if A.get("deMethod") == "industry" and self.D("de") else None)
        put("Debt / equity (market)", "DERatio", _f(A.get("de")), self.PCT2, {"company": "company: debt ÷ market cap", "industry": "Damodaran industry"}.get(A.get("deMethod"), "manual"), "calc" if de_formula else "inp", de_formula)
        put("Marginal tax rate", "TaxMarginal", _f(A.get("taxMarg")), self.PCT2, (A.get("src") or {}).get("taxMarg", ""))
        put("Beta method (1 bottom-up, 2 regression, 3 industry levered, 4 manual)", "BetaMethod", {"regression": 2, "industry": 3, "manual": 4}.get(A.get("betaMethod"), 1), "0")
        put("Regression beta (Yahoo)", "BetaRegression", _f(A.get("betaRegression")), self.NUM2)
        put("Industry levered beta", "BetaIndustry", _f(A.get("betaIndustry")), self.NUM2, "Damodaran")
        put("Manual beta", "BetaManual", _f(A.get("betaManual")), self.NUM2)
        put("Interest coverage (EBIT ÷ interest)", "Coverage", _f(A.get("coverage")), "0.00", "", "calc", "=IF(Interest0>0,EBIT0/Interest0,100)")
        put("Cost of debt method (1 synthetic rating, 2 interest ÷ debt, 3 manual)", "KdMethod", {"actual": 2, "manual": 3}.get(A.get("kdMethod"), 1), "0")
        spread_formula = None
        if self.rating_rng and A.get("rating") != "manual spread":
            a, b = self.rating_rng
            spread_formula = f"=LOOKUP(Coverage,Damodaran!$A${a + 1}:$A${b + 1},Damodaran!$D${a + 1}:$D${b + 1})"
        put("Company default spread (synthetic rating)", "SpreadCompany", _f(A.get("kdSpread")), self.PCT2, f"rating {A.get('rating') or '—'}", "calc" if spread_formula else "inp", spread_formula)
        if self.rating_rng:
            a, b = self.rating_rng
            put("Synthetic rating", "Rating", A.get("rating") or "", "@", "Damodaran interest-coverage table", "calc", f"=LOOKUP(Coverage,Damodaran!$A${a + 1}:$A${b + 1},Damodaran!$C${a + 1}:$C${b + 1})" if A.get("rating") != "manual spread" else None)
        put("Country default spread", "SpreadCountry", _f(A.get("ctrySpread"), 0), self.PCT2, "Damodaran country table (0 for US companies)")
        kd_act = _f(A.get("kdActual"))
        put("Interest ÷ debt (actual)", "KdActual", kd_act, self.PCT2, "", "calc", "=IF(AND(Debt>0,Interest0>0),MAX(0.01,MIN(0.2,Interest0/Debt)),\"\")")
        put("Manual pre-tax cost of debt", "KdManual", _f(A.get("kdManual")), self.PCT2)
        put("Stable beta", "BetaStable", _f(A.get("stableBeta"), 1), self.NUM2, "mature firms move towards 1")
        put("Stable debt / capital", "DebtRatioStable", _f(A.get("stableWd")), self.PCT2, "Damodaran industry D/(D+E)")
        put("WACC override (blank = build-up)", "WACCOverride", _f(A.get("waccOverride")), self.PCT2)
        put("Stable WACC override (blank = build-up)", "WACCStableOverride", _f(A.get("stableWaccOverride")), self.PCT2)
        put("WACC shift for sensitivity (normally 0)", "WACCShift", _f(A.get("waccShift"), 0), self.PCT2)
        ws.set_column(0, 0, 66)
        ws.set_column(1, 1, 16)
        ws.set_column(2, 2, 60)
        ws.freeze_panes(4, 0)

    def finish_inputs(self):
        """Terminal growth and stable ROIC depend on the stable WACC, so they are written after the Cost of capital sheet."""
        ws, A = self.ws["Inputs"], self.A
        tg, rm = A.get("tgMethod"), A.get("roicMethod")
        tg_f = {"lower": "=MIN(RiskFree,WACCStable-0.01,MAX(GrowthHigh,0.02))", "rf": "=MIN(RiskFree,WACCStable-0.01)", "inflation": "=0.025"}.get(tg)
        tg_note = {"lower": "lower of risk-free rate and high growth (min 2%)", "rf": "risk-free rate (Damodaran)", "inflation": "long-run nominal GDP"}.get(tg, "manual")
        ws.write(self._tg_row, 0, "Terminal (stable) growth", self.lab(indent=1))
        if tg_f:
            ws.write_formula(self._tg_row, 1, tg_f, self.calc(self.PCT2), _f(A.get("termGrowth")))
        else:
            ws.write(self._tg_row, 1, _f(A.get("termGrowth")), self.inp(self.PCT2))
        ws.write_string(self._tg_row, 2, tg_note, self.F(font_color="#6B7280"))
        self.name("GrowthTerminal", "Inputs", self._tg_row, 1)
        ws.write(self._roic_row, 0, "Return on capital in stable growth", self.lab(indent=1))
        roc = self.D("roc")
        roic_f = {"industry": f"=MAX({roc},WACCStable)" if roc else None, "wacc": "=WACCStable"}.get(rm)
        if roic_f:
            ws.write_formula(self._roic_row, 1, roic_f, self.calc(self.PCT2), _f(A.get("roicStable")))
        else:
            ws.write(self._roic_row, 1, _f(A.get("roicStable")), self.inp(self.PCT2))
        ws.write_string(self._roic_row, 2, {"industry": "Damodaran industry ROC (at least the stable WACC)", "wacc": "equal to the stable cost of capital (no excess returns)"}.get(rm, "company / manual"), self.F(font_color="#6B7280"))
        self.name("ROICStable", "Inputs", self._roic_row, 1)

    # ------------------------------------------------------------------ Cost of capital
    def sheet_coc(self):
        ws, c = self.ws["Cost of capital"], self.p.get("coc") or {}
        ws.write(0, 0, "Cost of capital — Damodaran bottom-up build", self.title())
        ws.write(1, 0, "Beta: industry unlevered beta (corrected for cash) relevered at the company's market D/E: βL = βU × (1 + (1 − t) × D/E). Cost of debt: risk-free + default spread from the synthetic rating + country spread.", self.sub())
        ws.write_row(3, 0, ["Item", "Value", "Formula"], self.head())
        rows = [
            ("Levered beta, bottom-up", "BetaBottomUp", "=BetaUnlevered*(1+(1-TaxMarginal)*DERatio)", c.get("betaL"), self.NUM2, "βU × (1 + (1 − t) × D/E)"),
            ("Beta used", "BetaUsed", "=CHOOSE(BetaMethod,BetaBottomUp,BetaRegression,BetaIndustry,BetaManual)", c.get("beta"), self.NUM2, "per Beta method on Inputs"),
            ("Total equity risk premium", "ERPTotal", "=ERPImplied+CountryRisk", c.get("erpT"), self.PCT2, "implied ERP + country risk"),
            ("Cost of equity", "CostEquity", "=RiskFree+BetaUsed*ERPTotal", c.get("ke"), self.PCT2, "risk-free + β × ERP"),
            ("Pre-tax cost of debt", "KdPre", "=CHOOSE(KdMethod,RiskFree+SpreadCompany+SpreadCountry,IF(ISNUMBER(KdActual),KdActual,RiskFree+SpreadCompany+SpreadCountry),KdManual)", c.get("kdPre"), self.PCT2, "risk-free + spreads"),
            ("After-tax cost of debt", "KdAfter", "=KdPre*(1-TaxMarginal)", c.get("kdAfter"), self.PCT2, "× (1 − marginal tax)"),
            ("Debt / capital", "WeightDebt", "=DERatio/(1+DERatio)", c.get("wd"), self.PCT2, "D/E ÷ (1 + D/E)"),
            ("Equity / capital", "WeightEquity", "=1-WeightDebt", c.get("we"), self.PCT2, ""),
            ("WACC, build-up", "WACCBuild", "=WeightEquity*CostEquity+WeightDebt*KdAfter", c.get("wacc"), self.PCT2, "E/V × ke + D/V × kd(1 − t)"),
            ("WACC, high-growth years", "WACCHigh", "=IF(ISNUMBER(WACCOverride),WACCOverride,WACCBuild)+WACCShift", c.get("W0"), self.PCT2, "override if given"),
            ("Stable cost of equity", "CostEquityStable", "=RiskFree+BetaStable*ERPTotal", c.get("keS"), self.PCT2, "stable beta"),
            ("Stable debt / capital", "WeightDebtStable", "=MAX(0,MIN(0.9,DebtRatioStable))", c.get("wdS"), self.PCT2, ""),
            ("Stable WACC, build-up", "WACCStableBuild", "=(1-WeightDebtStable)*CostEquityStable+WeightDebtStable*KdAfter", c.get("waccStable"), self.PCT2, ""),
            ("WACC, stable growth", "WACCStable", "=IF(ISNUMBER(WACCStableOverride),WACCStableOverride,WACCStableBuild)+WACCShift", c.get("WS"), self.PCT2, "override if given"),
        ]
        for i, (lab, nm, fx, v, nf, note) in enumerate(rows):
            r = 4 + i
            bold = nm in ("CostEquity", "WACCHigh", "WACCStable")
            ws.write(r, 0, lab, self.lab(bold))
            ws.write_formula(r, 1, fx, self.key(nf) if bold else self.calc(nf), _f(v))
            ws.write_string(r, 2, note, self.F(font_color="#6B7280"))
            self.name(nm, "Cost of capital", r, 1)
        r = 4 + len(rows) + 1
        d = (self.p.get("damodaran") or {})
        if d.get("industry"):
            ws.write(r, 0, "For comparison (Damodaran)", self.sect())
            ws.write(r + 1, 0, f"{d.get('industryName')} cost of capital", self.lab())
            ws.write_formula(r + 1, 1, f"={self.D('wacc')}" if self.D("wacc") else "=0", self.link(self.PCT2), _f(d["industry"].get("wacc")))
            ws.write(r + 2, 0, "US market cost of capital", self.lab())
            ws.write(r + 2, 1, _f((d.get("market") or {}).get("wacc")), self.F(num_format=self.PCT2))
        self.coc_chart_rows = (4, 4 + len(rows) - 1)
        ws.set_column(0, 0, 34)
        ws.set_column(1, 1, 14)
        ws.set_column(2, 2, 40)
        self.finish_inputs()

    # ------------------------------------------------------------------ DCF (formula-driven)
    def sheet_dcf(self):
        ws, A, p, M, N = self.ws["DCF"], self.A, self.p, 1e6, self.N
        t = p.get("terminal") or {}
        meta = p["meta"]
        ws.write(0, 0, f"{meta.get('name')} ({meta.get('sym')}) — free cash flow to the firm, $ millions", self.title())
        ws.write(1, 0, "Growth and margin rows follow the Inputs (fade rules) unless edited year by year in Agula, in which case they are blue inputs here. Last column = first stable-growth year.", self.sub())
        labels = ["Fiscal year", "Year", "Revenue growth", "Revenue", "EBIT margin", "EBIT", "Tax rate", "Taxes on EBIT", "NOPAT", "D&A", "Capex", "Increase in working capital",
                  "Reinvestment", "Free cash flow to the firm", "EBITDA", "Cost of capital", "Cumulative discount factor", "Discount factor used", "Present value of FCFF",
                  "Invested capital (start of year)", "Return on invested capital"]
        R = {k: 3 + i for i, k in enumerate(["fy", "t", "g", "rev", "m", "ebit", "tax", "taxes", "nopat", "da", "capex", "dnwc", "reinv", "fcff", "ebitda", "wacc", "cum", "df", "pv", "ic", "roic"])}
        self.R = R
        hdr = ["$ millions", f"FY{A.get('baseYear')}A"] + [f"FY{x['year']}E" for x in self.rows] + ["Stable"]
        ws.write_row(2, 0, hdr, self.head())
        for k, r in R.items():
            ws.write(r, 0, labels[r - 3], self.lab(k in ("rev", "fcff", "pv")))
        B, last, S = 1, 1 + N, 2 + N
        self.dcol = (2, last, S)
        col = lambda c: _cell(0, c).rstrip("0123456789")
        # base column
        ws.write_formula(R["fy"], B, "=BaseYear", self.calc("0"), A.get("baseYear"))
        ws.write(R["t"], B, 0, self.calc("0"))
        ws.write_formula(R["rev"], B, "=Revenue0", self.link(self.MONEY), _f(A.get("revenue0"), 0) / M)
        ws.write_formula(R["m"], B, "=Margin0", self.link(self.PCT), _f(A.get("margin0")))
        ws.write_formula(R["ebit"], B, f"={col(B)}{R['rev'] + 1}*{col(B)}{R['m'] + 1}", self.calc(self.MONEY), _f(A.get("revenue0"), 0) * _f(A.get("margin0"), 0) / M)
        ws.write(R["cum"], B, 1, self.calc("0.0000"))
        gp, mp = A.get("growthPath"), A.get("marginPath")
        for i, x in enumerate(self.rows):
            c, pc = 2 + i, 1 + i
            C, P = col(c), col(pc)
            a = lambda k: f"{C}{R[k] + 1}"
            pr = lambda k: f"{P}{R[k] + 1}"
            ws.write_formula(R["fy"], c, f"={pr('fy')}+1", self.calc("0"), x["year"])
            ws.write_formula(R["t"], c, f"={a('fy')}-$B${R['fy'] + 1}", self.calc("0"), i + 1)
            if gp:
                ws.write(R["g"], c, _f(x.get("growth")), self.inp(self.PCT))
            else:
                ws.write_formula(R["g"], c, f"=IF({a('t')}<=YearsHigh,GrowthHigh,GrowthHigh+(GrowthTerminal-GrowthHigh)*({a('t')}-YearsHigh)/(YearsN-YearsHigh))", self.calc(self.PCT), _f(x.get("growth")))
            ws.write_formula(R["rev"], c, f"={pr('rev')}*(1+{a('g')})", self.calc(self.MONEY, bold=True), _f(x["rev"], 0) / M)
            if mp:
                ws.write(R["m"], c, _f(x.get("margin")), self.inp(self.PCT))
            else:
                ws.write_formula(R["m"], c, f"=IF({a('t')}>=MarginYear,MarginTarget,Margin0+(MarginTarget-Margin0)*{a('t')}/MarginYear)", self.calc(self.PCT), _f(x.get("margin")))
            ws.write_formula(R["ebit"], c, f"={a('rev')}*{a('m')}", self.calc(self.MONEY), _f(x["ebit"], 0) / M)
            ws.write_formula(R["tax"], c, f"=IF(OR({a('t')}<=YearsHigh,YearsN=YearsHigh),TaxEffective,TaxEffective+(TaxMarginal-TaxEffective)*({a('t')}-YearsHigh)/(YearsN-YearsHigh))", self.calc(self.PCT), _f(x["taxRate"]))
            ws.write_formula(R["taxes"], c, f"=MAX({a('ebit')},0)*{a('tax')}", self.calc(self.MONEY), _f(x["tax"], 0) / M)
            ws.write_formula(R["nopat"], c, f"={a('ebit')}-{a('taxes')}", self.calc(self.MONEY), _f(x["nopat"], 0) / M)
            ws.write_formula(R["da"], c, f"={a('rev')}*DAPct", self.calc(self.MONEY), _f(x["da"], 0) / M)
            ws.write_formula(R["capex"], c, f"={a('rev')}*CapexPct", self.calc(self.MONEY), _f(x["capex"], 0) / M)
            ws.write_formula(R["dnwc"], c, f"=({a('rev')}-{pr('rev')})*NWCPct", self.calc(self.MONEY), _f(x["dnwc"], 0) / M)
            ws.write_formula(R["reinv"], c, f"=IF(ReinvMethod=2,{a('capex')}-{a('da')}+{a('dnwc')},({a('rev')}-{pr('rev')})/SalesToCapital)", self.calc(self.MONEY), _f(x["reinvest"], 0) / M)
            ws.write_formula(R["fcff"], c, f"={a('nopat')}-{a('reinv')}", self.calc(self.MONEY, bold=True, top=True), _f(x["fcff"], 0) / M)
            ws.write_formula(R["ebitda"], c, f"={a('ebit')}+{a('da')}", self.calc(self.MONEY), _f(x["ebitda"], 0) / M)
            ws.write_formula(R["wacc"], c, f"=IF({a('t')}<=YearsHigh,WACCHigh,WACCHigh+(WACCStable-WACCHigh)*({a('t')}-YearsHigh)/(YearsN-YearsHigh))", self.calc(self.PCT2), _f(x["wacc"]))
            ws.write_formula(R["cum"], c, f"={pr('cum')}/(1+{a('wacc')})", self.calc("0.0000"), _f(x["cum"]))
            ws.write_formula(R["df"], c, f"=IF(MidYear=1,{pr('cum')}/SQRT(1+{a('wacc')}),{a('cum')})", self.calc("0.0000"), _f(x["df"]))
            ws.write_formula(R["pv"], c, f"={a('fcff')}*{a('df')}", self.F(num_format=self.MONEY, bold=True, bg_color="#E8F0FB"), _f(x["pv"], 0) / M)
            ws.write_formula(R["ic"], c, "=InvestedCapital0" if i == 0 else f"={pr('ic')}+{pr('reinv')}", self.calc(self.MONEY), _f(x["ic0"], 0) / M)
            ws.write_formula(R["roic"], c, f"=IF({a('ic')}>0,{a('nopat')}/{a('ic')},\"\")", self.calc(self.PCT), _f(x.get("roic")) if _f(x.get("roic")) is not None else "")
        # stable-growth column
        Lc, Sc = col(last), col(S)
        s = lambda k: f"{Sc}{R[k] + 1}"
        l = lambda k: f"{Lc}{R[k] + 1}"
        tm = self.F(num_format=self.MONEY, bg_color="#FFF4E0")
        tp = self.F(num_format=self.PCT2, bg_color="#FFF4E0")
        ws.write_formula(R["g"], S, "=GrowthTerminal", tp, _f(A.get("termGrowth")))
        ws.write_formula(R["rev"], S, f"={l('rev')}*(1+{s('g')})", tm, _f(t.get("revN1"), 0) / M)
        ws.write_formula(R["m"], S, f"={l('m')}", tp, _f(t.get("ebitN1"), 0) / (_f(t.get("revN1"), 1) or 1))
        ws.write_formula(R["ebit"], S, f"={s('rev')}*{s('m')}", tm, _f(t.get("ebitN1"), 0) / M)
        ws.write_formula(R["tax"], S, "=TaxMarginal", tp, _f(A.get("taxMarg")))
        ws.write_formula(R["taxes"], S, f"=MAX({s('ebit')},0)*{s('tax')}", tm, (_f(t.get("ebitN1"), 0) - _f(t.get("nopatN1"), 0)) / M)
        ws.write_formula(R["nopat"], S, f"={s('ebit')}-{s('taxes')}", tm, _f(t.get("nopatN1"), 0) / M)
        ws.write_formula(R["reinv"], S, f"={s('nopat')}*{s('g')}/ROICStable", tm, _f(t.get("nopatN1"), 0) * _f(t.get("reinvRateN1"), 0) / M)
        ws.write_formula(R["fcff"], S, f"={s('nopat')}-{s('reinv')}", self.F(num_format=self.MONEY, bg_color="#FFF4E0", bold=True, top=1), _f(t.get("fcffN1"), 0) / M)
        ws.write_formula(R["wacc"], S, "=WACCStable", tp, _f(p["coc"].get("WS")))
        ws.write_formula(R["roic"], S, "=ROICStable", tp, _f(A.get("roicStable")))
        # valuation
        v0 = R["roic"] + 3
        ws.write(v0 - 1, 0, "Valuation", self.sect())
        first = col(2)
        V = [
            ("Sum of PV of FCFF", "SumPV", f"=SUM({first}{R['pv'] + 1}:{Lc}{R['pv'] + 1})", t.get("sumPV"), self.MONEY, 1e6),
            ("Terminal value — stable growth: FCFF(N+1) ÷ (WACC − g)", "TVGordon", f"=IF({s('wacc')}>{s('g')},{s('fcff')}/({s('wacc')}-{s('g')}),NA())", t.get("tvG"), self.MONEY, 1e6),
            ("Terminal value — exit multiple × EBITDA(N)", "TVExit", f"={l('ebitda')}*ExitMultiple", t.get("tvX"), self.MONEY, 1e6),
            ("PV of terminal value — stable growth", "PVTVGordon", f"=TVGordon*{l('cum')}*IF(MidYear=1,SQRT(1+{s('wacc')}),1)", t.get("pvG"), self.MONEY, 1e6),
            ("PV of terminal value — exit multiple", "PVTVExit", f"=TVExit*{l('cum')}", t.get("pvX"), self.MONEY, 1e6),
            ("PV of terminal value (selected method)", "PVTV", "=CHOOSE(TVMethod,PVTVGordon,PVTVExit,(PVTVGordon+PVTVExit)/2)", t.get("pvTV"), self.MONEY, 1e6),
            ("Enterprise value", "EnterpriseValue", "=SumPV+PVTV", t.get("ev"), self.MONEY, 1e6),
            ("Less: net debt", None, "=-NetDebt", -_f(A.get("netDebt"), 0), self.MONEY, 1e6),
            ("Less: minority interest", None, "=-Minority", -_f(A.get("minority"), 0), self.MONEY, 1e6),
            ("Plus: non-operating assets", None, "=NonOperating", _f(A.get("investments"), 0), self.MONEY, 1e6),
            ("Equity value", "EquityValue", "=EnterpriseValue-NetDebt-Minority+NonOperating", t.get("equity"), self.MONEY, 1e6),
            ("Diluted shares (m)", None, "=Shares", _f(A.get("shares"), 0), "#,##0.0", 1e6),
            ("Value per share", "ValuePerShare", "=EquityValue/Shares", t.get("perShare"), self.PRICE, 1),
            ("Current share price", None, "=SharePrice", A.get("price"), self.PRICE, 1),
            ("Upside / (downside)", "Upside", "=ValuePerShare/SharePrice-1", t.get("upside"), self.PCT, 1),
            ("Terminal value as % of EV", "TVShare", "=PVTV/EnterpriseValue", t.get("tvShare"), self.PCT, 1),
            ("Implied exit EV/EBITDA of the stable-growth value", "ImpliedExit", f"=TVGordon/{l('ebitda')}", t.get("impliedExit"), self.MULT, 1),
            ("EV / next-year EBITDA", "EVtoEBITDA", f"=EnterpriseValue/{col(2)}{R['ebitda'] + 1}", (_f(t.get("ev"), 0) / (_f(self.rows[0]["ebitda"], 1) or 1)) if self.rows else None, self.MULT, 1),
        ]
        for i, (lab, nm, fx, v, nf, sc) in enumerate(V):
            r = v0 + i
            key = nm in ("EnterpriseValue", "EquityValue", "ValuePerShare", "Upside")
            ws.write(r, 0, lab, self.lab(key))
            vv = _f(v)
            ws.write_formula(r, 1, fx, self.key(nf) if key else self.calc(nf), vv / sc if vv is not None and sc != 1 else vv)
            if nm:
                self.name(nm, "DCF", r, 1)
        ws.write(v0 + len(V) + 1, 0, f"Growth implied by the exit multiple: {(_f(t.get('impliedG')) or 0) * 100:.2f}% (computed in Agula).", self.note())
        ws.set_column(0, 0, 48)
        ws.set_column(1, S, 11.5)
        ws.freeze_panes(3, 1)
        self.val_rows = v0

    # ------------------------------------------------------------------ Sensitivity
    def sheet_sensitivity(self):
        ws, p = self.ws["Sensitivity"], self.p
        price = _f(p["meta"].get("price"), 0)
        ws.write(0, 0, "Sensitivity of value per share", self.title())
        ws.write(1, 0, "Values from Agula's model. Colour: red below the current price, green above (centre = price).", self.sub())
        titles = {"wg": "WACC × terminal growth", "wx": "WACC × exit multiple (exit-multiple terminal value)", "gm": "High growth × target EBIT margin", "rg": "Stable ROIC × terminal growth"}
        r = 3
        for s in p.get("sens") or []:
            ws.write(r, 0, titles.get(s["key"], s["key"]), self.sect())
            ws.write(r + 1, 0, f"{s['rl']} ↓  {s['cl']} →", self.head())
            ws.write_row(r + 1, 1, s["cols"], self.head())
            for i, (lab, row) in enumerate(zip(s["rows"], s["grid"])):
                ws.write(r + 2 + i, 0, lab, self.F(bold=True, align="right", bg_color="#F3F4F6"))
                for j, v in enumerate(row):
                    fmt = self.F(num_format=self.PRICE, border=1, border_color="#D1D5DB", bold=(i == 3 and j == 3))
                    ws.write(r + 2 + i, 1 + j, _f(v, ""), fmt)
            n = len(s["rows"])
            ws.conditional_format(r + 2, 1, r + 1 + n, len(s["cols"]), {"type": "3_color_scale", "min_color": "#F8696B", "mid_type": "num", "mid_value": price, "mid_color": "#FFFFFF", "max_color": "#63BE7B"})
            r += n + 4
        ws.set_column(0, 0, 30)
        ws.set_column(1, 8, 12)

    # ------------------------------------------------------------------ Scenarios & Monte Carlo
    def sheet_scenarios(self):
        ws, p = self.ws["Scenarios"], self.p
        sc, mc = p.get("scen") or {}, p.get("mc") or {}
        ws.write(0, 0, "Scenarios, Monte Carlo and reverse DCF", self.title())
        ws.write_row(2, 0, ["Scenario", "High growth", "Target EBIT margin", "WACC (high growth)", "Terminal growth", "Value per share", "Probability", "Weighted"], self.head())
        for i, row in enumerate(sc.get("rows") or []):
            r = 3 + i
            ws.write(r, 0, row["k"].capitalize(), self.lab(True))
            for j, (k, nf) in enumerate((("g1", self.PCT), ("margin", self.PCT), ("wacc", self.PCT2), ("tg", self.PCT2), ("value", self.PRICE))):
                ws.write(r, 1 + j, _f(row.get(k)), self.F(num_format=nf))
            ws.write(r, 6, _f(row.get("prob")), self.inp(self.PCT))
            ws.write_formula(r, 7, f"=F{r + 1}*G{r + 1}", self.calc(self.PRICE), (_f(row.get("value"), 0) * _f(row.get("prob"), 0)))
        ws.write(6, 0, "Probability-weighted value", self.lab(True))
        ws.write_formula(6, 5, "=SUMPRODUCT(F4:F6,G4:G6)/SUM(G4:G6)", self.key(self.PRICE), _f(sc.get("pw")))
        self.name("ScenarioValue", "Scenarios", 6, 5)
        ws.write(8, 0, "Monte Carlo (4,000 runs)", self.sect())
        for i, (lab, k, nf) in enumerate((("10th percentile", "p10", self.PRICE), ("Median", "p50", self.PRICE), ("90th percentile", "p90", self.PRICE), ("Probability value exceeds price", "prob", self.PCT))):
            ws.write(9 + i, 0, lab, self.lab())
            ws.write(9 + i, 1, _f(mc.get(k)), self.F(num_format=nf))
        self.name("MCMedian", "Scenarios", 10, 1)
        ws.write(14, 0, "Reverse DCF: high growth implied by the share price", self.lab(True))
        ws.write(14, 1, _f(p.get("reverse"), "n/a"), self.F(num_format=self.PCT2))
        bins = mc.get("bins") or []
        ws.write(16, 0, "Distribution of value per share", self.sect())
        ws.write_row(17, 0, ["From", "To", "Runs", "Label"], self.head())
        for i, b in enumerate(bins):
            ws.write(18 + i, 0, _f(b["x0"]), self.F(num_format=self.PRICE))
            ws.write(18 + i, 1, _f(b["x1"]), self.F(num_format=self.PRICE))
            ws.write(18 + i, 2, int(b["n"]))
            ws.write(18 + i, 3, f"{_f(b['x0'], 0):,.0f}–{_f(b['x1'], 0):,.0f}")
        self.mc_rows = (18, 17 + len(bins))
        foot = p.get("foot") or []
        r = 20 + len(bins)
        ws.write(r, 0, "Valuation range (football field)", self.sect())
        ws.write_row(r + 1, 0, ["Method", "Low", "High", "Range"], self.head())
        for i, fr in enumerate(foot):
            ws.write(r + 2 + i, 0, fr.get("label") or "", self.lab())
            ws.write(r + 2 + i, 1, _f(fr.get("lo")), self.F(num_format=self.PRICE))
            ws.write(r + 2 + i, 2, _f(fr.get("hi")), self.F(num_format=self.PRICE))
            ws.write_formula(r + 2 + i, 3, f"=C{r + 3 + i}-B{r + 3 + i}", self.calc(self.PRICE), (_f(fr.get("hi"), 0) - _f(fr.get("lo"), 0)))
        self.foot_rows = (r + 2, r + 1 + len(foot))
        ws.set_column(0, 0, 44)
        ws.set_column(1, 7, 15)

    # ------------------------------------------------------------------ Peers & industry
    def sheet_peers(self):
        ws, p = self.ws["Peers & industry"], self.p
        ws.write(0, 0, "Comparable companies and Damodaran benchmarks", self.title())
        bench = p.get("bench") or []
        ws.write(2, 0, "Company vs industry vs US market", self.sect())
        nfu = {"%": self.PCT, "x": self.MULT, "n": self.NUM2}
        if bench:
            ws.add_table(3, 0, 3 + len(bench), 3, {"name": "Benchmarks", "style": "Table Style Medium 9", "autofilter": False,
                                                    "columns": [{"header": "Measure"}, {"header": p["meta"].get("sym") or "Company"}, {"header": (p.get("damodaran") or {}).get("industryName") or "Industry"}, {"header": "US market"}],
                                                    "data": [[b.get("label"), _f(b.get("company")), _f(b.get("industry")), _f(b.get("market"))] for b in bench]})
            for i, b in enumerate(bench):
                for j in (1, 2, 3):
                    v = _f(b.get(["company", "industry", "market"][j - 1]))
                    ws.write(4 + i, j, v if v is not None else "n/a", self.F(num_format=nfu.get(b.get("unit"), self.NUM2)))
        self.bench_rows = (4, 3 + len(bench))
        peers = p.get("peers") or []
        r = 6 + len(bench)
        ws.write(r, 0, "Comparable companies (US large caps, same sector first)", self.sect())
        if peers:
            ws.add_table(r + 1, 0, r + 1 + len(peers), 8, {"name": "Peers", "style": "Table Style Medium 2", "autofilter": True,
                                                            "columns": [{"header": "Ticker"}, {"header": "Company"}, {"header": "Market cap ($bn)", "format": self.F(num_format="#,##0")},
                                                                        {"header": "EV/EBITDA", "format": self.F(num_format=self.MULT)}, {"header": "P/E", "format": self.F(num_format=self.MULT)},
                                                                        {"header": "EV/Sales", "format": self.F(num_format=self.MULT)}, {"header": "Revenue growth", "format": self.F(num_format=self.PCT)},
                                                                        {"header": "Operating margin", "format": self.F(num_format=self.PCT)}, {"header": "FCF yield", "format": self.F(num_format=self.PCT)}],
                                                            "data": [[x.get("sym"), x.get("name"), (_f(x.get("cap"), 0) or 0) / 1e9, _f(x.get("evEbitda")), _f(x.get("pe")), _f(x.get("evSales")), _f(x.get("growth")), _f(x.get("margin")), _f(x.get("fcfy"))] for x in peers]})
            ws.write(r + 2 + len(peers), 0, "Median (excluding the company)", self.lab(True))
            for j in range(3, 9):
                vals = [v for v in [_f([None, None, None, x.get("evEbitda"), x.get("pe"), x.get("evSales"), x.get("growth"), x.get("margin"), x.get("fcfy")][j]) for x in peers if not x.get("self")] if v is not None]
                ws.write(r + 2 + len(peers), j, float(np.median(vals)) if vals else "", self.F(bold=True, num_format=self.MULT if j < 6 else self.PCT))
        ws.set_column(0, 0, 44)
        ws.set_column(1, 1, 30)
        ws.set_column(2, 8, 14)

    # ------------------------------------------------------------------ Chart data (live links)
    def sheet_chartdata(self):
        ws, M = self.ws["Chart data"], 1e6
        ws.write(0, 0, "Series behind the charts on the Summary sheet (formulas linking to the model)", self.title())
        ws.write_row(2, 0, ["Year", "Revenue, actual", "Revenue, forecast", "Free cash flow", "Growth, actual", "Growth, forecast", "EBIT margin", "ROIC", "Cost of capital", "Cumulative PV of FCFF", "Enterprise value"], self.head())
        R, (c0, last, S) = self.R, self.dcol
        col = lambda c: _cell(0, c).rstrip("0123456789")
        r = 3
        for i, y in enumerate(self.hist):
            yr = y["year"]
            ws.write_formula(r, 0, f"={self.H(yr, 'year')}", self.calc("0"), yr)
            ws.write_formula(r, 1, f"={self.H(yr, 'revenue')}", self.calc(self.MONEY), _f(y["revenue"], 0) / M)
            fcf = _f(y.get("fcf"))
            if fcf is not None:
                ws.write_formula(r, 3, f"={self.H(yr, 'fcf')}", self.calc(self.MONEY), fcf / M)
            if i:
                ws.write_formula(r, 4, f"={self.H(yr, 'growth')}", self.calc(self.PCT), _f(y["revenue"]) / _f(self.hist[i - 1]["revenue"]) - 1)
            if _f(y.get("ebit")) is not None:
                ws.write_formula(r, 6, f"={self.H(yr, 'margin')}", self.calc(self.PCT), _f(y["ebit"]) / _f(y["revenue"]))
            r += 1
        self.cd_hist = (3, r - 1)
        cum = 0.0
        for i, x in enumerate(self.rows):
            c = col(2 + i)
            g = lambda k: f"=DCF!{c}{R[k] + 1}"
            ws.write_formula(r, 0, g("fy"), self.calc("0"), x["year"])
            ws.write_formula(r, 2, g("rev"), self.calc(self.MONEY), _f(x["rev"], 0) / M)
            ws.write_formula(r, 3, g("fcff"), self.calc(self.MONEY), _f(x["fcff"], 0) / M)
            ws.write_formula(r, 5, g("g"), self.calc(self.PCT), _f(x.get("growth")))
            ws.write_formula(r, 6, g("m"), self.calc(self.PCT), _f(x.get("margin")))
            if _f(x.get("roic")) is not None:
                ws.write_formula(r, 7, g("roic"), self.calc(self.PCT), _f(x["roic"]))
            ws.write_formula(r, 8, g("wacc"), self.calc(self.PCT2), _f(x["wacc"]))
            cum += _f(x["pv"], 0) / M
            ws.write_formula(r, 9, f"=SUM(DCF!{col(2)}{R['pv'] + 1}:{c}{R['pv'] + 1})", self.calc(self.MONEY), cum)
            ws.write_formula(r, 10, "=EnterpriseValue", self.calc(self.MONEY), _f((self.p.get("terminal") or {}).get("ev"), 0) / M)
            r += 1
        self.cd_fc = (self.cd_hist[1] + 1, r - 1)
        self.cd_all = (3, r - 1)
        # bridge (waterfall as a stacked column with an invisible base)
        t, A = self.p.get("terminal") or {}, self.A
        r += 1
        ws.write_row(r, 0, ["Bridge step", "Base (hidden)", "Up", "Down", "Total"], self.head())
        steps = [("PV of FCFF", "=SumPV", "total"), ("PV of terminal value", "=PVTV", "up"), ("Enterprise value", "=EnterpriseValue", "total"), ("Net debt", "=-NetDebt", "move"),
                 ("Minority interest", "=-Minority", "move"), ("Non-operating assets", "=NonOperating", "move"), ("Equity value", "=EquityValue", "total")]
        vals = {"=SumPV": _f(t.get("sumPV"), 0) / M, "=PVTV": _f(t.get("pvTV"), 0) / M, "=EnterpriseValue": _f(t.get("ev"), 0) / M, "=-NetDebt": -_f(A.get("netDebt"), 0) / M,
                "=-Minority": -_f(A.get("minority"), 0) / M, "=NonOperating": _f(A.get("investments"), 0) / M, "=EquityValue": _f(t.get("equity"), 0) / M}
        run = 0.0
        b0 = r + 1
        for i, (lab, fx, kind) in enumerate(steps):
            rr = b0 + i
            v = vals[fx]
            ws.write(rr, 0, lab)
            ws.write_formula(rr, 5, fx, self.calc(self.MONEY), v)              # step value (column F)
            F = f"F{rr + 1}"
            if kind == "total":
                ws.write(rr, 1, 0, self.calc(self.MONEY))
                ws.write(rr, 2, 0, self.calc(self.MONEY))
                ws.write(rr, 3, 0, self.calc(self.MONEY))
                ws.write_formula(rr, 4, f"={F}", self.calc(self.MONEY), v)
                run = v
            else:
                prev_run = f"G{rr}"
                ws.write_formula(rr, 1, f"=IF({F}>=0,{prev_run},{prev_run}+{F})", self.calc(self.MONEY), run if v >= 0 else run + v)
                ws.write_formula(rr, 2, f"=MAX({F},0)", self.calc(self.MONEY), max(v, 0))
                ws.write_formula(rr, 3, f"=MAX(-{F},0)", self.calc(self.MONEY), max(-v, 0))
                ws.write(rr, 4, 0, self.calc(self.MONEY))
                run += v
            ws.write_formula(rr, 6, f"={F}" if kind == "total" else f"=G{rr}+{F}", self.calc(self.MONEY), run)   # running total (column G)
        ws.write(b0 - 1, 5, "Step", self.head())
        ws.write(b0 - 1, 6, "Running total", self.head())
        self.cd_bridge = (b0, b0 + len(steps) - 1)
        # cost of capital build-up (percent series only)
        c = self.p.get("coc") or {}
        r = b0 + len(steps) + 1
        ws.write_row(r, 0, ["Cost of capital item", "Rate"], self.head())
        items = [("Risk-free rate", "=RiskFree", A.get("rf")), ("Beta × ERP", "=BetaUsed*ERPImplied", (_f(c.get("beta"), 0) * _f(A.get("erp"), 0))),
                 ("Beta × country risk", "=BetaUsed*CountryRisk", (_f(c.get("beta"), 0) * _f(A.get("crp"), 0))), ("Cost of equity", "=CostEquity", c.get("ke")),
                 ("Pre-tax cost of debt", "=KdPre", c.get("kdPre")), ("After-tax cost of debt", "=KdAfter", c.get("kdAfter")),
                 ("WACC, high growth", "=WACCHigh", c.get("W0")), ("WACC, stable", "=WACCStable", c.get("WS"))]
        dw = _f(((self.p.get("damodaran") or {}).get("industry") or {}).get("wacc"))
        if dw is not None and self.D("wacc"):
            items.append(("Industry WACC (Damodaran)", f"={self.D('wacc')}", dw))
        for i, (lab, fx, v) in enumerate(items):
            ws.write(r + 1 + i, 0, lab)
            ws.write_formula(r + 1 + i, 1, fx, self.calc(self.PCT2), _f(v))
        self.cd_coc = (r + 1, r + len(items))
        # company vs industry (percentage measures only, linked to the Peers & industry sheet)
        bench = self.p.get("bench") or []
        pct_rows = [(i, b) for i, b in enumerate(bench) if b.get("unit") == "%"]
        r = r + len(items) + 2
        ws.write_row(r, 0, ["Measure (%)", self.p["meta"].get("sym") or "Company", "Industry", "US market"], self.head())
        for k, (i, b) in enumerate(pct_rows):
            ws.write(r + 1 + k, 0, b.get("label"))
            for j, key in enumerate(("company", "industry", "market")):
                v = _f(b.get(key))
                if v is not None:
                    ws.write_formula(r + 1 + k, 1 + j, f"={_q('Peers & industry')}!{_cell(4 + i, 1 + j)}", self.calc(self.PCT), v)
        self.cd_bench = (r + 1, r + len(pct_rows))
        ws.set_column(0, 0, 22)
        ws.set_column(1, 10, 15)

    # ------------------------------------------------------------------ Summary with charts
    def chart(self, kind, **k):
        ch = self.wb.add_chart({"type": kind, **k})
        ch.set_chartarea({"border": {"none": True}})
        ch.set_plotarea({"border": {"none": True}})
        ch.set_legend({"position": "bottom", "font": {"size": 9}})
        return ch

    def sheet_summary(self):
        ws, p, A = self.ws["Summary"], self.p, self.A
        meta, t = p["meta"], p.get("terminal") or {}
        ws.set_column(0, 0, 2)
        ws.set_column(1, 1, 30)
        ws.set_column(2, 2, 16)
        ws.set_column(3, 3, 3)
        ws.set_column(4, 4, 30)
        ws.set_column(5, 5, 16)
        ws.set_column(6, 20, 9)
        ws.write(0, 1, f"{meta.get('name')} ({meta.get('sym')})", self.title())
        ws.write(1, 1, f"Discounted cash flow valuation · generated {meta.get('generated', '')[:16].replace('T', ' ')} UTC · {meta.get('source')}"
                 + (f" · cost of capital: Damodaran ({meta.get('damIndustry')}, {meta.get('damCountry')})" if meta.get("damIndustry") else ""), self.sub())
        kpis = [("Value per share", "=ValuePerShare", t.get("perShare"), self.PRICE), ("Current share price", "=SharePrice", A.get("price"), self.PRICE), ("Upside / (downside)", "=Upside", t.get("upside"), self.PCT),
                ("Enterprise value ($m)", "=EnterpriseValue", _f(t.get("ev"), 0) / 1e6, self.MONEY), ("Equity value ($m)", "=EquityValue", _f(t.get("equity"), 0) / 1e6, self.MONEY),
                ("Probability-weighted (scenarios)", "=ScenarioValue", (p.get("scen") or {}).get("pw"), self.PRICE), ("Monte Carlo median", "=MCMedian", (p.get("mc") or {}).get("p50"), self.PRICE)]
        ass = [("WACC, high-growth years", "=WACCHigh", (p.get("coc") or {}).get("W0"), self.PCT2), ("WACC, stable growth", "=WACCStable", (p.get("coc") or {}).get("WS"), self.PCT2),
               ("Cost of equity", "=CostEquity", (p.get("coc") or {}).get("ke"), self.PCT2), ("Beta used", "=BetaUsed", (p.get("coc") or {}).get("beta"), self.NUM2),
               ("Revenue growth, high-growth years", "=GrowthHigh", A.get("g1"), self.PCT), ("Target EBIT margin", "=MarginTarget", A.get("marginTarget"), self.PCT),
               ("Terminal growth", "=GrowthTerminal", A.get("termGrowth"), self.PCT2), ("Terminal value share of EV", "=TVShare", t.get("tvShare"), self.PCT)]
        ws.write(3, 1, "Valuation", self.sect())
        ws.write(3, 2, "", self.sect())
        for i, (lab, fx, v, nf) in enumerate(kpis):
            ws.write(4 + i, 1, lab, self.lab(i < 3))
            ws.write_formula(4 + i, 2, fx, self.key(nf) if i in (0, 2) else self.link(nf), _f(v))
        ws.write(3, 4, "Key assumptions", self.sect())
        ws.write(3, 5, "", self.sect())
        for i, (lab, fx, v, nf) in enumerate(ass):
            ws.write(4 + i, 4, lab, self.lab())
            ws.write_formula(4 + i, 5, fx, self.link(nf), _f(v))
        ws.conditional_format(6, 2, 6, 2, {"type": "cell", "criteria": ">=", "value": 0, "format": self.F(font_color="#047857", bold=True)})
        ws.conditional_format(6, 2, 6, 2, {"type": "cell", "criteria": "<", "value": 0, "format": self.F(font_color="#B91C1C", bold=True)})

        CD = "Chart data"
        h0, h1 = self.cd_hist
        f0, f1 = self.cd_fc
        a0, a1 = self.cd_all
        navy, sky, amber, green, grey, red = "#1F3A5F", "#3B82F6", "#F59E0B", "#10B981", "#9CA3AF", "#EF4444"
        # 1. revenue (columns) + FCFF (smooth line)
        c1 = self.chart("column")
        c1.add_series({"name": "Revenue, actual", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 1, a1, 1], "fill": {"color": grey}, "gap": 60})
        c1.add_series({"name": "Revenue, forecast", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 2, a1, 2], "fill": {"color": sky}, "overlap": 100})
        l1 = self.chart("line")
        l1.add_series({"name": "Free cash flow", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 3, a1, 3], "smooth": True, "line": {"color": amber, "width": 2.5},
                       "marker": {"type": "circle", "size": 5, "fill": {"color": amber}, "border": {"color": amber}}})
        c1.combine(l1)
        c1.set_title({"name": "Revenue and free cash flow ($m)", "name_font": {"size": 11}})
        c1.set_y_axis({"num_format": "#,##0", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
        ws.insert_chart("B14", c1, {"x_scale": 1.25, "y_scale": 1.05})
        # 2. growth path (smooth)
        c2 = self.chart("line")
        c2.add_series({"name": "Growth, actual", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 4, a1, 4], "smooth": True, "line": {"color": grey, "width": 2}, "marker": {"type": "circle", "size": 5}})
        c2.add_series({"name": "Growth, forecast", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 5, a1, 5], "smooth": True, "line": {"color": sky, "width": 2.75}, "marker": {"type": "circle", "size": 4}})
        c2.set_title({"name": "Revenue growth: history and forecast path", "name_font": {"size": 11}})
        c2.set_y_axis({"num_format": "0%", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
        ws.insert_chart("H14", c2, {"x_scale": 1.25, "y_scale": 1.05})
        # 3. margin, ROIC, WACC (smooth)
        c3 = self.chart("line")
        c3.add_series({"name": "EBIT margin", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 6, a1, 6], "smooth": True, "line": {"color": sky, "width": 2.5}})
        c3.add_series({"name": "ROIC", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 7, a1, 7], "smooth": True, "line": {"color": green, "width": 2.5}})
        c3.add_series({"name": "Cost of capital", "categories": [CD, a0, 0, a1, 0], "values": [CD, a0, 8, a1, 8], "smooth": True, "line": {"color": amber, "width": 2.25, "dash_type": "dash"}})
        c3.set_title({"name": "EBIT margin, return on capital and cost of capital", "name_font": {"size": 11}})
        c3.set_y_axis({"num_format": "0%", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
        ws.insert_chart("B31", c3, {"x_scale": 1.25, "y_scale": 1.05})
        # 4. cumulative PV (area) vs enterprise value
        c4 = self.chart("area")
        c4.add_series({"name": "Cumulative PV of FCFF", "categories": [CD, f0, 0, f1, 0], "values": [CD, f0, 9, f1, 9], "fill": {"color": sky, "transparency": 35}, "line": {"color": sky, "width": 2}})
        l4 = self.chart("line")
        l4.add_series({"name": "Enterprise value (incl. terminal value)", "categories": [CD, f0, 0, f1, 0], "values": [CD, f0, 10, f1, 10], "line": {"color": navy, "width": 2, "dash_type": "dash"}})
        c4.combine(l4)
        c4.set_title({"name": "Where the value comes from ($m)", "name_font": {"size": 11}})
        c4.set_y_axis({"num_format": "#,##0", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
        ws.insert_chart("H31", c4, {"x_scale": 1.25, "y_scale": 1.05})
        # 5. EV-to-equity waterfall
        b0, b1 = self.cd_bridge
        c5 = self.chart("column", subtype="stacked")
        c5.add_series({"name": "base", "categories": [CD, b0, 0, b1, 0], "values": [CD, b0, 1, b1, 1], "fill": {"none": True}, "border": {"none": True}})
        c5.add_series({"name": "Increase", "categories": [CD, b0, 0, b1, 0], "values": [CD, b0, 2, b1, 2], "fill": {"color": green}, "gap": 40})
        c5.add_series({"name": "Decrease", "categories": [CD, b0, 0, b1, 0], "values": [CD, b0, 3, b1, 3], "fill": {"color": red}})
        c5.add_series({"name": "Total", "categories": [CD, b0, 0, b1, 0], "values": [CD, b0, 4, b1, 4], "fill": {"color": navy}, "data_labels": {"value": True, "num_format": "#,##0;-#,##0;;", "font": {"size": 8}}})
        c5.set_title({"name": "Enterprise value to equity ($m)", "name_font": {"size": 11}})
        c5.set_legend({"none": True})
        c5.set_y_axis({"num_format": "#,##0", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
        ws.insert_chart("B48", c5, {"x_scale": 1.25, "y_scale": 1.05})
        # 6. football field (stacked bar, invisible low)
        fr0, fr1 = self.foot_rows
        if fr1 >= fr0:
            c6 = self.chart("bar", subtype="stacked")
            c6.add_series({"name": "low", "categories": ["Scenarios", fr0, 0, fr1, 0], "values": ["Scenarios", fr0, 1, fr1, 1], "fill": {"none": True}, "border": {"none": True}})
            c6.add_series({"name": "Value range", "categories": ["Scenarios", fr0, 0, fr1, 0], "values": ["Scenarios", fr0, 3, fr1, 3], "fill": {"color": sky}, "gap": 50})
            c6.set_title({"name": f"Valuation range per share (price {(_f(A.get('price'), 0)):,.2f})", "name_font": {"size": 11}})
            c6.set_legend({"none": True})
            c6.set_y_axis({"reverse": True})
            c6.set_x_axis({"num_format": "#,##0", "major_gridlines": {"visible": True, "line": {"color": "#E5E7EB"}}})
            ws.insert_chart("H48", c6, {"x_scale": 1.25, "y_scale": 1.05})
        # 7. cost of capital build-up
        r0, r1 = self.cd_coc
        c7 = self.chart("bar")
        c7.add_series({"name": "Cost of capital", "categories": [CD, r0, 0, r1, 0], "values": [CD, r0, 1, r1, 1], "fill": {"color": navy}, "gap": 40,
                       "data_labels": {"value": True, "num_format": "0.00%", "font": {"size": 8}}})
        c7.set_x_axis({"num_format": "0%"})
        c7.set_title({"name": "Cost of capital build-up", "name_font": {"size": 11}})
        c7.set_legend({"none": True})
        c7.set_y_axis({"reverse": True})
        ws.insert_chart("B65", c7, {"x_scale": 1.25, "y_scale": 1.25})
        # 8. Monte Carlo histogram
        m0, m1 = self.mc_rows
        if m1 >= m0:
            c8 = self.chart("column")
            c8.add_series({"name": "Runs", "categories": ["Scenarios", m0, 3, m1, 3], "values": ["Scenarios", m0, 2, m1, 2], "fill": {"color": sky}, "gap": 8})
            c8.set_title({"name": "Monte Carlo: value per share (4,000 runs)", "name_font": {"size": 11}})
            c8.set_legend({"none": True})
            c8.set_x_axis({"num_font": {"rotation": -45, "size": 7}})
            ws.insert_chart("H65", c8, {"x_scale": 1.25, "y_scale": 1.25})
        # 9. company vs industry
        br0, br1 = self.bench_rows
        if br1 >= br0:
            c9 = self.chart("bar")
            sheet = "Peers & industry"
            s0, s1 = self.cd_bench
            if s1 >= s0:
                for j, (nm, colr) in enumerate(((meta.get("sym") or "Company", sky), ((p.get("damodaran") or {}).get("industryName") or "Industry", amber), ("US market", grey))):
                    c9.add_series({"name": nm, "categories": [CD, s0, 0, s1, 0], "values": [CD, s0, 1 + j, s1, 1 + j], "fill": {"color": colr}, "gap": 60})
                c9.set_title({"name": "Company vs Damodaran industry and market", "name_font": {"size": 11}})
                c9.set_x_axis({"num_format": "0%"})
                c9.set_y_axis({"reverse": True})
                ws.insert_chart("B84", c9, {"x_scale": 2.45, "y_scale": 1.3})
        ws.write(102, 1, "Charts and figures update when you change the blue inputs on the Inputs, Drivers or DCF sheets (sensitivity, scenario and Monte Carlo tables are values from Agula).", self.note())

    # ------------------------------------------------------------------ Notes
    def sheet_notes(self):
        ws, p = self.ws["Notes"], self.p
        meta = p["meta"]
        lines = [
            ("Agula Terminal — DCF model", self.title()),
            (f"{meta.get('name')} ({meta.get('sym')}) · generated {meta.get('generated', '')[:16].replace('T', ' ')} UTC", self.sub()),
            ("", None),
            ("How the model works", self.sect()),
            ("Free cash flow to the firm (FCFF) = EBIT × (1 − tax rate) − reinvestment.", None),
            ("Reinvestment = increase in revenue ÷ sales-to-capital ratio (Damodaran), or capex − D&A + increase in working capital (itemised).", None),
            ("Revenue grows at the high-growth rate for the high-growth years, then fades linearly to the terminal growth rate by the last forecast year.", None),
            ("The EBIT margin moves linearly from today's margin to the target margin by the chosen year. Tax moves from the effective rate to the marginal rate after the high-growth years.", None),
            ("Cost of capital: industry unlevered beta (Damodaran, corrected for cash) relevered at the company's market debt-to-equity; cost of equity = risk-free + beta × (implied ERP + country risk).", None),
            ("Cost of debt = risk-free + default spread for the synthetic rating implied by interest coverage (Damodaran's table) + country default spread; tax-deductible at the marginal rate.", None),
            ("After the high-growth years the cost of capital fades to the stable-period WACC (stable beta, industry debt ratio). Discount factors compound year by year.", None),
            ("Terminal value = FCFF(N+1) ÷ (stable WACC − g), where FCFF(N+1) = NOPAT(N+1) × (1 − g ÷ stable ROIC): growth must be paid for with reinvestment.", None),
            ("With mid-year discounting, year-t cash flows are discounted half a year less; the stable-growth value is adjusted the same way.", None),
            ("Forecast drivers come from the company's historical ratios (average, recent-weighted, median, latest, trend, CAGR) or Damodaran industry averages; see the Drivers sheet.", None),
            ("", None),
            ("Colour code", self.sect()),
            ("Blue on yellow = input you can change · green = link to another sheet · black = formula.", None),
            ("", None),
            ("Sources", self.sect()),
            (f"Financial statements and prices: {meta.get('source')}; check important figures against the company's annual report.", None),
            ("Cost of capital and industry data: Aswath Damodaran, NYU Stern (pages.stern.nyu.edu/~adamodar), January industry tables and the monthly implied ERP.", None),
            ("Risk-free rate: 10-year US Treasury yield (US Treasury / FRED).", None),
            ("", None),
            ("For research and education. Not investment advice.", self.F(bold=True)),
        ]
        for i, (txt, fmt) in enumerate(lines):
            ws.write(i, 0, txt, fmt) if fmt else ws.write(i, 0, txt)
        ws.set_column(0, 0, 150)


def build_dcf_workbook(payload: dict) -> bytes:
    if not isinstance(payload, dict) or not payload.get("rows") or not payload.get("A") or not payload.get("meta"):
        raise HTTPException(400, "Incomplete model: open the DCF screen and export again.")
    if len(payload.get("rows") or []) > 15:
        raise HTTPException(400, "Too many forecast years.")
    return _DcfBook(payload).build()


# =============================================================================
# Trading bot: strategies, backtester, parameter sweep and a paper-trading engine
# =============================================================================
# Everything here is simulated ("paper") money on real market prices. No order ever
# leaves this server. Backtests trade at the next bar's open after a signal on a
# closed bar (no look-ahead), with commission and slippage. Paper bots run in a
# background thread on live (delayed) Yahoo quotes and are saved to disk.
BOT_DIR = Path(os.environ.get("AGULA_DATA_DIR", "").strip() or (Path(CACHE_DIR) / "data" if CACHE_DIR else HERE / "agula-data"))
BOT_FILE = BOT_DIR / "bots.json"
BOT_TOKEN = os.environ.get("AGULA_BOT_TOKEN", "").strip()
BOT_TICK = max(10, int(os.environ.get("AGULA_BOT_TICK", "30")))
BOT_MAX = int(os.environ.get("AGULA_BOT_MAX", "25"))
BOT_TFS = {"1D": "Daily bars (5 years)", "1H": "Hourly bars (6 months)", "5m": "5-minute bars (1 month)", "1W": "Weekly bars (10 years)"}

# name -> label, description, parameters {key: [default, min, max, step, label]} (choices: [default, [options], label])
STRATEGIES = {
    "SMA_CROSS": {"label": "Moving-average crossover", "params": {"fast": [20, 2, 200, 1, "Fast average (bars)"], "slow": [50, 5, 400, 1, "Slow average (bars)"], "ma": ["SMA", ["SMA", "EMA"], "Average type"]},
                  "desc": "Long while the fast average is above the slow one (short below it when shorting is on). A classic trend follower: few trades, rides long moves, gets chopped in sideways markets."},
    "MACD": {"label": "MACD signal-line cross", "params": {"fast": [12, 2, 60, 1, "Fast EMA"], "slow": [26, 5, 120, 1, "Slow EMA"], "signal": [9, 2, 40, 1, "Signal EMA"]},
             "desc": "Long while MACD (fast EMA minus slow EMA) is above its signal line. Faster than a moving-average cross; more trades and more whipsaws."},
    "RSI_REVERSION": {"label": "RSI mean reversion", "params": {"period": [14, 2, 50, 1, "RSI length"], "buy_below": [30, 5, 50, 1, "Buy when RSI below"], "sell_above": [55, 40, 95, 1, "Sell when RSI above"]},
                      "desc": "Buys oversold dips (RSI below the buy level) and sells the bounce (RSI above the sell level). Works in ranging markets; dangerous in crashes, so use a stop."},
    "BOLLINGER": {"label": "Bollinger band reversion", "params": {"period": [20, 5, 100, 1, "Band length"], "k": [2.0, 0.5, 4.0, 0.1, "Band width (std devs)"]},
                  "desc": "Buys a close below the lower band and exits at the middle band (mirror for shorts). Mean reversion around a moving average."},
    "BREAKOUT": {"label": "Donchian channel breakout", "params": {"entry": [20, 5, 200, 1, "Breakout high/low (bars)"], "exit": [10, 2, 100, 1, "Exit low/high (bars)"]},
                 "desc": "Turtle-style: buys a close above the highest high of the last N bars, exits below the lowest low of M bars. Trend following with defined exits."},
    "MOMENTUM": {"label": "Time-series momentum", "params": {"lookback": [126, 10, 400, 1, "Return lookback (bars)"], "threshold": [0.0, -0.2, 0.5, 0.01, "Min return to go long"], "trend_ma": [200, 0, 400, 1, "Also require close above MA (0 = off)"]},
                 "desc": "Long when the return over the lookback is above the threshold (and, optionally, price is above a long moving average). Simple, robust trend rule."},
    "MANUAL": {"label": "Manual (no signals)", "params": {}, "desc": "No automatic signals. Use the order ticket to trade this paper account by hand; stops, take-profit and risk limits still apply."},
}


def _strategy_params(name: str, given: dict | None) -> dict:
    spec = STRATEGIES.get(name)
    if not spec:
        raise HTTPException(400, "Unknown strategy. Choose one of: " + ", ".join(STRATEGIES))
    out = {}
    for k, d in spec["params"].items():
        v = (given or {}).get(k, d[0])
        if isinstance(d[1], list):
            out[k] = v if v in d[1] else d[0]
            continue
        try:
            v = float(v)
        except (TypeError, ValueError):
            raise HTTPException(400, f"{d[-1]} must be a number.")
        if not (d[1] <= v <= d[2]):
            raise HTTPException(400, f"{d[-1]} must be between {d[1]} and {d[2]}.")
        out[k] = int(round(v)) if float(d[3]).is_integer() and float(d[0]).is_integer() else v
    if name == "SMA_CROSS" and out["fast"] >= out["slow"]:
        raise HTTPException(400, "The fast average must be shorter than the slow average.")
    if name == "MACD" and out["fast"] >= out["slow"]:
        raise HTTPException(400, "The fast EMA must be shorter than the slow EMA.")
    if name == "RSI_REVERSION" and out["buy_below"] >= out["sell_above"]:
        raise HTTPException(400, "The RSI buy level must be below the sell level.")
    return out


def _ema(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    a = 2 / (n + 1)
    out[n - 1] = x[:n].mean()
    for i in range(n, len(x)):
        out[i] = a * x[i] + (1 - a) * out[i - 1]
    return out


def _sma(x: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if n <= 0 or len(x) < n:
        return out
    c = np.cumsum(np.insert(x, 0, 0.0))
    out[n - 1:] = (c[n:] - c[:-n]) / n
    return out


def _rsi_series(c: np.ndarray, n: int) -> np.ndarray:
    out = np.full(len(c), np.nan)
    if len(c) < n + 1:
        return out
    d = np.diff(c)
    up, dn = np.clip(d, 0, None), np.clip(-d, 0, None)
    au, ad = up[:n].mean(), dn[:n].mean()
    out[n] = 100.0 if ad == 0 else 100 - 100 / (1 + au / ad)
    for i in range(n, len(d)):
        au, ad = (au * (n - 1) + up[i]) / n, (ad * (n - 1) + dn[i]) / n
        out[i + 1] = 100.0 if ad == 0 else 100 - 100 / (1 + au / ad)
    return out


def _rolling(x: np.ndarray, n: int, fn) -> np.ndarray:
    out = np.full(len(x), np.nan)
    if len(x) < n:
        return out
    w = np.lib.stride_tricks.sliding_window_view(x, n)
    out[n - 1:] = fn(w, axis=1)
    return out


def strategy_signals(name: str, p: dict, bars: np.ndarray, allow_short: bool) -> tuple[np.ndarray, dict]:
    """Target position (-1, 0, +1) at the close of every bar, plus series to draw on the chart.

    bars: array [t, o, h, l, c, v]. The target at bar i uses data up to and including bar i only.
    """
    o, h, l, c = bars[:, 1], bars[:, 2], bars[:, 3], bars[:, 4]
    n = len(c)
    tgt = np.zeros(n)
    overlays, sub = [], None
    short = -1.0 if allow_short else 0.0
    if name == "SMA_CROSS":
        f = _ema(c, p["fast"]) if p["ma"] == "EMA" else _sma(c, p["fast"])
        s = _ema(c, p["slow"]) if p["ma"] == "EMA" else _sma(c, p["slow"])
        ok = ~np.isnan(f) & ~np.isnan(s)
        tgt[ok] = np.where(f[ok] > s[ok], 1.0, short)
        overlays = [{"label": f"{p['ma']} {p['fast']}", "data": f}, {"label": f"{p['ma']} {p['slow']}", "data": s}]
    elif name == "MACD":
        m = _ema(c, p["fast"]) - _ema(c, p["slow"])
        valid = ~np.isnan(m)
        sig = np.full(n, np.nan)
        if valid.sum() >= p["signal"]:
            first = int(np.argmax(valid))
            sig[first:] = _ema(m[first:], p["signal"])
        ok = ~np.isnan(m) & ~np.isnan(sig)
        tgt[ok] = np.where(m[ok] > sig[ok], 1.0, short)
        sub = {"title": f"MACD {p['fast']},{p['slow']},{p['signal']}", "series": [{"data": m, "key": "macd"}, {"data": sig, "key": "signal"}, {"data": m - sig, "key": "hist", "type": "hist"}]}
    elif name == "RSI_REVERSION":
        r = _rsi_series(c, p["period"])
        pos = 0.0
        for i in range(n):
            if np.isnan(r[i]):
                continue
            if pos == 0 and r[i] < p["buy_below"]:
                pos = 1.0
            elif pos == 0 and allow_short and r[i] > 100 - p["buy_below"]:
                pos = -1.0
            elif pos > 0 and r[i] > p["sell_above"]:
                pos = 0.0
            elif pos < 0 and r[i] < 100 - p["sell_above"]:
                pos = 0.0
            tgt[i] = pos
        sub = {"title": f"RSI {p['period']}", "series": [{"data": r, "key": "rsi"}], "min": 0, "max": 100, "guides": [p["buy_below"], p["sell_above"]]}
    elif name == "BOLLINGER":
        m = _sma(c, p["period"])
        sd = _rolling(c, p["period"], lambda w, axis: w.std(axis=axis, ddof=0))
        up, dn = m + p["k"] * sd, m - p["k"] * sd
        pos = 0.0
        for i in range(n):
            if np.isnan(m[i]):
                continue
            if pos == 0 and c[i] < dn[i]:
                pos = 1.0
            elif pos == 0 and allow_short and c[i] > up[i]:
                pos = -1.0
            elif pos > 0 and c[i] >= m[i]:
                pos = 0.0
            elif pos < 0 and c[i] <= m[i]:
                pos = 0.0
            tgt[i] = pos
        overlays = [{"label": f"MA {p['period']}", "data": m}, {"band": True, "up": up, "lo": dn}]
    elif name == "BREAKOUT":
        hh = np.full(n, np.nan)
        ll = np.full(n, np.nan)
        hh[1:] = _rolling(h, p["entry"], np.max)[:-1]          # channel of the *previous* N bars
        ll[1:] = _rolling(l, p["exit"], np.min)[:-1]
        sh = np.full(n, np.nan)
        lo_e = np.full(n, np.nan)
        hi_x = np.full(n, np.nan)
        lo_e[1:] = _rolling(l, p["entry"], np.min)[:-1]
        hi_x[1:] = _rolling(h, p["exit"], np.max)[:-1]
        pos = 0.0
        for i in range(n):
            if np.isnan(hh[i]) or np.isnan(ll[i]):
                continue
            if pos <= 0 and c[i] > hh[i]:
                pos = 1.0
            elif pos > 0 and c[i] < ll[i]:
                pos = 0.0
            if allow_short and not np.isnan(lo_e[i]):
                if pos >= 0 and c[i] < lo_e[i]:
                    pos = -1.0
                elif pos < 0 and c[i] > hi_x[i]:
                    pos = 0.0
            tgt[i] = pos
        del sh
        overlays = [{"label": f"High {p['entry']}", "data": hh}, {"label": f"Low {p['exit']}", "data": ll}]
    elif name == "MOMENTUM":
        lb = p["lookback"]
        ret = np.full(n, np.nan)
        if n > lb:
            ret[lb:] = c[lb:] / c[:-lb] - 1
        trend = _sma(c, p["trend_ma"]) if p["trend_ma"] else None
        for i in range(n):
            if np.isnan(ret[i]) or (trend is not None and np.isnan(trend[i])):
                continue
            up_ok = ret[i] > p["threshold"] and (trend is None or c[i] > trend[i])
            dn_ok = allow_short and ret[i] < -abs(p["threshold"]) and (trend is None or c[i] < trend[i])
            tgt[i] = 1.0 if up_ok else (-1.0 if dn_ok else 0.0)
        if trend is not None:
            overlays = [{"label": f"MA {p['trend_ma']}", "data": trend}]
        sub = {"title": f"{lb}-bar return %", "series": [{"data": ret * 100, "key": "ret", "type": "hist"}]}
    return tgt, {"overlays": overlays, "sub": sub}


def _bars_for(sym: str, tf: str) -> np.ndarray:
    if tf not in BOT_TFS:
        raise HTTPException(400, "Timeframe must be one of " + ", ".join(BOT_TFS))
    raw = get_history(sym, tf)
    if not raw or len(raw) < 30:
        raise HTTPException(404, f"Not enough price history for {sym} on {tf} bars to test a strategy.")
    arr = np.array([[b[0], b[1] if b[1] is not None else b[4], b[2] if b[2] is not None else b[4], b[3] if b[3] is not None else b[4], b[4], b[5] or 0] for b in raw], dtype=float)
    return arr[np.isfinite(arr[:, 4])]


def _risk_cfg(cfg: dict) -> dict:
    def pct(k, lo, hi, default):
        v = cfg.get(k, default)
        if v in (None, ""):
            return None if default is None else default
        try:
            v = float(v)
        except (TypeError, ValueError):
            raise HTTPException(400, f"{k} must be a number.")
        if not (lo <= v <= hi):
            raise HTTPException(400, f"{k} must be between {lo} and {hi}.")
        return v
    return {"capital": pct("capital", 100, 1e9, 100000), "size_pct": pct("size_pct", 1, 100, 100), "fee_bps": pct("fee_bps", 0, 200, 1.0),
            "slip_bps": pct("slip_bps", 0, 200, 2.0), "stop_pct": pct("stop_pct", 0.1, 90, None), "take_pct": pct("take_pct", 0.1, 500, None),
            "trail_pct": pct("trail_pct", 0.1, 90, None), "allow_short": bool(cfg.get("allow_short")),
            "daily_loss_pct": pct("daily_loss_pct", 0.1, 90, None), "max_dd_pct": pct("max_dd_pct", 0.5, 95, None)}


def run_backtest(bars: np.ndarray, strategy: str, params: dict, risk: dict, oos_pct: float = 0.0, detail: bool = True) -> dict:
    """Event-driven backtest on OHLC bars. Signals on closed bars, fills at the next open."""
    t, o, h, l, c = bars[:, 0], bars[:, 1], bars[:, 2], bars[:, 3], bars[:, 4]
    n = len(c)
    tgt, draw = strategy_signals(strategy, params, bars, risk["allow_short"])
    fee, slip = risk["fee_bps"] / 1e4, risk["slip_bps"] / 1e4
    sl, tp, tr = [(risk.get(k) or 0) / 100 for k in ("stop_pct", "take_pct", "trail_pct")]
    cash, qty, entry, entry_i, ext = risk["capital"], 0.0, 0.0, -1, 0.0   # ext: best price since entry (trailing stop)
    equity = np.zeros(n)
    trades, marks = [], []
    wait_flip = 0.0                                                        # after a stop-out, wait for the signal to change

    def close_pos(i, px, why):
        nonlocal cash, qty, entry, entry_i
        side = 1.0 if qty > 0 else -1.0
        fill = px * (1 - slip * side)
        cash += qty * fill - abs(qty) * fill * fee
        pnl = qty * (fill - entry) - abs(qty) * (fill + entry) * fee
        trades.append({"side": "LONG" if side > 0 else "SHORT", "entryT": int(t[entry_i]), "entryPx": entry, "exitT": int(t[i]), "exitPx": fill, "qty": abs(qty),
                       "pnl": pnl, "ret": side * (fill / entry - 1) - 2 * fee, "bars": i - entry_i, "why": why})
        marks.append({"i": i, "side": "S" if side > 0 else "B", "px": fill, "why": why})
        qty, entry, entry_i = 0.0, 0.0, -1

    def open_pos(i, px, direction):
        nonlocal cash, qty, entry, entry_i, ext
        eq = cash + qty * px
        fill = px * (1 + slip * direction)
        q = eq * risk["size_pct"] / 100 / (fill * (1 + fee))
        qty, entry, entry_i, ext = direction * q, fill, i, fill
        cash -= qty * fill + q * fill * fee
        marks.append({"i": i, "side": "B" if direction > 0 else "S", "px": fill, "why": "signal"})

    for i in range(n):
        if i > 0:
            want = tgt[i - 1]                         # decided at the previous close
            if wait_flip and want != wait_flip:
                wait_flip = 0.0
            if wait_flip:
                want = 0.0 if qty == 0 else np.sign(qty)
            cur = np.sign(qty)
            if want != cur:
                if qty:
                    close_pos(i, o[i], "signal")
                if want:
                    open_pos(i, o[i], want)
            # intrabar risk exits (stop first: the conservative assumption)
            if qty:
                side = np.sign(qty)
                # the trailing stop uses the best price up to the previous bar (no peeking inside this bar)
                fixed = entry * (1 - sl * side) if sl else None
                trail = ext * (1 - tr * side) if tr else None
                stop_px, why = fixed, "stop"
                if trail is not None and (stop_px is None or (side > 0 and trail > stop_px) or (side < 0 and trail < stop_px)):
                    stop_px, why = trail, "trail"
                take_px = entry * (1 + tp * side) if tp else None
                hit_stop = stop_px is not None and ((side > 0 and l[i] <= stop_px) or (side < 0 and h[i] >= stop_px))
                hit_take = take_px is not None and ((side > 0 and h[i] >= take_px) or (side < 0 and l[i] <= take_px))
                ext = max(ext, h[i]) if side > 0 else min(ext, l[i])
                if hit_stop:
                    px = min(o[i], stop_px) if side > 0 else max(o[i], stop_px)       # gaps fill at the open
                    close_pos(i, px, why)
                    wait_flip = side
                elif hit_take:
                    px = max(o[i], take_px) if side > 0 else min(o[i], take_px)
                    close_pos(i, px, "take")
                    wait_flip = side
        equity[i] = cash + qty * c[i]
    if qty:
        close_pos(n - 1, c[n - 1], "end")
        equity[-1] = cash
    span_years = max((t[-1] - t[0]) / (365.25 * 86400e3), 1e-6)
    bpy = (n - 1) / span_years if n > 1 else 252
    split = int(n * (1 - oos_pct / 100)) if oos_pct else n
    out = {"stats": _bt_stats(equity, c, trades, t, bpy, tgt), "bpy": bpy, "n": n}
    if oos_pct and 30 < split < n - 30:
        tin, tout = [x for x in trades if x["entryT"] < t[split]], [x for x in trades if x["entryT"] >= t[split]]
        out["insample"] = _bt_stats(equity[:split], c[:split], tin, t[:split], bpy, tgt[:split])
        out["outsample"] = _bt_stats(equity[split:] / equity[split] * risk["capital"], c[split:], tout, t[split:], bpy, tgt[split:])
        out["splitT"] = int(t[split])
    if not detail:
        return out
    bh = c / c[0] * risk["capital"]
    dd = equity / np.maximum.accumulate(equity) - 1
    step = max(1, n // 1500)                                   # keep the browser payload light
    idx = list(range(0, n, step)) + ([n - 1] if (n - 1) % step else [])
    clean = lambda a: [None if (x is None or not np.isfinite(x)) else round(float(x), 6) for x in a]
    out.update({
        "t": [int(x) for x in t], "equity": clean(equity), "bh": clean(bh), "dd": clean(dd), "sampled": idx if step > 1 else None,
        "target": [int(x) for x in tgt], "marks": marks[-600:], "trades": trades[-500:], "monthly": _monthly(t, equity),
        "overlays": [{"label": ov.get("label"), "band": ov.get("band", False), "data": clean(ov["data"]) if "data" in ov else None,
                      "up": clean(ov["up"]) if "up" in ov else None, "lo": clean(ov["lo"]) if "lo" in ov else None} for ov in draw["overlays"]],
        "sub": None if not draw["sub"] else {**{k: v for k, v in draw["sub"].items() if k != "series"},
                                              "series": [{"key": s["key"], "type": s.get("type"), "data": clean(s["data"])} for s in draw["sub"]["series"]]},
        "lastTarget": int(tgt[-1]),
    })
    return out


def _bt_stats(eq: np.ndarray, c: np.ndarray, trades: list, t: np.ndarray, bpy: float, tgt: np.ndarray) -> dict:
    if len(eq) < 2 or eq[0] <= 0:
        return {}
    r = np.diff(eq) / eq[:-1]
    years = max((t[-1] - t[0]) / (365.25 * 86400e3), 1e-6)
    tot = eq[-1] / eq[0] - 1
    vol = float(r.std(ddof=1) * math.sqrt(bpy)) if len(r) > 2 else 0.0
    down = r[r < 0]
    dd = eq / np.maximum.accumulate(eq) - 1
    mdd = float(dd.min())
    # longest time under water, in bars
    under, longest = 0, 0
    for x in dd:
        under = under + 1 if x < 0 else 0
        longest = max(longest, under)
    wins = [x["pnl"] for x in trades if x["pnl"] > 0]
    losses = [x["pnl"] for x in trades if x["pnl"] <= 0]
    bh = c[-1] / c[0] - 1
    bh_dd = float((c / np.maximum.accumulate(c) - 1).min())
    cagr = (1 + tot) ** (1 / years) - 1 if tot > -1 else -1.0
    rf_bar = 0.0
    sharpe = float((r.mean() - rf_bar) / r.std(ddof=1) * math.sqrt(bpy)) if len(r) > 2 and r.std(ddof=1) > 0 else 0.0
    sortino = float(r.mean() / down.std(ddof=1) * math.sqrt(bpy)) if len(down) > 2 and down.std(ddof=1) > 0 else 0.0
    return {"totalReturn": tot, "cagr": cagr, "vol": vol, "sharpe": sharpe, "sortino": sortino, "maxDD": mdd, "ddBars": longest,
            "calmar": cagr / abs(mdd) if mdd < 0 else None, "trades": len(trades), "winRate": len(wins) / len(trades) if trades else None,
            "profitFactor": (sum(wins) / abs(sum(losses))) if losses and sum(losses) != 0 else (None if not wins else float("inf")),
            "avgWin": float(np.mean([x["ret"] for x in trades if x["pnl"] > 0])) if wins else None,
            "avgLoss": float(np.mean([x["ret"] for x in trades if x["pnl"] <= 0])) if losses else None,
            "expectancy": float(np.mean([x["ret"] for x in trades])) if trades else None,
            "avgBars": float(np.mean([x["bars"] for x in trades])) if trades else None,
            "exposure": float(np.mean(tgt != 0)) if len(tgt) else 0.0, "bhReturn": float(bh), "bhMaxDD": bh_dd, "endEquity": float(eq[-1]), "years": years}


def _monthly(t: np.ndarray, eq: np.ndarray) -> list:
    s = pd.Series(eq, index=pd.to_datetime(t, unit="ms"))
    try:
        m = s.resample("ME").last()
    except ValueError:                     # pandas < 2.2
        m = s.resample("M").last()
    prev = s.iloc[0]
    out = []
    for ts, v in m.items():
        out.append([ts.year, ts.month, float(v / prev - 1) if prev else 0.0])
        prev = v
    return out[-180:]


def _json_safe(x):
    if isinstance(x, dict):
        return {k: _json_safe(v) for k, v in x.items()}
    if isinstance(x, (list, tuple)):
        return [_json_safe(v) for v in x]
    if isinstance(x, (np.floating, float)):
        return None if not math.isfinite(float(x)) else float(x)
    if isinstance(x, np.integer):
        return int(x)
    return x


def backtest_request(body: dict) -> dict:
    sym = sym_ok(str(body.get("symbol") or ""))
    tf = str(body.get("tf") or "1D")
    strat = str(body.get("strategy") or "SMA_CROSS").upper()
    if strat == "MANUAL":
        raise HTTPException(400, "A manual strategy has no signals to backtest. Pick an automatic strategy.")
    params = _strategy_params(strat, body.get("params"))
    risk = _risk_cfg(body.get("risk") or {})
    oos = float(body.get("oos_pct") or 0)
    if not 0 <= oos <= 60:
        raise HTTPException(400, "Out-of-sample share must be between 0 and 60%.")
    bars = _bars_for(sym, tf)
    res = run_backtest(bars, strat, params, risk, oos)
    res.update({"symbol": sym, "tf": tf, "strategy": strat, "params": params, "risk": risk,
                "bars": [[int(b[0]), float(b[1]), float(b[2]), float(b[3]), float(b[4]), float(b[5])] for b in bars]})
    return _json_safe(res)


def sweep_request(body: dict) -> dict:
    sym = sym_ok(str(body.get("symbol") or ""))
    tf = str(body.get("tf") or "1D")
    strat = str(body.get("strategy") or "SMA_CROSS").upper()
    spec = STRATEGIES.get(strat)
    if not spec or not spec["params"]:
        raise HTTPException(400, "Pick a strategy with numeric parameters to optimize.")
    base = _strategy_params(strat, body.get("params"))
    risk = _risk_cfg(body.get("risk") or {})
    axes = []
    for key in ("x", "y"):
        a = body.get(key) or {}
        name = a.get("name")
        if name not in spec["params"] or isinstance(spec["params"][name][1], list):
            raise HTTPException(400, f"Choose a numeric parameter for the {key} axis.")
        lo, hi = float(a.get("lo", spec["params"][name][1])), float(a.get("hi", spec["params"][name][2]))
        steps = int(a.get("steps", 8))
        if not 2 <= steps <= 12:
            raise HTTPException(400, "Each axis can have 2 to 12 steps.")
        vals = np.linspace(lo, hi, steps)
        if float(spec["params"][name][3]).is_integer():
            vals = np.unique(np.round(vals).astype(int))
        axes.append((name, [float(v) for v in vals]))
    if axes[0][0] == axes[1][0]:
        raise HTTPException(400, "Pick two different parameters.")
    bars = _bars_for(sym, tf)
    metric = body.get("metric") if body.get("metric") in ("sharpe", "totalReturn", "cagr", "maxDD", "calmar", "profitFactor") else "sharpe"
    grid = []
    for yv in axes[1][1]:
        row = []
        for xv in axes[0][1]:
            p = dict(base)
            p[axes[0][0]], p[axes[1][0]] = xv, yv
            try:
                p = _strategy_params(strat, p)
                st = run_backtest(bars, strat, p, risk, detail=False)["stats"]
                v = st.get(metric)
                row.append({"v": v, "ret": st.get("totalReturn"), "sharpe": st.get("sharpe"), "dd": st.get("maxDD"), "trades": st.get("trades")})
            except HTTPException:
                row.append(None)                     # invalid combination (e.g. fast >= slow)
        grid.append(row)
    return _json_safe({"symbol": sym, "tf": tf, "strategy": strat, "metric": metric, "x": {"name": axes[0][0], "values": axes[0][1]},
                       "y": {"name": axes[1][0], "values": axes[1][1]}, "grid": grid, "base": base})


# ------------------------------------------------------------------ paper engine
_BOTS: dict[str, dict] = {}
_BOT_LOCK = threading.RLock()
_BOT_EVENTS: deque = deque(maxlen=300)
_BOT_ENGINE = {"started": None, "ticks": 0, "lastTick": None, "lastError": None, "owner": False, "saved": None}


def _bot_load() -> None:
    try:
        if BOT_FILE.exists():
            data = json.loads(BOT_FILE.read_text())
            with _BOT_LOCK:
                _BOTS.clear()
                for b in data.get("bots", []):
                    _BOTS[b["id"]] = b
            log.info("loaded %d paper bots from %s", len(_BOTS), BOT_FILE)
    except Exception as exc:
        log.warning("could not read %s: %s", BOT_FILE, exc)


def _bot_save() -> None:
    try:
        BOT_DIR.mkdir(parents=True, exist_ok=True)
        with _BOT_LOCK:
            payload = json.dumps({"version": 1, "saved": int(time.time() * 1000), "bots": list(_BOTS.values())}, default=str)
        tmp = BOT_FILE.with_suffix(".tmp")
        tmp.write_text(payload)
        os.replace(tmp, BOT_FILE)
        _BOT_ENGINE["saved"] = int(time.time() * 1000)
    except Exception as exc:
        _BOT_ENGINE["lastError"] = f"save failed: {exc}"
        log.warning("bot save failed: %s", exc)


def _now_ms() -> int:
    return int(time.time() * 1000)


def _bot_log(b: dict, msg: str, level: str = "info") -> None:
    b.setdefault("log", []).append({"t": _now_ms(), "msg": msg, "level": level})
    b["log"] = b["log"][-300:]


def _us_session_open(ts: float | None = None) -> bool:
    now = datetime.fromtimestamp(ts or time.time(), tz=timezone.utc).astimezone(ZoneInfo("America/New_York"))
    mins = now.hour * 60 + now.minute
    return now.weekday() < 5 and 570 <= mins < 960


def _trades_24_7(sym: str) -> bool:
    return sym.endswith("-USD") or sym.endswith("=X")


def _session_ok(b: dict) -> bool:
    if not b.get("session_only", True) or _trades_24_7(b["symbol"]):
        return True
    if b["symbol"].endswith("=F"):                      # futures trade nearly 24h on weekdays
        return datetime.now(timezone.utc).weekday() < 5
    if "." in b["symbol"]:                              # non-US listings: no session filter
        return True
    return _us_session_open()


def _bot_equity(b: dict, px: float | None = None) -> float:
    px = px or b.get("lastPx") or b.get("entryPx") or 0.0
    return b["cash"] + b["qty"] * px


def _bot_fill(b: dict, direction: float, px: float, why: str, qty: float | None = None) -> dict | None:
    """Change the paper position. direction: +1 buy, -1 sell. qty None = target full size; returns the order."""
    fee, slip = b["fee_bps"] / 1e4, b["slip_bps"] / 1e4
    fill = px * (1 + slip * direction)
    qty = abs(qty or 0.0)
    if qty <= 1e-12:
        return None
    prev_qty, prev_entry = b["qty"], b.get("entryPx") or 0.0
    signed = direction * qty
    realized = 0.0
    if prev_qty and np.sign(prev_qty) != direction:      # reducing or flipping
        closing = min(abs(prev_qty), qty)
        realized = np.sign(prev_qty) * closing * (fill - prev_entry)
    b["cash"] -= signed * fill + qty * fill * fee
    new_qty = prev_qty + signed
    if abs(new_qty) < 1e-12:
        new_qty = 0.0
    if new_qty == 0:
        b["entryPx"], b["entryT"], b["ext"] = None, None, None
    elif prev_qty == 0 or np.sign(prev_qty) != np.sign(new_qty):
        b["entryPx"], b["entryT"], b["ext"] = fill, _now_ms(), fill
    elif np.sign(prev_qty) == direction:                 # adding: average price
        b["entryPx"] = (abs(prev_qty) * prev_entry + qty * fill) / abs(new_qty)
    b["qty"] = new_qty
    order = {"id": f"{b['id']}-{len(b.get('orders', [])) + 1}", "t": _now_ms(), "bot": b["id"], "name": b["name"], "symbol": b["symbol"],
             "side": "BUY" if direction > 0 else "SELL", "qty": qty, "px": fill, "fee": qty * fill * fee, "why": why,
             "realized": realized - qty * fill * fee, "posAfter": new_qty}
    b.setdefault("orders", []).append(order)
    b["orders"] = b["orders"][-1000:]
    _BOT_EVENTS.append(order)
    _bot_log(b, f"{order['side']} {qty:,.4f} {b['symbol']} @ {fill:,.4f} ({why})", "trade")
    return order


def _bot_target_qty(b: dict, direction: float, px: float) -> float:
    eq = _bot_equity(b, px)
    return eq * b["size_pct"] / 100 / (px * (1 + b["fee_bps"] / 1e4))


def _bot_go(b: dict, want: float, px: float, why: str) -> None:
    cur = np.sign(b["qty"])
    if want == cur:
        return
    if b["qty"]:
        _bot_fill(b, -cur, px, why, abs(b["qty"]))
    if want:
        _bot_fill(b, want, px, why, _bot_target_qty(b, want, px))


def _bot_inputs(b: dict) -> tuple:
    """Network part of a step (outside the bot lock): live quote and bars."""
    q = get_quotes([b["symbol"]]).get(b["symbol"])
    bars = None
    if b["strategy"] != "MANUAL" and b["status"] == "running":
        try:
            bars = _bars_for(b["symbol"], b["tf"])
        except HTTPException as exc:
            bars = exc
    return q, bars


def _bot_step(b: dict, q: dict | None, bars) -> bool:
    """One engine pass for one bot. Returns True when its state changed."""
    sym, changed = b["symbol"], False
    if not q or not q.get("last"):
        if not b.get("noQuote"):
            _bot_log(b, f"No live quote for {sym}; waiting.", "warn")
            b["noQuote"] = True
            changed = True
        return changed
    b.pop("noQuote", None)
    px = float(q["last"])
    b["lastPx"], b["lastQuoteT"] = px, q.get("t")
    now = _now_ms()
    today = datetime.now(timezone.utc).date().isoformat()
    eq = _bot_equity(b, px)
    if b.get("day", {}).get("date") != today:
        b["day"] = {"date": today, "start": eq}
        if b["status"] == "paused":                       # daily loss pause ends at the next UTC day
            b["status"] = "running"
            _bot_log(b, "New day: daily loss pause lifted.")
        changed = True
    b["peakEq"] = max(b.get("peakEq") or eq, eq)
    if b["status"] != "running":
        return changed
    trade_ok = _session_ok(b)
    # ---- risk exits on the live price
    if b["qty"] and trade_ok:
        side = np.sign(b["qty"])
        b["ext"] = max(b.get("ext") or px, px) if side > 0 else min(b.get("ext") or px, px)
        e = b["entryPx"]
        reason = None
        if b.get("stop_pct") and (px - e) * side <= -e * b["stop_pct"] / 100:
            reason = "stop"
        elif b.get("trail_pct") and (px - b["ext"]) * side <= -b["ext"] * b["trail_pct"] / 100:
            reason = "trail"
        elif b.get("take_pct") and (px - e) * side >= e * b["take_pct"] / 100:
            reason = "take"
        if reason:
            _bot_go(b, 0.0, px, reason)
            b["waitFlip"] = float(side)
            changed = True
    eq = _bot_equity(b, px)
    if b.get("max_dd_pct") and eq < b["peakEq"] * (1 - b["max_dd_pct"] / 100):
        if b["qty"]:
            _bot_go(b, 0.0, px, "max drawdown")
        b["status"], b["haltReason"] = "halted", f"Equity fell {b['max_dd_pct']}% from its peak; bot halted. Reset or restart it."
        _bot_log(b, b["haltReason"], "risk")
        return True
    if b.get("daily_loss_pct") and eq < b["day"]["start"] * (1 - b["daily_loss_pct"] / 100):
        if b["qty"]:
            _bot_go(b, 0.0, px, "daily loss limit")
        b["status"] = "paused"
        _bot_log(b, f"Daily loss limit of {b['daily_loss_pct']}% hit; paused until tomorrow (UTC).", "risk")
        return True
    # ---- strategy signal on the last *completed* bar
    if b["strategy"] != "MANUAL" and bars is not None:
        if isinstance(bars, HTTPException):
            if b.get("lastErr") != bars.detail:
                _bot_log(b, str(bars.detail), "warn")
                b["lastErr"] = bars.detail
                return True
            return changed
        b.pop("lastErr", None)
        closed = bars[:-1] if len(bars) > 31 else bars
        tgt, _ = strategy_signals(b["strategy"], b["params"], closed, b.get("allow_short", False))
        want = float(tgt[-1])
        bar_t = int(closed[-1, 0])
        if b.get("waitFlip") and want != b["waitFlip"]:
            b["waitFlip"] = 0.0
        if b.get("waitFlip"):
            want = float(np.sign(b["qty"]))
        if bar_t != b.get("lastBarT"):
            b["lastBarT"], b["lastSignal"] = bar_t, int(tgt[-1])
            changed = True
        if want != np.sign(b["qty"]):
            if trade_ok:
                _bot_go(b, want, px, "signal")
                changed = True
            elif b.get("pendingNote") != bar_t:
                b["pendingNote"] = bar_t
                _bot_log(b, f"Signal {'LONG' if want > 0 else 'SHORT' if want < 0 else 'FLAT'} waits for the market to open.")
                changed = True
    # ---- equity history (one point per 5 minutes, or on any trade)
    hist = b.setdefault("equityHist", [])
    if changed or not hist or now - hist[-1][0] >= 300_000:
        hist.append([now, round(_bot_equity(b, px), 4), round(px, 6)])
        b["equityHist"] = hist[-4000:]
        changed = True
    b["updated"] = now
    return changed


def _bot_loop() -> None:
    lock_fh = None
    try:                                             # one engine per data folder, even with several workers
        import fcntl
        BOT_DIR.mkdir(parents=True, exist_ok=True)
        lock_fh = open(BOT_DIR / "engine.lock", "w")
        fcntl.flock(lock_fh, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except ImportError:
        pass                                         # Windows: single process anyway
    except OSError:
        log.info("another process runs the paper-bot engine; this one only serves the API")
        return
    _BOT_ENGINE["owner"], _BOT_ENGINE["started"] = True, _now_ms()
    _bot_load()
    while True:
        dirty = False
        with _BOT_LOCK:
            ids = [k for k, b in _BOTS.items() if b["status"] in ("running", "paused")]
        for bid in ids:
            with _BOT_LOCK:
                b = _BOTS.get(bid)
            if not b:
                continue
            try:
                q, bars = _bot_inputs(b)
                with _BOT_LOCK:
                    if bid in _BOTS:
                        dirty |= _bot_step(b, q, bars)
            except Exception as exc:
                _BOT_ENGINE["lastError"] = f"{bid}: {type(exc).__name__}: {exc}"
                log.warning("bot %s step failed: %s", bid, exc)
        _BOT_ENGINE["ticks"] += 1
        _BOT_ENGINE["lastTick"] = _now_ms()
        if dirty:
            _bot_save()
        time.sleep(BOT_TICK)


def bot_auth(request: Request) -> None:
    if BOT_TOKEN and not hmac.compare_digest(request.headers.get("x-agula-token", ""), BOT_TOKEN):
        raise HTTPException(401, "This server protects its paper bots with a token. Enter it in SET (Bot token).")


def bot_new(cfg: dict) -> dict:
    with _BOT_LOCK:
        if len(_BOTS) >= BOT_MAX:
            raise HTTPException(400, f"This server allows {BOT_MAX} paper bots. Delete one first.")
    sym = sym_ok(str(cfg.get("symbol") or ""))
    strat = str(cfg.get("strategy") or "SMA_CROSS").upper()
    params = _strategy_params(strat, cfg.get("params"))
    tf = str(cfg.get("tf") or "1D")
    if tf not in BOT_TFS:
        raise HTTPException(400, "Timeframe must be one of " + ", ".join(BOT_TFS))
    risk = _risk_cfg(cfg.get("risk") or {})
    name = re.sub(r"[^\w .+\-/&()]", "", str(cfg.get("name") or f"{sym} {STRATEGIES[strat]['label']}"))[:48] or sym
    bid = hashlib.sha1(f"{name}{time.time()}{os.urandom(4)}".encode()).hexdigest()[:10]
    now = _now_ms()
    b = {"id": bid, "name": name, "symbol": sym, "strategy": strat, "params": params, "tf": tf, "created": now, "updated": now,
         "status": "running" if cfg.get("start", True) else "stopped", "capital": risk["capital"], "cash": risk["capital"], "qty": 0.0, "entryPx": None,
         "size_pct": risk["size_pct"], "fee_bps": risk["fee_bps"], "slip_bps": risk["slip_bps"], "stop_pct": risk["stop_pct"], "take_pct": risk["take_pct"],
         "trail_pct": risk["trail_pct"], "allow_short": risk["allow_short"], "daily_loss_pct": risk["daily_loss_pct"], "max_dd_pct": risk["max_dd_pct"],
         "session_only": bool(cfg.get("session_only", True)), "orders": [], "log": [], "equityHist": [[now, risk["capital"], None]], "peakEq": risk["capital"]}
    _bot_log(b, f"Created: {STRATEGIES[strat]['label']} on {sym} ({tf}), paper capital {risk['capital']:,.0f}.")
    with _BOT_LOCK:
        _BOTS[bid] = b
    _bot_save()
    return b


def bot_public(b: dict, full: bool = False) -> dict:
    px = b.get("lastPx")
    eq = _bot_equity(b, px)
    out = {k: v for k, v in b.items() if k not in ("orders", "log", "equityHist")}
    unreal = b["qty"] * (px - b["entryPx"]) if (b["qty"] and px and b.get("entryPx")) else 0.0
    out.update({"equity": eq, "pnl": eq - b["capital"], "pnlPct": eq / b["capital"] - 1 if b["capital"] else 0, "unrealized": unreal,
                "today": eq - (b.get("day") or {}).get("start", b["capital"]), "nOrders": len(b.get("orders", [])),
                "spark": [x[1] for x in b.get("equityHist", [])[-120:]], "label": STRATEGIES.get(b["strategy"], {}).get("label", b["strategy"])})
    if full:
        out.update({"orders": b.get("orders", [])[-300:], "log": b.get("log", [])[-150:], "equityHist": b.get("equityHist", [])})
    return _json_safe(out)


# =============================================================================
# Performance table (WEI, GLCO, CRYPTO, IMAP, MOST): 1W/1M/3M/YTD/1Y, 52-week range, volume
# =============================================================================
def get_perf(syms: list[str]) -> dict:
    def load():
        df = _download(syms, period="1y", interval="1d")
        out = {}
        year = datetime.now(timezone.utc).year
        for s in syms:
            f = _frame_for(df, s, len(syms))
            if f.empty or "Close" not in f:
                continue
            c = f["Close"].dropna()
            if len(c) < 5:
                continue
            k = 0.1 if (s in RATE_SYMS and c.iloc[-1] > 20) else 1.0
            c = c * k
            arr = c.values
            hi = f["High"].dropna() * k if "High" in f else c
            lo = f["Low"].dropna() * k if "Low" in f else c
            ytd_base = c[c.index.year < year]
            ytd_base = float(ytd_base.iloc[-1]) if len(ytd_base) else float(arr[0])
            ch = lambda n: float(arr[-1] / arr[-1 - n] - 1) if len(arr) > n else None
            vol = f["Volume"].dropna() if "Volume" in f else pd.Series(dtype=float)
            r = c.pct_change().dropna()
            out[s] = {"w1": ch(5), "m1": ch(21), "m3": ch(63), "m6": ch(126), "y1": float(arr[-1] / arr[0] - 1), "ytd": float(arr[-1] / ytd_base - 1) if ytd_base else None,
                      "hi52": float(hi.max()), "lo52": float(lo.min()), "avgVol": float(vol.tail(20).mean()) if len(vol) and vol.tail(20).mean() > 0 else None,
                      "vol20": float(r.tail(20).std() * math.sqrt(252)) if len(r) > 20 else None, "last": float(arr[-1])}
        return out
    return cached("perf:" + ",".join(sorted(syms)), 1800, load, keep_empty_for=120)


# =============================================================================
# Earnings calendar (EVTS): Nasdaq's public calendar; Yahoo per-company dates as a fallback
# =============================================================================
NASDAQ_HDR = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
              "Accept": "application/json, text/plain, */*", "Origin": "https://www.nasdaq.com", "Referer": "https://www.nasdaq.com/"}


def _money(v) -> float | None:
    if v in (None, "", "N/A", "--"):
        return None
    s = str(v).strip()
    neg = s.startswith("(") and s.endswith(")")
    s = re.sub(r"[^0-9.\-]", "", s)
    try:
        x = float(s)
    except ValueError:
        return None
    return -x if neg else x


def _nasdaq_day(d: str) -> list[dict]:
    r = http_get("https://api.nasdaq.com/api/calendar/earnings", params={"date": d}, timeout=15, tries=2, headers=NASDAQ_HDR)
    rows = ((r.json() or {}).get("data") or {}).get("rows") or []
    out = []
    for x in rows:
        tm = str(x.get("time") or "")
        out.append({"sym": (x.get("symbol") or "").strip().upper().replace("/", "-"), "name": (x.get("name") or "").strip(), "date": d,
                    "time": "BMO" if "pre" in tm else "AMC" if "after" in tm else "—", "eps": _money(x.get("epsForecast")),
                    "nEst": int(x["noOfEsts"]) if str(x.get("noOfEsts") or "").isdigit() else None, "lastEps": _money(x.get("lastYearEPS")),
                    "lastDate": x.get("lastYearRptDt") or None, "cap": _money(x.get("marketCap")), "fq": x.get("fiscalQuarterEnding") or None})
    return out


def _yahoo_earnings(days: list[str]) -> list[dict]:
    """Fallback: next earnings date of each universe company from Yahoo (needs Yahoo's crumb)."""
    out, lo, hi = [], days[0], days[-1]

    def one(s):
        with _INFO_SLOTS:
            cal = yf.Ticker(s).calendar or {}
        ds = cal.get("Earnings Date") or []
        ds = ds if isinstance(ds, list) else [ds]
        for dd in ds:
            iso = str(dd)[:10]
            if lo <= iso <= hi:
                avg = cal.get("Earnings Average")
                return {"sym": s, "name": UNIVERSE_META.get(s, (s,))[0], "date": iso, "time": "—", "eps": float(avg) if avg is not None else None,
                        "nEst": None, "lastEps": None, "lastDate": None, "cap": None, "fq": None}
        return None
    futs = [POOL.submit(one, s) for s in UNIVERSE]
    for f in futs:
        try:
            r = f.result(timeout=40)
            if r:
                out.append(r)
        except Exception:
            pass
    return out


def get_earnings(span: int = 14) -> dict:
    today = datetime.now(ZoneInfo("America/New_York")).date()
    days = [(today + timedelta(days=k)).isoformat() for k in range(-2, span + 1) if (today + timedelta(days=k)).weekday() < 5]

    def load():
        futs = {d: POOL.submit(lambda d=d: cached(f"earn:{d}", 6 * 3600, lambda: _nasdaq_day(d), keep_empty_for=900)) for d in days}
        rows, failed = [], 0
        for d, f in futs.items():
            try:
                rows += f.result(timeout=40)
            except Exception as exc:
                failed += 1
                log.info("nasdaq earnings %s failed: %s", d, exc)
        source, note = "Nasdaq earnings calendar", None
        if failed == len(days):
            rows = _yahoo_earnings(days)
            source = "Yahoo Finance (company calendars)"
            note = ("Nasdaq's calendar didn't answer this server, so dates come from Yahoo for the 65 large caps only." if rows
                    else "Neither Nasdaq nor Yahoo answered this server for earnings dates. Try again later.")
        elif failed:
            note = f"{failed} of {len(days)} days didn't load from Nasdaq; they are retried in 15 minutes."
        return {"rows": rows, "days": days, "today": today.isoformat(), "source": source, "note": note, "asof": _now_ms()}
    return cached("earnings", 3 * 3600, load, keep_empty_for=600)


# =============================================================================
# Geopolitics (GEO): latest headlines tagged by country and theme, scored for market risk
# =============================================================================
GEO_QUERIES = [
    ("geo", 'geopolitics OR geopolitical when:2d'),
    ("conflict", 'war OR airstrike OR missile OR troops OR ceasefire when:1d'),
    ("sanctions", 'sanctions OR tariffs OR "export controls" OR embargo when:2d'),
    ("politics", 'election OR coup OR protests OR "martial law" OR parliament when:2d'),
    ("energy", '"oil supply" OR OPEC OR pipeline OR LNG OR Hormuz OR "Red Sea" when:2d'),
    ("diplomacy", 'summit OR "peace talks" OR treaty OR diplomats OR envoy when:2d'),
    ("shipping", 'shipping OR tanker OR "Suez Canal" OR "Panama Canal" OR "South China Sea" OR "Taiwan Strait" when:3d'),
    ("cyber", 'cyberattack OR hackers OR espionage OR "state-sponsored" when:3d'),
    ("mongolia", 'Mongolia OR Ulaanbaatar when:7d'),
]
# theme -> (label, weight, regex)
GEO_THEMES = {
    "conflict": ("Conflict & security", 3.0, r"\bwars?\b|warfare|missiles?|air ?strikes?|drone (?:strike|attack)s?|shelling|troops|invasion|invad|offensive|military|army|navy|artillery|bomb(?:s|ing|ed)?\b|killed|\battacks?\b|\battacked|clash(?:es)?|insurg|militants?|rebels?|cease-?fire|hostages?|drills|naval|warships?|fighter jets?|air defen[cs]e|coast guard|nuclear (?:weapon|test|program)|escalat"),
    "sanctions": ("Sanctions & trade", 2.0, r"sanction|tariffs?|embargo|export controls?|trade war|trade deal|blacklist|entity list|\bduties\b|retaliat|decoupl|\bcurbs?\b"),
    "energy": ("Energy & resources", 1.5, r"\boil\b|crude|opec|natural gas|\blng\b|pipeline|refiner|\benergy\b|uranium|power grid|barrels?|rare earth|lithium|copper|\bcoal\b"),
    "shipping": ("Shipping & supply chains", 2.0, r"shipping|tankers?|freight|vessels?|cargo|\bports?\b|straits?\b|canal|maritime|container ships?|supply chains?|chokepoint|blockade"),
    "politics": ("Elections & politics", 1.2, r"elections?|\bvot(?:e|es|ing|ers)\b|ballot|parliament|\bcoup\b|protests?|unrest|impeach|referendum|martial law|opposition|government collapse|snap poll|cabinet"),
    "cyber": ("Cyber & espionage", 1.5, r"cyber|hack(?:ers?|ed|ing)?\b|ransomware|espionage|\bspy\b|spies|spying"),
    "diplomacy": ("Diplomacy", 0.8, r"summit|\btalks\b|negotiat|treaty|diplomat|envoy|peace (?:deal|plan|talks|process)|agreement|accord|\bvisit\b|security council"),
}
GEO_ESC = re.compile(r"attack|strike|missile|invad|invasion|escalat|threat|kill|explosion|seiz|mobiliz|retaliat|shoot down|shot down|nuclear|bomb|offensive|clash|warn", re.I)
GEO_DEESC = re.compile(r"cease-?fire|truce|peace|\bdeal\b|agreement|de-?escalat|eases?\b|easing|withdraw|release[sd]? .*hostage|resume talks|breakthrough", re.I)
# world-atlas country name -> aliases ("=" prefix: match case-sensitively)
GEO_PLACES = {
    "United States of America": ["United States", "U\\.S\\.", "=US", "=USA", "American", "Americans", "Washington", "White House", "Pentagon", "Congress", "Capitol Hill", "Trump"],
    "Canada": ["Canada", "Canadian", "Ottawa"], "Mexico": ["Mexico", "Mexican"], "Brazil": ["Brazil", "Brazilian", "Brasilia"],
    "Argentina": ["Argentina", "Argentine", "Argentinian", "Buenos Aires"], "Chile": ["Chile", "Chilean"], "Colombia": ["Colombia", "Colombian", "Bogota"],
    "Venezuela": ["Venezuela", "Venezuelan", "Caracas", "Maduro"], "Peru": ["Peru", "Peruvian"], "Ecuador": ["Ecuador", "Ecuadorian"], "Bolivia": ["Bolivia", "Bolivian"],
    "Cuba": ["Cuba", "Cuban", "Havana"], "Haiti": ["Haiti", "Haitian"], "Panama": ["Panama", "Panamanian"], "Nicaragua": ["Nicaragua"], "Guatemala": ["Guatemala"],
    "Honduras": ["Honduras"], "El Salvador": ["El Salvador", "Salvadoran"], "Dominican Rep.": ["Dominican Republic"], "Uruguay": ["Uruguay"], "Paraguay": ["Paraguay"],
    "Guyana": ["Guyana", "Guyanese"], "Suriname": ["Suriname"], "Puerto Rico": ["Puerto Rico"], "Jamaica": ["Jamaica"],
    "United Kingdom": ["Britain", "British", "United Kingdom", "=UK", "London", "Downing Street", "England", "Scotland"], "Ireland": ["Ireland", "Irish", "Dublin"],
    "France": ["France", "French", "Paris", "Elysee", "Élysée", "Macron"], "Germany": ["Germany", "German", "Berlin"], "Italy": ["Italy", "Italian", "Rome"],
    "Spain": ["Spain", "Spanish", "Madrid"], "Portugal": ["Portugal", "Portuguese", "Lisbon"], "Netherlands": ["Netherlands", "Dutch", "Amsterdam", "The Hague"],
    "Belgium": ["Belgium", "Belgian"], "Switzerland": ["Switzerland", "Swiss", "Geneva"], "Austria": ["Austria", "Austrian", "Vienna"], "Poland": ["Poland", "Polish", "Warsaw"],
    "Czechia": ["Czech", "Prague"], "Slovakia": ["Slovakia", "Slovak"], "Hungary": ["Hungary", "Hungarian", "Budapest", "Orban", "Orbán"], "Romania": ["Romania", "Romanian", "Bucharest"],
    "Bulgaria": ["Bulgaria", "Bulgarian"], "Greece": ["Greece", "Greek", "Athens"], "Serbia": ["Serbia", "Serbian", "Belgrade"], "Kosovo": ["Kosovo"], "Bosnia and Herz.": ["Bosnia"],
    "Croatia": ["Croatia", "Croatian"], "Slovenia": ["Slovenia"], "Albania": ["Albania"], "Macedonia": ["North Macedonia"], "Montenegro": ["Montenegro"],
    "Moldova": ["Moldova", "Moldovan", "Chisinau", "Transnistria"],
    "Ukraine": ["Ukraine", "Ukrainian", "Ukrainians", "Kyiv", "Kiev", "Kharkiv", "Odesa", "Odessa", "Donbas", "Donetsk", "Zaporizhzhia", "Crimea", "Zelensky", "Zelenskiy"],
    "Russia": ["Russia", "Russian", "Russians", "Moscow", "Kremlin", "Putin"], "Belarus": ["Belarus", "Belarusian", "Minsk", "Lukashenko"],
    "Lithuania": ["Lithuania", "Lithuanian", "Vilnius"], "Latvia": ["Latvia", "Latvian", "Riga"], "Estonia": ["Estonia", "Estonian", "Tallinn"],
    "Finland": ["Finland", "Finnish", "Helsinki"], "Sweden": ["Sweden", "Swedish", "Stockholm"], "Norway": ["Norway", "Norwegian", "Oslo"], "Denmark": ["Denmark", "Danish", "Copenhagen"],
    "Greenland": ["Greenland"], "Iceland": ["Iceland"],
    "Turkey": ["=Turkey", "Turkish", "Türkiye", "Turkiye", "Ankara", "Istanbul", "Erdogan", "Erdoğan"], "Cyprus": ["Cyprus", "Cypriot"], "Georgia": ["Tbilisi"],
    "Armenia": ["Armenia", "Armenian", "Yerevan"], "Azerbaijan": ["Azerbaijan", "Azerbaijani", "Baku"], "Kazakhstan": ["Kazakhstan", "Kazakh", "Astana"],
    "Uzbekistan": ["Uzbekistan", "Uzbek"], "Turkmenistan": ["Turkmenistan"], "Kyrgyzstan": ["Kyrgyzstan", "Kyrgyz"], "Tajikistan": ["Tajikistan"],
    "Afghanistan": ["Afghanistan", "Afghan", "Kabul", "Taliban"], "Iran": ["Iran", "Iranian", "Tehran", "Khamenei", "IRGC"], "Iraq": ["Iraq", "Iraqi", "Baghdad"],
    "Syria": ["Syria", "Syrian", "Damascus"], "Lebanon": ["Lebanon", "Lebanese", "Beirut", "Hezbollah"], "Israel": ["Israel", "Israeli", "Israelis", "Tel Aviv", "Jerusalem", "Netanyahu", "=IDF"],
    "Palestine": ["Palestinian", "Palestinians", "Gaza", "West Bank", "Hamas", "Ramallah"], "Jordan": ["Jordanian", "Amman"], "Saudi Arabia": ["Saudi", "Riyadh"],
    "United Arab Emirates": ["=UAE", "Emirati", "Abu Dhabi", "Dubai"], "Qatar": ["Qatar", "Qatari", "Doha"], "Kuwait": ["Kuwait"], "Oman": ["=Oman", "Omani", "Muscat"],
    "Yemen": ["Yemen", "Yemeni", "Houthi", "Houthis", "Sanaa"], "Egypt": ["Egypt", "Egyptian", "Cairo"], "Libya": ["Libya", "Libyan", "Tripoli"], "Tunisia": ["Tunisia"],
    "Algeria": ["Algeria", "Algerian"], "Morocco": ["Morocco", "Moroccan"], "Sudan": ["Sudan", "Sudanese", "Khartoum", "Darfur", "=RSF"], "S. Sudan": ["South Sudan"],
    "Ethiopia": ["Ethiopia", "Ethiopian", "Addis Ababa"], "Eritrea": ["Eritrea"], "Somalia": ["Somalia", "Somali", "Mogadishu", "al-Shabaab", "Al Shabaab"],
    "Kenya": ["Kenya", "Kenyan", "Nairobi"], "Uganda": ["Uganda"], "Rwanda": ["Rwanda", "Rwandan"], "Dem. Rep. Congo": ["=DRC", "Congo", "Kinshasa", "Goma", "M23"],
    "Nigeria": ["Nigeria", "Nigerian", "Abuja", "Lagos"], "Niger": ["=Niger", "Niamey"], "Mali": ["=Mali", "Malian", "Bamako"], "Burkina Faso": ["Burkina Faso"],
    "Chad": ["=Chad", "Chadian", "N'Djamena"], "Cameroon": ["Cameroon"], "Ghana": ["Ghana"], "Senegal": ["Senegal"], "Côte d'Ivoire": ["Ivory Coast", "Côte d'Ivoire"],
    "South Africa": ["South Africa", "South African", "Pretoria", "Johannesburg", "Cape Town"], "Zimbabwe": ["Zimbabwe"], "Mozambique": ["Mozambique"], "Angola": ["Angola", "Angolan"],
    "Zambia": ["Zambia"], "Madagascar": ["Madagascar"], "Tanzania": ["Tanzania"],
    "China": ["China", "Chinese", "Beijing", "Xi Jinping", "=PRC", "Shanghai", "Hong Kong", "Xinjiang", "Tibet"], "Taiwan": ["Taiwan", "Taiwanese", "Taipei"],
    "Japan": ["Japan", "Japanese", "Tokyo"], "South Korea": ["South Korea", "South Korean", "Seoul"], "North Korea": ["North Korea", "North Korean", "Pyongyang", "Kim Jong Un", "=DPRK"],
    "Mongolia": ["Mongolia", "Mongolian", "Ulaanbaatar", "Ulan Bator", "Oyu Tolgoi"], "India": ["India", "Indian(?! Ocean)", "New Delhi", "Delhi", "Modi", "Mumbai"],
    "Pakistan": ["Pakistan", "Pakistani", "Islamabad"], "Bangladesh": ["Bangladesh", "Dhaka"], "Sri Lanka": ["Sri Lanka"], "Nepal": ["Nepal"],
    "Myanmar": ["Myanmar", "Burma", "Burmese"], "Thailand": ["Thailand", "Thai", "Bangkok"], "Vietnam": ["Vietnam", "Vietnamese", "Hanoi"], "Cambodia": ["Cambodia", "Cambodian"],
    "Laos": ["=Laos"], "Malaysia": ["Malaysia", "Malaysian", "Kuala Lumpur"], "Indonesia": ["Indonesia", "Indonesian", "Jakarta"],
    "Philippines": ["Philippines", "Philippine", "Filipino", "Manila"], "Australia": ["Australia", "Australian", "Canberra", "Sydney"], "New Zealand": ["New Zealand"],
    "Papua New Guinea": ["Papua New Guinea"],
}
# sea lanes, blocs and venues that are not one country
GEO_SPOTS = {
    "redsea": ("Red Sea · Bab el-Mandeb", 15.0, 41.8, ["Red Sea", "Bab el-Mandeb", "Gulf of Aden"]),
    "hormuz": ("Strait of Hormuz", 26.6, 56.3, ["Hormuz", "Persian Gulf"]),
    "suez": ("Suez Canal", 30.6, 32.3, ["Suez"]),
    "taiwanstrait": ("Taiwan Strait", 24.3, 119.6, ["Taiwan Strait"]),
    "scs": ("South China Sea", 12.0, 114.5, ["South China Sea", "Spratly", "Scarborough Shoal", "Second Thomas Shoal"]),
    "blacksea": ("Black Sea", 43.4, 34.0, ["Black Sea"]),
    "panama": ("Panama Canal", 9.1, -79.7, ["Panama Canal"]),
    "malacca": ("Strait of Malacca", 2.6, 101.2, ["Malacca"]),
    "baltic": ("Baltic Sea", 57.8, 19.5, ["Baltic Sea"]),
    "eu": ("EU · NATO (Brussels)", 50.85, 4.35, ["=EU", "European Union", "European Commission", "Brussels", "=NATO"]),
    "opec": ("OPEC+ (Vienna)", 48.2, 16.37, ["OPEC"]),
    "un": ("United Nations (New York)", 40.75, -73.97, ["United Nations", "=UN", "Security Council"]),
    "gaza": ("Gaza", 31.45, 34.4, ["Gaza"]),
}
# what each place tends to move (Yahoo symbols); themes add their own
GEO_ASSETS = {
    "United States of America": ["^GSPC", "DX-Y.NYB", "^TNX"], "China": ["^HSI", "000001.SS", "CNY=X", "HG=F"], "Taiwan": ["TSM", "^TWII", "SOXX"],
    "Japan": ["^N225", "JPY=X"], "South Korea": ["^KS11", "KRW=X"], "North Korea": ["^KS11", "KRW=X", "JPY=X"], "India": ["^NSEI", "INR=X"], "Pakistan": ["INR=X"],
    "Russia": ["BZ=F", "NG=F", "ZW=F", "RUB=X"], "Ukraine": ["ZW=F", "ZC=F", "NG=F", "EURUSD=X"], "Belarus": ["ZW=F"], "Poland": ["PLN=X"],
    "Israel": ["EIS", "GC=F", "BZ=F"], "Palestine": ["EIS", "GC=F"], "Lebanon": ["BZ=F", "GC=F"], "Iran": ["BZ=F", "CL=F", "GC=F"], "Iraq": ["BZ=F"], "Syria": ["BZ=F"],
    "Saudi Arabia": ["BZ=F", "CL=F"], "United Arab Emirates": ["BZ=F"], "Qatar": ["NG=F"], "Yemen": ["BZ=F", "ZIM"], "Egypt": ["EGP=X", "ZIM"], "Libya": ["BZ=F"],
    "Venezuela": ["CL=F"], "Mexico": ["MXN=X", "^MXX"], "Canada": ["CAD=X", "^GSPTSE"], "Brazil": ["^BVSP", "BRL=X"], "Argentina": ["ARS=X"], "Chile": ["HG=F", "CLP=X"],
    "United Kingdom": ["^FTSE", "GBPUSD=X"], "Germany": ["^GDAXI", "EURUSD=X"], "France": ["^FCHI", "EURUSD=X"], "Italy": ["FTSEMIB.MI", "EURUSD=X"],
    "Turkey": ["XU100.IS", "TRY=X"], "South Africa": ["ZAR=X", "GC=F", "PL=F"], "Nigeria": ["BZ=F"], "Australia": ["^AXJO", "AUDUSD=X"], "Indonesia": ["IDR=X"],
    "Mongolia": ["MNT=X", "HG=F", "CNY=X"], "Kazakhstan": ["URA"], "Dem. Rep. Congo": ["HG=F"], "Philippines": ["PHP=X"], "Vietnam": ["VND=X"],
    "redsea": ["BZ=F", "ZIM"], "hormuz": ["BZ=F", "CL=F", "NG=F"], "suez": ["BZ=F", "ZIM"], "taiwanstrait": ["TSM", "SOXX", "^TWII"], "scs": ["TSM", "^HSI"],
    "blacksea": ["ZW=F", "ZC=F"], "panama": ["ZIM", "ZC=F"], "malacca": ["BZ=F"], "baltic": ["NG=F"], "eu": ["EURUSD=X", "^STOXX50E"], "opec": ["CL=F", "BZ=F"],
    "un": ["^VIX", "GC=F"], "gaza": ["EIS", "BZ=F"],
}
GEO_THEME_ASSETS = {"conflict": ["GC=F", "^VIX", "ITA"], "sanctions": ["DX-Y.NYB", "CNY=X"], "energy": ["BZ=F", "NG=F"], "shipping": ["ZIM", "BZ=F"],
                    "politics": ["^VIX"], "cyber": ["CIBR"], "diplomacy": ["^VIX"]}


def _geo_pattern(aliases: list[str]) -> re.Pattern | None:
    ci = [a for a in aliases if not a.startswith("=")]
    cs = [a[1:] for a in aliases if a.startswith("=")]
    parts = []
    if ci:
        parts.append("(?i:" + "|".join(rf"\b{a}\b" for a in sorted(ci, key=len, reverse=True)) + ")")
    if cs:
        parts.append("|".join(rf"\b{a}\b" for a in cs))
    return re.compile("|".join(parts)) if parts else None


_GEO_RX = {k: _geo_pattern(v) for k, v in GEO_PLACES.items()}
_GEO_SPOT_RX = {k: _geo_pattern(v[3]) for k, v in GEO_SPOTS.items()}
_GEO_THEME_RX = {k: re.compile(v[2], re.I) for k, v in GEO_THEMES.items()}


def geo_tag(title: str) -> dict:
    themes = [k for k, rx in _GEO_THEME_RX.items() if rx.search(title)]
    places = [k for k, rx in _GEO_RX.items() if rx and rx.search(title)]
    spots = [k for k, rx in _GEO_SPOT_RX.items() if rx and rx.search(title)]
    if "Panama" in places and "panama" in spots and not re.search(r"\bPanama(?! Canal)", title):
        places.remove("Panama")                    # "Panama Canal" is the lane, not the country
    esc = bool(GEO_ESC.search(title))
    deesc = bool(GEO_DEESC.search(title))
    return {"themes": themes, "countries": places, "spots": spots, "esc": esc and not deesc, "deesc": deesc and not esc}


def get_geo() -> dict:
    def one(key, q):
        return cached(f"geoq:{key}", 600, lambda: google_news(q, 30), keep_empty_for=120)
    futs = {key: POOL.submit(one, key, q) for key, q in GEO_QUERIES}
    items, failed = [], 0
    for key, f in futs.items():
        try:
            got = f.result(timeout=30)
        except Exception as exc:
            log.info("geo query %s failed: %s", key, exc)
            got = peek(f"geoq:{key}") or []
            failed += 1
        for it in got:
            items.append({**it, "q": key})
    items = _dedupe(sorted(items, key=lambda x: x.get("ts") or 0, reverse=True))
    now = time.time() * 1000
    blank = lambda: {"score": 0.0, "n": 0, "themes": defaultdict(int), "esc": 0, "deesc": 0, "heads": []}
    heads, countries, spots = [], defaultdict(blank), defaultdict(blank)
    themes = defaultdict(lambda: {"n": 0, "score": 0.0})
    total = 0.0
    for it in items:
        tag = geo_tag(it["title"])
        if not (tag["countries"] or tag["spots"]) and not tag["themes"]:
            continue
        age_h = max(0.0, (now - (it.get("ts") or now)) / 3.6e6)
        w = sorted((GEO_THEMES[t][1] for t in tag["themes"]), reverse=True)
        base = (w[0] + 0.35 * sum(w[1:])) if w else 0.6
        mult = 1.5 if tag["esc"] else 0.7 if tag["deesc"] else 1.0
        s = base * mult * math.exp(-age_h / 36)
        k = len(heads)
        heads.append({"title": it["title"], "url": it["url"], "site": it.get("site"), "ts": it.get("ts"), "score": round(s, 3), **tag})
        total += s
        for t in tag["themes"]:
            themes[t]["n"] += 1
            themes[t]["score"] += s
        share = 1 / max(1, len(tag["countries"]) + len(tag["spots"])) ** 0.5   # a headline naming 4 places counts less for each
        for bucket, keys in ((countries, tag["countries"]), (spots, tag["spots"])):
            for c in keys:
                e = bucket[c]
                e["score"] += s * share
                e["n"] += 1
                e["esc"] += tag["esc"]
                e["deesc"] += tag["deesc"]
                for t in tag["themes"]:
                    e["themes"][t] += 1
                if len(e["heads"]) < 8:
                    e["heads"].append(k)
    lvl = lambda x: "SEVERE" if x >= 75 else "HIGH" if x >= 50 else "ELEVATED" if x >= 25 else "LOW"

    # country risk scales with the day's news volume, so a busy news day doesn't paint the whole map red
    scale = max(5.0, total / 12)

    def pack(name, e, extra):
        risk = 100 * (1 - math.exp(-e["score"] / scale))
        top_t = sorted(e["themes"].items(), key=lambda kv: (-kv[1] * GEO_THEMES[kv[0]][1]))
        assets = list(dict.fromkeys((GEO_ASSETS.get(name) or []) + [a for t, _ in top_t[:2] for a in GEO_THEME_ASSETS.get(t, [])]))[:6]
        return {"key": name, "risk": round(risk, 1), "level": lvl(risk), "n": e["n"], "themes": dict(e["themes"]), "topTheme": top_t[0][0] if top_t else None,
                "esc": e["esc"], "deesc": e["deesc"], "heads": e["heads"], "assets": assets, **extra}
    out_c = sorted((pack(k, v, {"name": k}) for k, v in countries.items()), key=lambda x: -x["risk"])
    out_s = sorted((pack(k, v, {"name": GEO_SPOTS[k][0], "lat": GEO_SPOTS[k][1], "lon": GEO_SPOTS[k][2]}) for k, v in spots.items()), key=lambda x: -x["risk"])
    # global index: average severity of the tagged news flow (conflict + escalation headlines push it up), 0-100
    gindex = min(100.0, 100 * (total / max(1, len(heads))) / 4.2) if heads else 0.0
    note = None
    if failed:
        note = f"{failed} of {len(GEO_QUERIES)} news searches didn't answer; showing what loaded."
    return {"asof": int(now), "index": round(gindex, 1), "level": lvl(gindex), "headlines": heads[:240], "countries": out_c, "spots": out_s,
            "themes": [{"key": k, "label": GEO_THEMES[k][0], "n": v["n"], "score": round(v["score"], 2), "assets": GEO_THEME_ASSETS.get(k, [])}
                       for k, v in sorted(themes.items(), key=lambda kv: -kv[1]["score"])],
            "source": "Google News (latest headlines, tagged by Agula)", "note": note, "scanned": len(items)}


# ---- GEO: one country's situation on demand (every country on the map can be opened)
GEO_SEARCH = {   # world-atlas name -> Google News query (names that are ambiguous get an anchor word)
    "United States of America": '"United States" (foreign policy OR White House OR Pentagon OR tariffs)', "Dem. Rep. Congo": '"DR Congo" OR "Democratic Republic of Congo"',
    "Central African Rep.": '"Central African Republic"', "Bosnia and Herz.": '"Bosnia"', "Eq. Guinea": '"Equatorial Guinea"', "Solomon Is.": '"Solomon Islands"',
    "Falkland Is.": '"Falkland Islands"', "Fr. S. Antarctic Lands": '"French Southern Territories"', "N. Cyprus": '"Northern Cyprus"', "S. Sudan": '"South Sudan"',
    "W. Sahara": '"Western Sahara"', "Dominican Rep.": '"Dominican Republic"', "eSwatini": '"Eswatini"', "Macedonia": '"North Macedonia"', "Côte d'Ivoire": '"Ivory Coast"',
    "Georgia": '"Georgia" (Tbilisi OR Georgian government)', "Jordan": '"Jordan" (Amman OR Jordanian OR King Abdullah)', "Chad": '"Chad" (N\'Djamena OR Chadian)',
    "Niger": '"Niger" (Niamey OR junta OR Sahel)', "Turkey": 'Turkey OR Türkiye (Ankara OR Erdogan)', "Congo": '"Republic of Congo" OR Brazzaville',
    "Guinea": '"Guinea" (Conakry)', "Mali": '"Mali" (Bamako OR junta OR Sahel)', "Oman": '"Oman" (Muscat OR Omani)', "Laos": '"Laos"', "Palestine": 'Palestinian OR Gaza OR "West Bank"',
    "Taiwan": 'Taiwan (Taipei OR China OR Strait)', "Somaliland": '"Somaliland"', "Kosovo": '"Kosovo"', "Greenland": '"Greenland"',
}
GEO_REGION_ASSETS = {"Americas": ["DX-Y.NYB", "^GSPC"], "Europe": ["EURUSD=X", "^STOXX50E"], "Middle East": ["BZ=F", "GC=F"], "Africa": ["GC=F", "BZ=F"], "Asia-Pacific": ["^HSI", "JPY=X"]}
GEO_NAME_RE = re.compile(r"^[\w .,'()\-]{2,48}$", re.UNICODE)


def get_geo_country(name: str, region: str | None = None) -> dict:
    query = GEO_SEARCH.get(name) or f'"{name}"'

    def load():
        items = google_news(query + " when:4d", 40)
        now = time.time() * 1000
        heads, score, themes, esc, deesc = [], 0.0, defaultdict(int), 0, 0
        for it in items:
            tag = geo_tag(it["title"])
            age_h = max(0.0, (now - (it.get("ts") or now)) / 3.6e6)
            w = sorted((GEO_THEMES[t][1] for t in tag["themes"]), reverse=True)
            base = (w[0] + 0.35 * sum(w[1:])) if w else 0.35          # general news counts a little
            mult = 1.5 if tag["esc"] else 0.7 if tag["deesc"] else 1.0
            sc = base * mult * math.exp(-age_h / 48)
            score += sc
            esc += tag["esc"]
            deesc += tag["deesc"]
            for t in tag["themes"]:
                themes[t] += 1
            heads.append({"title": it["title"], "url": it["url"], "site": it.get("site"), "ts": it.get("ts"), "score": round(sc, 3), **tag})
        risk = 100 * (1 - math.exp(-score / 9))
        lvl = "SEVERE" if risk >= 75 else "HIGH" if risk >= 50 else "ELEVATED" if risk >= 25 else "LOW"
        top = sorted(themes.items(), key=lambda kv: -kv[1] * GEO_THEMES[kv[0]][1])
        assets = list(dict.fromkeys(geo_assets_for(name)[:-2] + (GEO_ASSETS.get(name) or []) + [a for t, _ in top[:2] for a in GEO_THEME_ASSETS.get(t, [])] + GEO_REGION_ASSETS.get(region or "", [])))[:6]
        return {"key": name, "name": name, "query": query, "risk": round(risk, 1), "level": lvl, "n": len(heads), "themes": dict(themes), "topTheme": top[0][0] if top else None,
                "esc": esc, "deesc": deesc, "headlines": heads, "assets": assets, "asof": int(now), "source": "Google News"}
    return cached(f"geoc:{name}", 900, load, keep_empty_for=180)


@app.get("/api/geo/country")
def api_geo_country(name: str = Query(..., min_length=2, max_length=48), region: str = ""):
    if not GEO_NAME_RE.match(name):
        raise HTTPException(400, "Unknown country name.")
    return guard(lambda: get_geo_country(name, region if region in GEO_REGION_ASSETS else None))

# ---------------------------------------------------------------- GEO: one country, its news and its markets
# country -> [equity proxy (index/ETF), currency vs USD, commodity exposure ...]; others fall back by currency and region
GEO_COUNTRY_ASSETS = {
    "United States of America": ["SPY", "DX-Y.NYB", "^TNX"], "Canada": ["EWC", "CAD=X", "CL=F"], "Mexico": ["EWW", "MXN=X"], "Brazil": ["EWZ", "BRL=X", "KC=F"],
    "Argentina": ["ARGT", "ARS=X", "ZS=F"], "Chile": ["ECH", "CLP=X", "HG=F"], "Peru": ["EPU", "PEN=X", "HG=F"], "Colombia": ["GXG", "COP=X", "BZ=F"],
    "Venezuela": ["CL=F", "ILF"], "United Kingdom": ["EWU", "GBPUSD=X", "^FTSE"], "Ireland": ["EIRL", "EURUSD=X"], "France": ["EWQ", "EURUSD=X", "^FCHI"],
    "Germany": ["EWG", "EURUSD=X", "^GDAXI"], "Italy": ["EWI", "EURUSD=X"], "Spain": ["EWP", "EURUSD=X"], "Netherlands": ["EWN", "EURUSD=X"], "Belgium": ["EWK", "EURUSD=X"],
    "Switzerland": ["EWL", "CHF=X"], "Austria": ["EWO", "EURUSD=X"], "Poland": ["EPOL", "PLN=X"], "Greece": ["GREK", "EURUSD=X"], "Sweden": ["EWD", "SEK=X"],
    "Norway": ["NORW", "NOK=X", "BZ=F"], "Denmark": ["EDEN", "DKK=X"], "Finland": ["EFNL", "EURUSD=X"], "Hungary": ["HUF=X", "VGK"], "Czechia": ["CZK=X", "VGK"],
    "Romania": ["RON=X", "VGK"], "Ukraine": ["ZW=F", "ZC=F", "UAH=X", "EURUSD=X"], "Russia": ["BZ=F", "RUB=X", "NG=F", "ZW=F"], "Belarus": ["ZW=F", "EURUSD=X"],
    "Turkey": ["TUR", "TRY=X", "XU100.IS"], "Israel": ["EIS", "ILS=X", "GC=F"], "Palestine": ["EIS", "GC=F", "BZ=F"], "Lebanon": ["EIS", "BZ=F"], "Iran": ["BZ=F", "CL=F", "GC=F"],
    "Iraq": ["BZ=F", "CL=F"], "Syria": ["BZ=F", "TUR"], "Saudi Arabia": ["KSA", "BZ=F"], "United Arab Emirates": ["UAE", "BZ=F"], "Qatar": ["QAT", "NG=F"],
    "Kuwait": ["KWT", "BZ=F"], "Yemen": ["BZ=F", "ZIM"], "Egypt": ["EGP=X", "BZ=F", "ZIM"], "Libya": ["BZ=F"], "Algeria": ["NG=F", "BZ=F"], "Nigeria": ["BZ=F", "NGN=X", "AFK"],
    "Angola": ["BZ=F", "AFK"], "South Africa": ["EZA", "ZAR=X", "GC=F", "PL=F"], "Ghana": ["CC=F", "GC=F", "AFK"], "Côte d'Ivoire": ["CC=F", "AFK"], "Kenya": ["KES=X", "AFK"],
    "Ethiopia": ["KC=F", "AFK"], "Morocco": ["MAD=X", "AFK"], "Dem. Rep. Congo": ["HG=F", "AFK"], "Zambia": ["HG=F", "AFK"], "Mali": ["GC=F", "AFK"], "Burkina Faso": ["GC=F", "AFK"],
    "China": ["MCHI", "CNY=X", "^HSI", "HG=F"], "Taiwan": ["EWT", "TWD=X", "TSM", "SOXX"], "Japan": ["EWJ", "JPY=X", "^N225"], "South Korea": ["EWY", "KRW=X"],
    "North Korea": ["EWY", "KRW=X", "JPY=X"], "Mongolia": ["MNT=X", "HG=F", "CNY=X"], "India": ["INDA", "INR=X", "^NSEI"], "Pakistan": ["PKR=X", "INDA"],
    "Bangladesh": ["BDT=X", "AAXJ"], "Sri Lanka": ["LKR=X", "AAXJ"], "Indonesia": ["EIDO", "IDR=X"], "Malaysia": ["EWM", "MYR=X"], "Thailand": ["THD", "THB=X"],
    "Philippines": ["EPHE", "PHP=X"], "Vietnam": ["VNM", "VND=X", "KC=F"], "Myanmar": ["THB=X", "AAXJ"], "Australia": ["EWA", "AUDUSD=X", "^AXJO"],
    "New Zealand": ["ENZL", "NZDUSD=X"], "Kazakhstan": ["KZT=X", "BZ=F", "URA"], "Azerbaijan": ["BZ=F", "NG=F"], "Armenia": ["AMD=X"], "Georgia": ["GEL=X"],
    "Afghanistan": ["GC=F", "^VIX"], "Serbia": ["RSD=X", "VGK"], "Cuba": ["^VIX"], "Haiti": ["^VIX"], "Panama": ["ZIM", "ZC=F"], "Greenland": ["DKK=X", "URA"],
}
GEO_CCY = {"Bolivia": "BOB", "Paraguay": "PYG", "Uruguay": "UYU", "Guatemala": "GTQ", "Honduras": "HNL", "Nicaragua": "NIO", "Costa Rica": "CRC", "Dominican Rep.": "DOP",
           "Jamaica": "JMD", "Iceland": "ISK", "Bulgaria": "BGN", "Croatia": "EUR", "Slovenia": "EUR", "Slovakia": "EUR", "Lithuania": "EUR", "Latvia": "EUR", "Estonia": "EUR",
           "Portugal": "EUR", "Luxembourg": "EUR", "Cyprus": "EUR", "Moldova": "MDL", "Albania": "ALL", "Bosnia and Herz.": "BAM", "Macedonia": "MKD", "Uzbekistan": "UZS",
           "Kyrgyzstan": "KGS", "Tajikistan": "TJS", "Turkmenistan": "TMT", "Nepal": "NPR", "Cambodia": "KHR", "Laos": "LAK", "Papua New Guinea": "PGK", "Fiji": "FJD",
           "Tunisia": "TND", "Sudan": "SDG", "Uganda": "UGX", "Tanzania": "TZS", "Rwanda": "RWF", "Mozambique": "MZN", "Madagascar": "MGA", "Botswana": "BWP", "Namibia": "NAD",
           "Zimbabwe": "ZWL", "Malawi": "MWK", "Senegal": "XOF", "Cameroon": "XAF", "Gabon": "XAF", "Oman": "OMR", "Jordan": "JOD", "Bahrain": "BHD", "Somalia": "SOS",
           "Ecuador": None, "El Salvador": None, "Puerto Rico": None, "Timor-Leste": None}
GEO_REGION_ETF = [({"Mexico", "Brazil", "Argentina", "Chile", "Peru", "Colombia", "Venezuela", "Ecuador", "Bolivia", "Paraguay", "Uruguay", "Guatemala", "Honduras", "Nicaragua", "El Salvador",
                     "Costa Rica", "Panama", "Cuba", "Haiti", "Dominican Rep.", "Jamaica", "Guyana", "Suriname", "Puerto Rico", "Trinidad and Tobago", "Belize", "Bahamas"}, "ILF"),
                  ({"Saudi Arabia", "United Arab Emirates", "Qatar", "Kuwait", "Oman", "Yemen", "Iraq", "Iran", "Syria", "Lebanon", "Jordan", "Israel", "Palestine"}, "BZ=F"),
                  ({"Russia", "Ukraine", "Belarus", "Moldova", "Kazakhstan", "Uzbekistan", "Kyrgyzstan", "Tajikistan", "Turkmenistan", "Azerbaijan", "Armenia", "Georgia"}, "EEM")]
_AFRICA = {"Egypt", "Libya", "Algeria", "Tunisia", "Morocco", "W. Sahara", "Mauritania", "Mali", "Niger", "Chad", "Sudan", "S. Sudan", "Ethiopia", "Eritrea", "Djibouti", "Somalia", "Somaliland",
           "Kenya", "Uganda", "Rwanda", "Burundi", "Tanzania", "Dem. Rep. Congo", "Congo", "Gabon", "Eq. Guinea", "Cameroon", "Central African Rep.", "Nigeria", "Benin", "Togo", "Ghana",
           "Côte d'Ivoire", "Liberia", "Sierra Leone", "Guinea", "Guinea-Bissau", "Senegal", "Gambia", "Burkina Faso", "Angola", "Zambia", "Malawi", "Mozambique", "Zimbabwe", "Botswana",
           "Namibia", "South Africa", "Lesotho", "eSwatini", "Madagascar"}
_ASIA = {"Nepal", "Bhutan", "Bangladesh", "Sri Lanka", "Myanmar", "Laos", "Cambodia", "Vietnam", "Thailand", "Malaysia", "Indonesia", "Philippines", "Papua New Guinea", "Timor-Leste",
         "Brunei", "Afghanistan", "Pakistan", "Mongolia", "North Korea"}


def geo_assets_for(name: str) -> list[str]:
    a = list(GEO_COUNTRY_ASSETS.get(name, []))
    if name in GEO_SPOTS:
        a = list(GEO_ASSETS.get(name, []))
    ccy = GEO_CCY.get(name, "")
    if ccy and not any(x.endswith("=X") for x in a):
        a.append("EURUSD=X" if ccy == "EUR" else f"{ccy}=X")
    for members, etf in GEO_REGION_ETF:
        if name in members:
            a.append(etf)
    if name in _AFRICA:
        a.append("AFK")
    if name in _ASIA:
        a.append("AAXJ")
    if not a:
        a = ["VGK", "EURUSD=X"] if ccy == "EUR" else ["EEM", "^VIX"]
    a += ["GC=F", "^VIX"]                                   # global risk gauges, always shown last
    return list(dict.fromkeys(a))[:6]


def _riskoff_sign(sym: str) -> int:
    """Which way a price usually moves when this country's news is bad (risk-off)."""
    if sym in ("JPY=X", "CHF=X", "^TNX", "HG=F"):            # yen and franc strengthen (USD/JPY falls), yields and copper fall
        return -1
    if sym in ("GC=F", "^VIX", "ITA", "DX-Y.NYB", "SI=F") or sym.endswith("=F"):
        return 1                                             # gold, VIX, defense, dollar, supply-shock commodities rise
    if sym.endswith("=X"):
        return -1 if sym[:3] in ("EUR", "GBP", "AUD", "NZD") else 1   # local currency weakens
    return -1                                                # equities fall


def _rank_corr(a: list, b: list) -> float | None:
    if len(a) < 8:
        return None
    ra, rb = pd.Series(a).rank(), pd.Series(b).rank()
    if ra.std() == 0 or rb.std() == 0:
        return None
    return float(np.corrcoef(ra, rb)[0, 1])


def get_geo_reaction(name: str, region: str | None = None) -> dict:
    """30 days of a country's headlines against the price moves of the markets linked to it."""
    is_spot = name in GEO_SPOTS
    label = GEO_SPOTS[name][0] if is_spot else name
    q = " OR ".join(f'"{x.lstrip("=")}"' for x in GEO_SPOTS[name][3][:3]) if is_spot else (GEO_SEARCH.get(name) or f'"{name}"')
    items = google_news(f"({q}) when:30d", 100)
    now = time.time() * 1000
    heads = []
    for it in items:
        tag = geo_tag(it["title"])
        w = sorted((GEO_THEMES[t][1] for t in tag["themes"]), reverse=True)
        base_s = (w[0] + 0.35 * sum(w[1:])) if w else 0.6
        sev = base_s * (1.5 if tag["esc"] else 0.7 if tag["deesc"] else 1.0)
        heads.append({"title": it["title"], "url": it["url"], "site": it.get("site"), "ts": it.get("ts"), "sev": round(sev, 3), **tag})
    heads = [h for h in heads if h["ts"]]
    # risk from the last few days (same scale as the world map) and a daily news-intensity series
    recent = sum(h["sev"] * math.exp(-max(0, (now - h["ts"]) / 3.6e6) / 36) for h in heads)
    risk = 100 * (1 - math.exp(-recent / 5))
    days = {}
    for h in heads:
        d = datetime.fromtimestamp(h["ts"] / 1000, tz=timezone.utc).date().isoformat()
        e = days.setdefault(d, {"n": 0, "sev": 0.0, "esc": 0, "deesc": 0})
        e["n"] += 1
        e["sev"] += h["sev"]
        e["esc"] += h["esc"]
        e["deesc"] += h["deesc"]
    today = datetime.now(timezone.utc).date()
    series = [[(today - timedelta(days=k)).isoformat(), days.get((today - timedelta(days=k)).isoformat(), {"n": 0, "sev": 0.0, "esc": 0, "deesc": 0})] for k in range(29, -1, -1)]
    themes = defaultdict(int)
    for h in heads:
        for t in h["themes"]:
            themes[t] += 1
    assets = list(dict.fromkeys(geo_assets_for(name)[:-2] + GEO_REGION_ASSETS.get(region or "", []) + ["GC=F", "^VIX"]))[:6]
    quotes = get_quotes(assets)
    out_assets = []
    hot_cut = max(2.0, float(np.percentile([d[1]["sev"] for d in series], 75))) if series else 2.0
    top_heads = sorted(heads, key=lambda h: -h["sev"])[:30]
    for k, sym in enumerate(assets):
        try:
            daily = get_history(sym, "1D")
        except Exception:
            daily = []
        if not daily or len(daily) < 25:
            out_assets.append({"sym": sym, "ok": False})
            continue
        c = pd.Series([b[4] for b in daily], index=pd.to_datetime([b[0] for b in daily], unit="ms").date).groupby(level=0).last()
        r = c.pct_change().dropna()
        vol20 = float(r.tail(60).std())
        qt = quotes.get(sym) or {}
        today_r = qt.get("chgPct")
        aligned = [(d, e) for d, e in series if pd.Timestamp(d).date() in r.index]
        rs = [float(r[pd.Timestamp(d).date()]) for d, _ in aligned]
        sev = [e["sev"] for _, e in aligned]
        hot = [x for x, s in zip(rs, sev) if s >= hot_cut]
        calm = [x for x, s in zip(rs, sev) if s < hot_cut]
        sign = _riskoff_sign(sym)
        tone = [e["esc"] - e["deesc"] for _, e in aligned]
        a = {"sym": sym, "ok": True, "last": qt.get("last") or float(c.iloc[-1]), "today": today_r, "z": (today_r / vol20) if (today_r is not None and vol20) else None,
             "w1": float(c.iloc[-1] / c.iloc[-6] - 1) if len(c) > 6 else None, "m1": float(c.iloc[-1] / c.iloc[-22] - 1) if len(c) > 22 else None, "vol": vol20 * math.sqrt(252),
             "hotAbs": float(np.mean(np.abs(hot))) if hot else None, "calmAbs": float(np.mean(np.abs(calm))) if calm else None, "hotMean": float(np.mean(hot)) if hot else None,
             "nHot": len(hot), "corrAbs": _rank_corr(sev, [abs(x) for x in rs]), "corrTone": _rank_corr(tone, [x * sign for x in rs]), "riskoff": sign,
             "path": [[d, float(c[pd.Timestamp(d).date()])] for d, _ in series if pd.Timestamp(d).date() in c.index]}
        # reaction after each important headline: move over the next ~4 trading hours (hourly bars), else to the next daily close
        if k < 3:
            try:
                hb = get_history(sym, "1H")
            except Exception:
                hb = []
            ht = np.array([b[0] for b in hb], dtype=float) if hb else np.array([])
            hc = np.array([b[4] for b in hb], dtype=float) if hb else np.array([])
            moves = []
            typ = float(np.median(np.abs(hc[4:] / hc[:-4] - 1))) if len(hc) > 40 else None
            for h in top_heads:
                if not len(ht):
                    break
                j = int(np.searchsorted(ht, h["ts"]))
                if j <= 0 or j >= len(ht):
                    continue
                before, after = hc[j - 1], hc[min(len(hc) - 1, j + 3)]
                if not (before and after) or ht[min(len(hc) - 1, j + 3)] - h["ts"] > 4 * 86400e3:
                    continue
                mv = after / before - 1
                moves.append({"ts": h["ts"], "mv": mv, "norm": (abs(mv) / typ) if typ else None, "with": (np.sign(mv) == sign) if h["esc"] else None})
                h.setdefault("react", {})[sym] = round(mv, 6)
            if moves:
                nm = [m["norm"] for m in moves if m["norm"] is not None]
                wv = [m["with"] for m in moves if m["with"] is not None]
                a.update({"sens": float(np.mean(nm)) if nm else None, "nReact": len(moves), "riskoffHit": (sum(wv) / len(wv)) if wv else None, "nEsc": len(wv), "typ4h": typ})
        out_assets.append(a)
    # verdict on the primary market
    prim = next((x for x in out_assets if x.get("ok")), None)
    return _json_safe({"key": name, "name": label, "isSpot": is_spot, "query": q, "risk": round(risk, 1), "n": len(heads), "n7": sum(1 for h in heads if now - h["ts"] < 7 * 86400e3),
                       "esc": sum(h["esc"] for h in heads), "deesc": sum(h["deesc"] for h in heads), "themes": dict(themes), "series": series, "hotCut": hot_cut,
                       "headlines": sorted(heads, key=lambda h: -h["ts"])[:60], "assets": out_assets, "primary": prim["sym"] if prim else None, "asof": int(now)})



@app.get("/api/geo/reaction")
def api_geo_reaction(name: str = Query(..., min_length=2, max_length=48), region: str = ""):
    if not (GEO_NAME_RE.match(name) or name in GEO_SPOTS):
        raise HTTPException(400, "Unknown country name.")
    reg = region if region in GEO_REGION_ASSETS else None
    return guard(lambda: cached(f"georx:{name}:{reg}", 900, lambda: get_geo_reaction(name, reg), keep_empty_for=180))


@app.get("/api/perf")
def api_perf(symbols: str):
    syms = syms_ok(symbols, 80)
    if not syms:
        raise HTTPException(400, "No valid symbols.")
    return {"perf": guard(lambda: get_perf(syms))}


@app.get("/api/earnings")
def api_earnings():
    return guard(get_earnings)


@app.get("/api/geo")
def api_geo():
    return guard(lambda: cached("geo", 600, get_geo, keep_empty_for=120))


# =============================================================================
# FA: full financial statements · EVENTS: event studies · CTRY: World Bank country data
# HDS / DVD: holders, insiders, dividends and splits
# =============================================================================
# (key, label, Yahoo row names in order of preference, kind)  kind: sum = money flow/stock · ps = per share · sh = share count
STATEMENT_LINES = {
    "income": [
        ("rev", "Total revenue", ["Total Revenue", "Operating Revenue"], "sum"),
        ("cogs", "Cost of revenue", ["Cost Of Revenue", "Reconciled Cost Of Revenue"], "sum"),
        ("gp", "Gross profit", ["Gross Profit"], "sum"),
        ("rd", "Research & development", ["Research And Development"], "sum"),
        ("sga", "Selling, general & administrative", ["Selling General And Administration"], "sum"),
        ("opex", "Total operating expenses", ["Operating Expense", "Total Expenses"], "sum"),
        ("op", "Operating income", ["Operating Income", "Total Operating Income As Reported"], "sum"),
        ("intinc", "Interest income", ["Interest Income", "Interest Income Non Operating"], "sum"),
        ("intexp", "Interest expense", ["Interest Expense", "Interest Expense Non Operating"], "sum"),
        ("othinc", "Other income (expense)", ["Other Income Expense", "Other Non Operating Income Expenses"], "sum"),
        ("pretax", "Pre-tax income", ["Pretax Income"], "sum"),
        ("tax", "Income tax", ["Tax Provision"], "sum"),
        ("ni", "Net income", ["Net Income Common Stockholders", "Net Income"], "sum"),
        ("ebit", "EBIT", ["EBIT"], "sum"),
        ("ebitda", "EBITDA", ["EBITDA", "Normalized EBITDA"], "sum"),
        ("da", "Depreciation & amortization", ["Reconciled Depreciation", "Depreciation And Amortization In Income Statement"], "sum"),
        ("epsd", "Diluted EPS", ["Diluted EPS"], "ps"),
        ("epsb", "Basic EPS", ["Basic EPS"], "ps"),
        ("shd", "Diluted shares", ["Diluted Average Shares"], "sh"),
    ],
    "balance": [
        ("cash", "Cash & equivalents", ["Cash And Cash Equivalents"], "sum"),
        ("cashsti", "Cash & short-term investments", ["Cash Cash Equivalents And Short Term Investments"], "sum"),
        ("ar", "Receivables", ["Receivables", "Accounts Receivable"], "sum"),
        ("inv", "Inventory", ["Inventory"], "sum"),
        ("tca", "Total current assets", ["Current Assets", "Total Current Assets"], "sum"),
        ("ppe", "Net property, plant & equipment", ["Net PPE"], "sum"),
        ("gw", "Goodwill", ["Goodwill"], "sum"),
        ("intang", "Other intangible assets", ["Other Intangible Assets"], "sum"),
        ("tnca", "Total non-current assets", ["Total Non Current Assets"], "sum"),
        ("ta", "Total assets", ["Total Assets"], "sum"),
        ("ap", "Accounts payable", ["Accounts Payable", "Payables"], "sum"),
        ("std", "Short-term debt", ["Current Debt And Capital Lease Obligation", "Current Debt"], "sum"),
        ("tcl", "Total current liabilities", ["Current Liabilities", "Total Current Liabilities"], "sum"),
        ("ltd", "Long-term debt", ["Long Term Debt And Capital Lease Obligation", "Long Term Debt"], "sum"),
        ("tdebt", "Total debt", ["Total Debt"], "sum"),
        ("netdebt", "Net debt", ["Net Debt"], "sum"),
        ("tl", "Total liabilities", ["Total Liabilities Net Minority Interest"], "sum"),
        ("re", "Retained earnings", ["Retained Earnings"], "sum"),
        ("eq", "Shareholders' equity", ["Stockholders Equity", "Common Stock Equity", "Total Equity Gross Minority Interest"], "sum"),
        ("wc", "Working capital", ["Working Capital"], "sum"),
        ("ic", "Invested capital", ["Invested Capital"], "sum"),
        ("shs", "Shares outstanding", ["Ordinary Shares Number", "Share Issued"], "sh"),
    ],
    "cashflow": [
        ("ocf", "Operating cash flow", ["Operating Cash Flow", "Cash Flow From Continuing Operating Activities"], "sum"),
        ("nicf", "Net income (cash-flow statement)", ["Net Income From Continuing Operations", "Net Income"], "sum"),
        ("dacf", "Depreciation & amortization", ["Depreciation And Amortization", "Depreciation Amortization Depletion"], "sum"),
        ("sbc", "Stock-based compensation", ["Stock Based Compensation"], "sum"),
        ("dwc", "Change in working capital", ["Change In Working Capital"], "sum"),
        ("icf", "Investing cash flow", ["Investing Cash Flow", "Cash Flow From Continuing Investing Activities"], "sum"),
        ("capex", "Capital expenditure", ["Capital Expenditure", "Purchase Of PPE"], "sum"),
        ("fincf", "Financing cash flow", ["Financing Cash Flow", "Cash Flow From Continuing Financing Activities"], "sum"),
        ("buyback", "Share repurchases", ["Repurchase Of Capital Stock", "Common Stock Payments"], "sum"),
        ("div", "Dividends paid", ["Cash Dividends Paid", "Common Stock Dividend Paid"], "sum"),
        ("debtiss", "Debt issued", ["Issuance Of Debt", "Long Term Debt Issuance"], "sum"),
        ("debtrep", "Debt repaid", ["Repayment Of Debt", "Long Term Debt Payments"], "sum"),
        ("fcf", "Free cash flow", ["Free Cash Flow"], "sum"),
        ("endcash", "Cash at end of period", ["End Cash Position"], "sum"),
    ],
}
_STMT_ATTR = {"annual": ("financials", "balance_sheet", "cashflow"), "quarterly": ("quarterly_financials", "quarterly_balance_sheet", "quarterly_cashflow")}


def _statement_rows(df, spec, cols):
    rows = []
    for key, label, names, kind in spec:
        s = _row(df, *names)
        if s is None:
            continue
        vals = [fnum(s[c], 4) if c in s.index else None for c in cols]
        if any(v is not None for v in vals):
            rows.append({"key": key, "label": label, "kind": kind, "values": vals})
    return rows


def get_statements(sym: str, freq: str) -> dict:
    def load():
        t = yf.Ticker(sym)
        attrs = _STMT_ATTR[freq]
        frames = {}
        for name, attr in zip(("income", "balance", "cashflow"), attrs):
            try:
                frames[name] = getattr(t, attr)
            except Exception as exc:
                log.info("statements %s %s failed: %s", sym, attr, exc)
                frames[name] = None
        base = frames["income"] if frames["income"] is not None and not frames["income"].empty else next((f for f in frames.values() if f is not None and not f.empty), None)
        if base is None:
            return {}
        allcols = sorted({pd.Timestamp(c) for f in frames.values() if f is not None and not f.empty for c in f.columns})
        cols = allcols[-8:] if freq == "quarterly" else allcols[-6:]
        out = {"symbol": sym, "freq": freq, "periods": [str(c.date()) for c in cols], "statements": {}, "source": "Yahoo Finance (company filings)"}
        for name, spec in STATEMENT_LINES.items():
            df = frames[name]
            out["statements"][name] = _statement_rows(df, spec, cols) if df is not None and not df.empty else []
        if not any(out["statements"].values()):
            return {}
        info = get_info(sym)
        out["currency"] = info.get("currency") or "USD"
        out["name"] = info.get("longName") or info.get("shortName") or sym
        if freq == "quarterly" and len(cols) >= 4:     # trailing twelve months: the last four quarters of every flow line
            ttm = {}
            for name in ("income", "cashflow"):
                for r in out["statements"][name]:
                    last4 = r["values"][-4:]
                    if r["kind"] == "sh":
                        ttm[r["key"]] = last4[-1]
                    elif r["key"] != "endcash" and all(v is not None for v in last4):
                        ttm[r["key"]] = round(sum(last4), 4)
                    elif r["key"] == "endcash":
                        ttm[r["key"]] = last4[-1]
            out["ttm"] = ttm
        return out
    return cached(f"stmt:{sym}:{freq}", 12 * 3600, load, persist=True, keep_empty_for=300)


@app.get("/api/statements")
def api_statements(symbol: str, freq: str = "annual"):
    s = sym_ok(symbol)
    if freq not in _STMT_ATTR:
        raise HTTPException(400, "freq must be annual or quarterly.")
    r = guard(lambda: get_statements(s, freq))
    if not r:
        raise HTTPException(404, f"No {freq} financial statements for {s}. Statements exist for operating companies (e.g. AAPL, MSFT, KO), not for indices, currencies or most funds.")
    return r


# ---- event studies: how markets moved around dated events (all events in one call; each price history is loaded once)
STUDY_LEVEL = {"^VIX", "^TNX", "^IRX", "^FVX", "^TYX"}       # moves in points / percentage points rather than %
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _daily_closes(sym: str):
    """(dates as YYYYMMDD ints, closes) over the whole available history, or None."""
    def load():
        df = yf.Ticker(sym).history(period="max", interval="1d", auto_adjust=True)
        if df is None or df.empty or "Close" not in df:
            return None
        c = df["Close"].dropna()
        c = c[c > 0]
        if c.empty:
            return None
        idx = pd.DatetimeIndex(c.index)
        if idx.tz is not None:
            idx = idx.tz_localize(None)
        vals = [float(x) for x in c.values]
        if sym in STUDY_LEVEL and sym != "^VIX" and max(vals) > 30:      # Yahoo quotes some yield indices as yield x 10
            vals = [v / 10 for v in vals]
        return ([int(d.strftime("%Y%m%d")) for d in idx], vals)
    return cached(f"dclose:{sym}", 24 * 3600, load, keep_empty_for=600)


def study_event(series, iso: str, pre: int, post: int, level: bool) -> dict | None:
    """Path of one series around a date. Base = last close before the event date; offset 0 = first close on or after it."""
    dates, vals = series
    key = int(iso.replace("-", ""))
    import bisect
    i0 = bisect.bisect_left(dates, key)
    if i0 < 1 or i0 >= len(dates):
        return None
    if dates[i0] - key > 8:                                   # next trading day is far away: no data at the time
        return None
    base = vals[i0 - 1]
    lo, hi = max(0, i0 - pre), min(len(vals) - 1, i0 + post)
    path = []
    for i in range(lo, hi + 1):
        v = vals[i]
        path.append(round(v - base, 4) if level else round((v / base - 1) * 100, 3))
    off = lo - i0
    first = off
    out = {"base": round(base, 4), "date0": f"{dates[i0] // 10000:04d}-{dates[i0] // 100 % 100:02d}-{dates[i0] % 100:02d}", "start": first, "path": path, "level": level}
    after = path[-(hi - i0 + 1):] if hi >= i0 else []
    if after:
        k = min(range(len(after)), key=lambda j: after[j]) if not level else max(range(len(after)), key=lambda j: abs(after[j]))
        out["extreme"] = {"v": after[k], "day": k}
    return out


@app.get("/api/events/study")
def api_events_study(symbols: str = Query(...), dates: str = Query(...), pre: int = 10, post: int = 63):
    syms = syms_ok(symbols, 14)
    ds = [d for d in dict.fromkeys(x.strip() for x in dates.split(",")) if DATE_RE.match(d)][:70]
    if not syms or not ds:
        raise HTTPException(400, "Give symbols and ISO dates (YYYY-MM-DD).")
    pre, post = max(0, min(pre, 30)), max(5, min(post, 130))
    futs = {s: POOL.submit(_daily_closes, s) for s in syms}
    series = {}
    for s, f in futs.items():
        try:
            series[s] = f.result(timeout=60)
        except Exception as exc:
            log.info("event study %s failed: %s", s, exc)
            series[s] = None
    if not any(series.values()):
        raise HTTPException(502, "Yahoo Finance returned no price history for the event study. Try again in a minute.")
    res = {d: {s: (study_event(series[s], d, pre, post, s in STUDY_LEVEL) if series.get(s) else None) for s in syms} for d in ds}
    return {"pre": pre, "post": post, "symbols": syms, "results": res, "first": {s: (f"{series[s][0][0] // 10000}-{series[s][0][0] // 100 % 100:02d}" if series.get(s) else None) for s in syms}}


# ---- CTRY: country macro profile from the World Bank (free, no key)
WB_INDICATORS = [
    ("NY.GDP.MKTP.CD", "GDP", "usd", "Output"), ("NY.GDP.MKTP.KD.ZG", "GDP growth", "pct", "Output"), ("NY.GDP.PCAP.CD", "GDP per capita", "usd", "Output"),
    ("SP.POP.TOTL", "Population", "num", "Output"), ("NV.IND.TOTL.ZS", "Industry, % of GDP", "pct", "Output"),
    ("FP.CPI.TOTL.ZG", "Inflation (CPI)", "pct", "Prices & labour"), ("SL.UEM.TOTL.ZS", "Unemployment", "pct", "Prices & labour"), ("FR.INR.RINR", "Real interest rate", "pct", "Prices & labour"),
    ("GC.DOD.TOTL.GD.ZS", "Central-government debt, % of GDP", "pct", "Public finance"), ("GC.BAL.CASH.GD.ZS", "Budget balance, % of GDP", "pct", "Public finance"),
    ("MS.MIL.XPND.GD.ZS", "Military spending, % of GDP", "pct", "Public finance"),
    ("BN.CAB.XOKA.GD.ZS", "Current account, % of GDP", "pct", "External"), ("FI.RES.TOTL.CD", "Reserves incl. gold", "usd", "External"), ("DT.DOD.DECT.GN.ZS", "External debt, % of GNI", "pct", "External"),
    ("BX.KLT.DINV.WD.GD.ZS", "FDI inflows, % of GDP", "pct", "External"),
    ("NE.TRD.GNFS.ZS", "Trade, % of GDP", "pct", "Trade & commodities"), ("NE.EXP.GNFS.ZS", "Exports, % of GDP", "pct", "Trade & commodities"), ("NE.IMP.GNFS.ZS", "Imports, % of GDP", "pct", "Trade & commodities"),
    ("TX.VAL.FUEL.ZS.UN", "Fuel exports, % of goods exports", "pct", "Trade & commodities"), ("TX.VAL.MMTL.ZS.UN", "Ores & metals exports, % of goods exports", "pct", "Trade & commodities"),
    ("TX.VAL.FOOD.ZS.UN", "Food exports, % of goods exports", "pct", "Trade & commodities"), ("TM.VAL.FUEL.ZS.UN", "Fuel imports, % of goods imports", "pct", "Trade & commodities"),
    ("EG.IMP.CONS.ZS", "Net energy imports, % of energy use", "pct", "Trade & commodities"),
]
WB_CODE_RE = re.compile(r"^[A-Za-z]{2,3}$")


def wb_parse(payload) -> tuple[list, dict]:
    """World Bank v2 JSON -> ([(year, value), ...] oldest first, {'name', 'iso'}). Raises SourceError on an API error message."""
    if not isinstance(payload, list) or not payload:
        raise SourceError("The World Bank returned an unexpected answer.")
    head = payload[0] if isinstance(payload[0], dict) else {}
    if head.get("message"):
        msg = head["message"][0].get("value") if isinstance(head["message"], list) and head["message"] else "error"
        raise SourceError(f"World Bank: {msg}")
    rows = payload[1] if len(payload) > 1 and isinstance(payload[1], list) else []
    series, meta = [], {}
    for r in rows:
        if not meta and r.get("country"):
            meta = {"name": r["country"].get("value"), "iso": r.get("countryiso3code") or None}
        try:
            y, v = int(r["date"]), r.get("value")
        except Exception:
            continue
        if v is not None and math.isfinite(float(v)):
            series.append((y, float(v)))
    series.sort()
    return series, meta


def get_country(code: str) -> dict:
    code = code.upper()

    def one(ind):
        r = http_get(f"https://api.worldbank.org/v2/country/{code}/indicator/{ind}", params={"format": "json", "per_page": 90, "date": f"1990:{date.today().year}"}, timeout=25, tries=2)
        return wb_parse(r.json())

    def load():
        futs = {ind: POOL.submit(one, ind) for ind, *_ in WB_INDICATORS}
        out, meta, failed = {}, {}, 0
        for ind, label, unit, grp in WB_INDICATORS:
            try:
                series, m = futs[ind].result(timeout=60)
            except SourceError as exc:
                if "not valid" in str(exc).lower() or "invalid" in str(exc).lower():
                    raise SourceError(f"'{code}' is not a World Bank country code. Use a three-letter ISO code such as MNG, USA, CHN, JPN, DEU.")
                failed += 1
                continue
            except Exception as exc:
                log.info("worldbank %s %s failed: %s", code, ind, exc)
                failed += 1
                continue
            meta = meta or m
            if series:
                out[ind] = {"label": label, "unit": unit, "group": grp, "series": [[y, round(v, 4)] for y, v in series[-35:]]}
        if not out:
            return {}
        return {"code": code, "name": meta.get("name") or code, "indicators": out, "failed": failed, "source": "World Bank, World Development Indicators"}
    return cached(f"wb:{code}", 24 * 3600, load, persist=True, keep_empty_for=300)


@app.get("/api/country")
def api_country(code: str):
    if not WB_CODE_RE.match(code or ""):
        raise HTTPException(400, "Give a country code of two or three letters (ISO), e.g. MNG, USA, CHN.")
    r = guard(lambda: get_country(code))
    if not r:
        raise HTTPException(404, f"The World Bank has no data for '{code.upper()}'.")
    return r


# ---- HDS (holders and insiders) and DVD (dividends and splits)
def _clean(v):
    if v is None:
        return None
    if isinstance(v, (pd.Timestamp, datetime, date)):
        try:
            return str(pd.Timestamp(v).date())
        except Exception:
            return None
    if isinstance(v, (np.integer, int)) and not isinstance(v, bool):
        return int(v)
    if isinstance(v, (np.floating, float)):
        f = float(v)
        return f if math.isfinite(f) else None
    try:
        if pd.isna(v):
            return None
    except Exception:
        pass
    return v if isinstance(v, (str, bool)) else str(v)


def _records(df, mapping: dict, limit: int = 60) -> list[dict]:
    if df is None or getattr(df, "empty", True):
        return []
    cols = {str(c).lower().replace(" ", "").replace("_", ""): c for c in df.columns}
    out = []
    for _, row in df.head(limit).iterrows():
        rec = {}
        for outk, names in mapping.items():
            val = None
            for n in names:
                c = cols.get(n.lower().replace(" ", "").replace("_", ""))
                if c is not None:
                    val = row[c]
                    break
            rec[outk] = _clean(val)
        out.append(rec)
    return out


def get_holders(sym: str) -> dict:
    def load():
        t = yf.Ticker(sym)

        def grab(attr):
            try:
                return getattr(t, attr)
            except Exception as exc:
                log.info("holders %s %s failed: %s", sym, attr, exc)
                return None
        inst = _records(grab("institutional_holders"), {"holder": ["Holder"], "shares": ["Shares"], "pct": ["pctHeld", "% Out"], "value": ["Value"], "date": ["Date Reported"], "change": ["pctChange", "% Change"]})
        funds = _records(grab("mutualfund_holders"), {"holder": ["Holder"], "shares": ["Shares"], "pct": ["pctHeld", "% Out"], "value": ["Value"], "date": ["Date Reported"], "change": ["pctChange", "% Change"]})
        tx = _records(grab("insider_transactions"), {"insider": ["Insider"], "position": ["Position"], "text": ["Text", "Transaction"], "shares": ["Shares"], "value": ["Value"], "date": ["Start Date"], "ownership": ["Ownership"]}, 40)
        roster = _records(grab("insider_roster_holders"), {"name": ["Name"], "position": ["Position"], "last": ["Most Recent Transaction"], "date": ["Latest Transaction Date"], "shares": ["Shares Owned Directly"]}, 30)
        major = []
        mh = grab("major_holders")
        if mh is not None and not getattr(mh, "empty", True):
            labels = {"insiderspercentheld": "Held by insiders", "institutionspercentheld": "Held by institutions", "institutionsfloatpercentheld": "Institutions, % of float", "institutionscount": "Number of institutions"}
            for idx, row in mh.iterrows():
                key = str(idx).lower().replace(" ", "")
                val = _clean(row.iloc[0]) if len(row) else None
                major.append({"label": labels.get(key, str(idx)), "value": val, "pct": key.endswith("heldpercent") or "percent" in key})
        if not (inst or funds or tx or roster or major):
            return {}
        return {"symbol": sym, "major": major, "institutions": inst, "funds": funds, "transactions": tx, "roster": roster, "source": "Yahoo Finance (SEC filings: 13F, Form 4)"}
    return cached(f"holders:{sym}", 12 * 3600, load, persist=True, keep_empty_for=300)


def get_dividends(sym: str) -> dict:
    def load():
        t = yf.Ticker(sym)
        out = {"symbol": sym, "dividends": [], "splits": []}
        for key, attr in (("dividends", "dividends"), ("splits", "splits")):
            try:
                s = getattr(t, attr)
            except Exception as exc:
                log.info("dividends %s %s failed: %s", sym, attr, exc)
                continue
            if s is not None and len(s):
                out[key] = [[int(pd.Timestamp(ix).timestamp() * 1000), fnum(v, 6)] for ix, v in s.items() if fnum(v, 6) is not None]
        info = get_info(sym)
        out["info"] = {k: info.get(k) for k in ("dividendRate", "trailingAnnualDividendYield", "payoutRatio", "currency", "currentPrice", "regularMarketPrice", "trailingEps") if info.get(k) is not None}
        out["source"] = "Yahoo Finance"
        return out
    return cached(f"divs:{sym}", 12 * 3600, load, persist=True, keep_empty_for=300)


@app.get("/api/holders")
def api_holders(symbol: str):
    s = sym_ok(symbol)
    r = guard(lambda: get_holders(s))
    if not r:
        raise HTTPException(404, f"No holder data for {s}. Holders are reported for listed companies (e.g. AAPL, JPM), not for indices, FX or crypto.")
    return r


@app.get("/api/dividends")
def api_dividends(symbol: str):
    s = sym_ok(symbol)
    return guard(lambda: get_dividends(s))


# =============================================================================
# FUT: futures term structure (Yahoo contract months) · crypto perpetuals (Binance, Bybit fallback)
# GEO radar: targeted headline searches per GSIM scenario, refreshed every 10 minutes
# =============================================================================
MONTH_CODES = "FGHJKMNQUVXZ"
MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
# root -> (name, Yahoo exchange suffix, listed months (1-12), unit, number of contracts to load)
FUT_ROOTS = {
    "CL": ("WTI crude oil", "NYM", list(range(1, 13)), "USD/bbl", 12), "BZ": ("Brent crude oil", "NYM", list(range(1, 13)), "USD/bbl", 12),
    "NG": ("Henry Hub natural gas", "NYM", list(range(1, 13)), "USD/MMBtu", 12), "RB": ("RBOB gasoline", "NYM", list(range(1, 13)), "USD/gal", 9),
    "HO": ("Heating oil", "NYM", list(range(1, 13)), "USD/gal", 9), "GC": ("Gold", "CMX", [2, 4, 6, 8, 10, 12], "USD/oz", 8),
    "SI": ("Silver", "CMX", [3, 5, 7, 9, 12], "USD/oz", 7), "HG": ("Copper", "CMX", [3, 5, 7, 9, 12], "USD/lb", 7),
    "PL": ("Platinum", "NYM", [1, 4, 7, 10], "USD/oz", 5), "ZC": ("Corn", "CBT", [3, 5, 7, 9, 12], "USc/bu", 8),
    "ZW": ("Wheat", "CBT", [3, 5, 7, 9, 12], "USc/bu", 8), "ZS": ("Soybeans", "CBT", [1, 3, 5, 7, 8, 9, 11], "USc/bu", 8),
    "ES": ("E-mini S&P 500", "CME", [3, 6, 9, 12], "index pts", 5), "NQ": ("E-mini Nasdaq-100", "CME", [3, 6, 9, 12], "index pts", 5),
    "ZN": ("10-year T-note", "CBT", [3, 6, 9, 12], "points", 4), "ZT": ("2-year T-note", "CBT", [3, 6, 9, 12], "points", 3),
    "ZF": ("5-year T-note", "CBT", [3, 6, 9, 12], "points", 3), "ZB": ("30-year T-bond", "CBT", [3, 6, 9, 12], "points", 3),
    "UB": ("Ultra T-bond", "CBT", [3, 6, 9, 12], "points", 3), "ZQ": ("30-day fed funds", "CBT", list(range(1, 13)), "100 − avg rate", 14),
    "6E": ("Euro FX", "CME", [3, 6, 9, 12], "USD per EUR", 4),
    "BTC": ("CME Bitcoin", "CME", list(range(1, 13)), "USD", 6), "ETH": ("CME Ether", "CME", list(range(1, 13)), "USD", 6),
}
FUT_ROOT_RE = re.compile(r"^[A-Z0-9]{1,4}$")


def fut_contracts(root: str, today: date | None = None, n: int | None = None) -> list[dict]:
    """The next n listed contract months for a root, starting with the current month (the front month may already be expiring)."""
    name, ex, months, unit, cnt = FUT_ROOTS[root]
    today = today or date.today()
    y, m, out = today.year, today.month, []
    while len(out) < (n or cnt) and y < today.year + 6:
        if m in months:
            code = f"{MONTH_CODES[m - 1]}{y % 100:02d}"
            out.append({"sym": f"{root}{code}.{ex}", "code": code, "label": f"{MONTH_NAMES[m - 1]} {y}", "mi": y * 12 + (m - 1)})
        m += 1
        if m > 12:
            m, y = 1, y + 1
    return out


def _closes(df, sym: str, n_syms: int):
    """(index of naive Timestamps, list of floats) of positive closes, or None."""
    f = _frame_for(df, sym, n_syms)
    if f.empty or "Close" not in f:
        return None
    cl = f["Close"].dropna()
    cl = cl[cl > 0]
    if cl.empty:
        return None
    idx = pd.DatetimeIndex(cl.index)
    if idx.tz is not None:
        idx = idx.tz_localize(None)
    return idx, [float(x) for x in cl.values]


def _live_contracts(df, cs: list[dict], keep: int, hist: int = 0) -> list[dict]:
    """Contracts that are still trading. A contract is dropped when its last close is more than 8 days old, or more than
    3 days older than the freshest contract of the same market (an expiring front month keeps its last price for a while)."""
    got = []
    for c in cs:
        r = _closes(df, c["sym"], len(cs))
        if r:
            got.append((c, r))
    if not got:
        return []
    newest = max(r[0][-1] for _, r in got).normalize()
    today = pd.Timestamp.today().normalize()
    out = []
    for c, (idx, vals) in got:
        last = idx[-1].normalize()
        if (today - last).days > 8 or (newest - last).days > 3:
            continue
        row = {**c, "price": fnum(vals[-1], 6), "asof": str(last.date())}
        if hist:
            row["hist"] = [[int(t.timestamp() * 1000), fnum(v, 6)] for t, v in zip(idx[-hist:], vals[-hist:])]
        out.append(row)
    return out[:keep]


def get_futures_curve(root: str) -> dict:
    def load():
        cs = fut_contracts(root, n=FUT_ROOTS[root][4] + 2)      # two spare: the front month may have stopped trading
        df = _download([c["sym"] for c in cs], period="3mo", interval="1d")
        out = _live_contracts(df, cs, FUT_ROOTS[root][4], hist=66)
        if len(out) < 2:
            return {}
        name, ex, _, unit, _ = FUT_ROOTS[root]
        return {"root": root, "name": name, "unit": unit, "exchange": ex, "contracts": out, "asof": int(time.time() * 1000),
                "source": "Yahoo Finance contract-month quotes (delayed; daily closes, last 3 months)"}
    return cached(f"futcurve:{root}", 900, load, keep_empty_for=300)


def get_futures_scan() -> dict:
    """Every market at once: the two nearest live contracts (for carry) and a year of the continuous front contract (for trend and volatility)."""
    def load():
        per = {r: fut_contracts(r, n=4) for r in FUT_ROOTS}
        all_cs = [c for cs in per.values() for c in cs]
        dfc = _download([c["sym"] for c in all_cs], period="10d", interval="1d")
        cont = [f"{r}=F" for r in FUT_ROOTS]
        dfg = _download(cont, period="1y", interval="1d")
        rows, missing = [], []
        for r, cs in per.items():
            live = []
            for c in cs:        # reuse the batch frame: look each contract up by its own symbol
                rr = _closes(dfc, c["sym"], len(all_cs))
                if rr:
                    live.append((c, rr))
            if live:
                newest = max(x[1][0][-1] for x in live).normalize()
                live = [(c, rr) for c, rr in live if (newest - rr[0][-1].normalize()).days <= 3 and (pd.Timestamp.today().normalize() - rr[0][-1].normalize()).days <= 8]
            g = _closes(dfg, f"{r}=F", len(cont))
            if len(live) < 2 and not g:
                missing.append(r)
                continue
            name, ex, _, unit, _ = FUT_ROOTS[r]
            row = {"root": r, "name": name, "unit": unit, "exchange": ex}
            if len(live) >= 2:
                (c1, r1), (c2, r2) = live[0], live[1]
                row.update(front={"sym": c1["sym"], "label": c1["label"], "price": fnum(r1[1][-1], 6)}, next={"sym": c2["sym"], "label": c2["label"], "price": fnum(r2[1][-1], 6)}, months=c2["mi"] - c1["mi"])
            if g:
                row["cont"] = [[int(t.timestamp() * 1000), fnum(v, 6)] for t, v in zip(g[0], g[1])]
            rows.append(row)
        if not rows:
            return {}
        return {"asof": int(time.time() * 1000), "markets": rows, "missing": missing,
                "source": "Yahoo Finance: nearest two contract months (carry) and the continuous front contract, 1 year daily (trend, volatility)"}
    return cached("futscan", 3600, load, keep_empty_for=300)


@app.get("/api/futures/scan")
def api_futures_scan():
    j = guard(get_futures_scan)
    if not j:
        raise HTTPException(502, "Yahoo Finance returned no futures prices. Try again in a few minutes.")
    return j


# ---- COT: CFTC Commitments of Traders, legacy futures-only report (weekly, positions as of Tuesday, published Friday)
CFTC_CODES = {"CL": "067651", "BZ": "06765T", "NG": "023651", "RB": "111659", "HO": "022651", "GC": "088691", "SI": "084691", "HG": "085692", "PL": "076651",
              "ZC": "002602", "ZW": "001602", "ZS": "005602", "ES": "13874A", "NQ": "209742", "ZN": "043602", "ZT": "042601", "ZF": "044601", "ZB": "020601", "UB": "020604", "ZQ": "045601", "6E": "099741", "BTC": "133741", "ETH": "146021"}
CFTC_URL = "https://publicreporting.cftc.gov/resource/6dca-aqww.json"


def _cot_num(r: dict, *names):
    for n in names:
        if r.get(n) not in (None, ""):
            try:
                return float(r[n])
            except (TypeError, ValueError):
                pass
    return None


def cot_parse(rows) -> list[dict]:
    out = []
    for r in rows if isinstance(rows, list) else []:
        d = str(r.get("report_date_as_yyyy_mm_dd") or "")[:10]
        if not DATE_RE.match(d):
            continue
        row = {"date": d, "oi": _cot_num(r, "open_interest_all"),
               "ncLong": _cot_num(r, "noncomm_positions_long_all"), "ncShort": _cot_num(r, "noncomm_positions_short_all"),
               "ncSpread": _cot_num(r, "noncomm_postions_spread_all", "noncomm_positions_spread_all"),
               "cLong": _cot_num(r, "comm_positions_long_all"), "cShort": _cot_num(r, "comm_positions_short_all"),
               "nrLong": _cot_num(r, "nonrept_positions_long_all"), "nrShort": _cot_num(r, "nonrept_positions_short_all")}
        if row["oi"] and row["ncLong"] is not None and row["ncShort"] is not None:
            out.append(row)
    out.sort(key=lambda x: x["date"])
    dedup = {}
    for x in out:
        dedup[x["date"]] = x
    return list(dedup.values())


def get_cot(root: str) -> dict:
    code = CFTC_CODES[root]

    def load():
        r = http_get(CFTC_URL, params={"$where": f"cftc_contract_market_code='{code}'", "$order": "report_date_as_yyyy_mm_dd DESC", "$limit": 170}, timeout=25, tries=2)
        raw = r.json()
        rows = cot_parse(raw)
        if not rows:
            return {}
        name = next((x.get("market_and_exchange_names") for x in raw if isinstance(x, dict) and x.get("market_and_exchange_names")), None)
        return {"root": root, "code": code, "market": name or FUT_ROOTS[root][0], "rows": rows, "asof": int(time.time() * 1000),
                "source": "CFTC Commitments of Traders, legacy futures-only report (positions as of each Tuesday)"}
    return cached(f"cot:{root}", 6 * 3600, load, persist=True, keep_empty_for=600)


@app.get("/api/futures/cot")
def api_futures_cot(root: str):
    r = (root or "").strip().upper()
    if r not in CFTC_CODES:
        raise HTTPException(400, "No CFTC code for this market. Choose one of: " + ", ".join(CFTC_CODES))
    j = guard(lambda: get_cot(r))
    if not j:
        raise HTTPException(404, f"The CFTC returned no Commitments of Traders rows for {r} (code {CFTC_CODES[r]}).")
    return j


@app.get("/api/futures/roots")
def api_futures_roots():
    return {"roots": [{"root": k, "name": v[0], "unit": v[3], "exchange": v[1]} for k, v in FUT_ROOTS.items()]}


@app.get("/api/futures/curve")
def api_futures_curve(root: str):
    r = (root or "").strip().upper()
    if r not in FUT_ROOTS:
        raise HTTPException(400, "Unknown futures root. Choose one of: " + ", ".join(FUT_ROOTS))
    j = guard(lambda: get_futures_curve(r))
    if not j:
        raise HTTPException(404, f"Yahoo Finance returned fewer than two {r} contract months. Try again later, or another market.")
    return j


def _jget(url: str, params: dict | None = None, timeout: float = 8):
    r = requests.get(url, params=params, headers=UA, timeout=timeout)
    if r.status_code in (403, 451):
        raise SourceError(f"{url.split('/')[2]} refused this server (HTTP {r.status_code}); exchanges block some hosting regions.")
    r.raise_for_status()
    return r.json()


def _binance_derivs(coin: str) -> dict:
    s, F, D = coin + "USDT", "https://fapi.binance.com", "https://dapi.binance.com"
    pi = _jget(f"{F}/fapi/v1/premiumIndex", {"symbol": s})
    fh = _jget(f"{F}/fapi/v1/fundingRate", {"symbol": s, "limit": 90})
    oi = _jget(f"{F}/fapi/v1/openInterest", {"symbol": s})
    out = {"mark": float(pi["markPrice"]), "index": float(pi["indexPrice"]), "funding": float(pi["lastFundingRate"]), "nextFunding": pi.get("nextFundingTime"),
           "fundingHist": [[int(x["fundingTime"]), float(x["fundingRate"])] for x in fh], "oi": float(oi["openInterest"]), "source": "Binance USDⓈ-M futures (public data)"}
    try:
        oh = _jget(f"{F}/futures/data/openInterestHist", {"symbol": s, "period": "1d", "limit": 30})
        out["oiHist"] = [[int(x["timestamp"]), float(x["sumOpenInterestValue"])] for x in oh]
    except Exception as exc:
        log.info("binance oi hist %s: %s", s, exc)
    try:
        ls = _jget(f"{F}/futures/data/globalLongShortAccountRatio", {"symbol": s, "period": "1d", "limit": 30})
        out["lsRatio"] = [[int(x["timestamp"]), float(x["longShortRatio"])] for x in ls]
    except Exception as exc:
        log.info("binance ls %s: %s", s, exc)
    try:     # coin-margined delivery contracts: BTCUSD_260327 ...
        q = _jget(f"{D}/dapi/v1/premiumIndex", {"pair": coin + "USD"})
        rows = []
        for x in q if isinstance(q, list) else []:
            m = re.match(r"^[A-Z]+USD_(\d{2})(\d{2})(\d{2})$", x.get("symbol", ""))
            if m:
                rows.append({"sym": x["symbol"], "expiry": f"20{m.group(1)}-{m.group(2)}-{m.group(3)}", "mark": float(x["markPrice"]), "index": float(x["indexPrice"])})
        out["quarterly"] = sorted(rows, key=lambda r: r["expiry"])
    except Exception as exc:
        log.info("binance quarterly %s: %s", coin, exc)
    return out


def _bybit_derivs(coin: str) -> dict:
    s, B = coin + "USDT", "https://api.bybit.com/v5/market"
    t = _jget(f"{B}/tickers", {"category": "linear", "symbol": s})["result"]["list"][0]
    fh = _jget(f"{B}/funding/history", {"category": "linear", "symbol": s, "limit": 90})["result"]["list"]
    out = {"mark": float(t["markPrice"]), "index": float(t["indexPrice"]), "funding": float(t["fundingRate"]), "nextFunding": int(t.get("nextFundingTime") or 0) or None,
           "fundingHist": sorted([[int(x["fundingRateTimestamp"]), float(x["fundingRate"])] for x in fh]), "oi": float(t["openInterest"]), "source": "Bybit linear perpetuals (public data)"}
    try:
        oh = _jget(f"{B}/open-interest", {"category": "linear", "symbol": s, "intervalTime": "1d", "limit": 30})["result"]["list"]
        out["oiHist"] = sorted([[int(x["timestamp"]), float(x["openInterest"]) * out["mark"]] for x in oh])
    except Exception as exc:
        log.info("bybit oi hist %s: %s", s, exc)
    try:
        ls = _jget(f"{B}/account-ratio", {"category": "linear", "symbol": s, "period": "1d", "limit": 30})["result"]["list"]
        out["lsRatio"] = sorted([[int(x["timestamp"]), float(x["buyRatio"]) / max(1e-9, float(x["sellRatio"]))] for x in ls])
    except Exception as exc:
        log.info("bybit ls %s: %s", s, exc)
    return out


def get_crypto_derivs(sym: str) -> dict:
    m = re.match(r"^([A-Z0-9]{2,10})-USD$", sym)
    if not m:
        raise HTTPException(400, "Crypto derivatives are available for coin pairs such as BTC-USD or ETH-USD.")
    coin = m.group(1)

    def load():
        errs = []
        for fn in (_binance_derivs, _bybit_derivs):
            try:
                j = fn(coin)
                j["symbol"], j["coin"] = sym, coin
                j["fundingHist"] = sorted(j.get("fundingHist") or [])
                return j
            except Exception as exc:
                errs.append(f"{fn.__name__.strip('_').split('_')[0]}: {exc}")
        raise SourceError("No perpetual-futures data for " + coin + " (" + "; ".join(errs) + ").")
    return cached(f"cderiv:{coin}", 60, load, keep_empty_for=30)


@app.get("/api/crypto/derivs")
def api_crypto_derivs(symbol: str):
    s = sym_ok(symbol)
    return guard(lambda: get_crypto_derivs(s))


RADAR_QUERIES = [   # one targeted search per GSIM scenario family (keys match the scenario ids in causal_engine.js)
    ("hormuz", '"Strait of Hormuz" OR "Persian Gulf" tanker'), ("taiwan", '"Taiwan Strait" OR Taiwan PLA drills'), ("rusnato", 'NATO Russia (Baltic OR drone OR escalation)'),
    ("redsea", '"Red Sea" OR Houthi OR "Suez Canal" shipping'), ("ustrade", 'US China tariffs OR "export controls" OR "rare earth"'), ("mideast", 'Israel Iran OR Hezbollah OR Gaza strike'),
    ("korea", '"North Korea" missile OR Pyongyang'), ("cyber", 'cyberattack bank OR exchange OR "critical infrastructure" OR ransomware'), ("glut", 'OPEC output OR "oil glut" OR "price war"'),
    ("chinahard", 'China economy (property OR deflation OR stimulus OR slowdown)'), ("ukr22", 'Ukraine Russia war offensive'), ("nuclear", 'nuclear threat OR "nuclear weapons" escalation'),
]


def get_geo_radar() -> dict:
    def one(key, q):
        return cached(f"radar:{key}", 600, lambda: google_news(q + " when:3d", 18), keep_empty_for=120)
    futs = {k: POOL.submit(one, k, q) for k, q in RADAR_QUERIES}
    items, failed = [], []
    for k, f in futs.items():
        try:
            got = f.result(timeout=30)
        except Exception as exc:
            log.info("radar %s failed: %s", k, exc)
            got = peek(f"radar:{k}") or []
            failed.append(k)
        items += [{**it, "q": k} for it in got]
    try:
        g = peek("geo") or {}
        items += [{"title": h["title"], "url": h.get("url"), "site": h.get("site"), "ts": h.get("ts"), "q": "geo"} for h in (g.get("headlines") or [])[:120]]
    except Exception:
        pass
    seen, out = set(), []
    for it in sorted(items, key=lambda x: x.get("ts") or 0, reverse=True):
        key = re.sub(r"\W+", " ", (it.get("title") or "").lower()).strip()[:80]
        if key and key not in seen:
            seen.add(key)
            out.append(it)
    try:
        radar_archive_add(out)
    except Exception as exc:   # the archive is a convenience: never break the live radar over it
        log.info("radar archive failed: %s", exc)
    return {"asof": int(time.time() * 1000), "items": out[:320], "queries": [k for k, _ in RADAR_QUERIES], "failed": failed, "refresh": 600,
            "archive": len(_RADAR_ARCHIVE), "recording": _RADAR_STATE["running"],
            "source": "Google News (targeted searches per scenario, last 3 days; refreshed every 10 minutes)"}


# ------------------------------------------------------------------ radar archive: headlines kept on the server, so GSIM can rebuild
# how hot each scenario was hour by hour, including the hours when no browser had the screen open.
RADAR_FILE = BOT_DIR / "radar_archive.json"
RADAR_KEEP_DAYS = int(os.environ.get("AGULA_RADAR_DAYS", "14"))
_RADAR_ARCHIVE: dict[str, dict] = {}
_RADAR_LOCK = threading.Lock()
_RADAR_STATE = {"running": False, "loaded": False, "lastRun": None, "lastError": None, "runs": 0}


def _radar_key(title: str) -> str:
    return re.sub(r"\W+", " ", (title or "").lower()).strip()[:80]


def _radar_load() -> None:
    if _RADAR_STATE["loaded"]:
        return
    _RADAR_STATE["loaded"] = True
    try:
        if RADAR_FILE.exists():
            data = json.loads(RADAR_FILE.read_text())
            with _RADAR_LOCK:
                for it in data.get("items", []):
                    k = _radar_key(it.get("title"))
                    if k:
                        _RADAR_ARCHIVE[k] = it
    except Exception as exc:
        log.warning("could not read %s: %s", RADAR_FILE, exc)


def radar_archive_add(items: list[dict], now_ms: int | None = None) -> int:
    """Add headlines not seen before (first = when the server first saw them), drop old ones, save. Returns how many were new."""
    _radar_load()
    now_ms = now_ms or int(time.time() * 1000)
    cutoff, added = now_ms - RADAR_KEEP_DAYS * 86400_000, 0
    with _RADAR_LOCK:
        for it in items:
            k = _radar_key(it.get("title"))
            if not k or k in _RADAR_ARCHIVE:
                continue
            ts = it.get("ts")
            if isinstance(ts, (int, float)) and ts > now_ms + 3600_000:   # a clock in the future: trust our own time
                ts = None
            if isinstance(ts, (int, float)) and ts < cutoff:   # already older than the archive keeps
                continue
            _RADAR_ARCHIVE[k] = {"title": it.get("title"), "url": it.get("url"), "site": it.get("site"), "ts": ts, "q": it.get("q"), "first": now_ms}
            added += 1
        for k in [k for k, v in _RADAR_ARCHIVE.items() if (v.get("ts") or v.get("first") or 0) < cutoff]:
            del _RADAR_ARCHIVE[k]
        if len(_RADAR_ARCHIVE) > 6000:
            for k, _ in sorted(_RADAR_ARCHIVE.items(), key=lambda kv: kv[1].get("ts") or kv[1].get("first") or 0)[: len(_RADAR_ARCHIVE) - 6000]:
                del _RADAR_ARCHIVE[k]
        payload = json.dumps({"version": 1, "saved": now_ms, "items": list(_RADAR_ARCHIVE.values())}) if added else None
    if payload:
        try:
            BOT_DIR.mkdir(parents=True, exist_ok=True)
            tmp = RADAR_FILE.with_suffix(".tmp")
            tmp.write_text(payload)
            os.replace(tmp, RADAR_FILE)
        except Exception as exc:
            log.info("radar archive save failed: %s", exc)
    return added


def radar_history(days: int) -> list[dict]:
    _radar_load()
    cutoff = int(time.time() * 1000) - days * 86400_000
    with _RADAR_LOCK:
        rows = [v for v in _RADAR_ARCHIVE.values() if (v.get("ts") or v.get("first") or 0) >= cutoff]
    return sorted(rows, key=lambda v: v.get("ts") or v.get("first") or 0)


def _radar_loop() -> None:
    """Re-run the scenario news searches every 10 minutes while the server is up, whether or not anyone has GSIM open."""
    _RADAR_STATE["running"] = True
    time.sleep(5)
    while True:
        try:
            cached("radar", 300, get_geo_radar, keep_empty_for=60)
            _RADAR_STATE.update(lastRun=int(time.time() * 1000), lastError=None, runs=_RADAR_STATE["runs"] + 1)
        except Exception as exc:
            _RADAR_STATE["lastError"] = str(exc)[:200]
            log.info("radar loop failed: %s", exc)
        time.sleep(int(os.environ.get("AGULA_RADAR_INTERVAL", "600")))


@app.get("/api/geo/radar")
def api_geo_radar():
    return guard(lambda: cached("radar", 300, get_geo_radar, keep_empty_for=60))


@app.get("/api/geo/radar/history")
def api_geo_radar_history(days: int = Query(7, ge=1, le=30)):
    items = radar_history(days)
    return {"asof": int(time.time() * 1000), "days": days, "items": items, "count": len(items), "first": (items[0].get("ts") or items[0].get("first")) if items else None,
            "recording": _RADAR_STATE["running"], "lastRun": _RADAR_STATE["lastRun"], "keepDays": RADAR_KEEP_DAYS, "persistent": bool(os.environ.get("AGULA_DATA_DIR")) or RADAR_FILE.exists(),
            "source": "Headlines the server has collected from its scenario news searches (every 10 minutes while it runs)"}


# ------------------------------------------------------------------ trading bot API
async def _json_body(request: Request, limit: int = 2_000_000) -> dict:
    raw = await request.body()
    if len(raw) > limit:
        raise HTTPException(413, "Request too large.")
    try:
        body = json.loads(raw or b"{}")
    except ValueError:
        raise HTTPException(400, "Body must be JSON.")
    if not isinstance(body, dict):
        raise HTTPException(400, "Body must be a JSON object.")
    return body


@app.get("/api/bot/strategies")
def api_bot_strategies():
    return {"strategies": STRATEGIES, "timeframes": BOT_TFS, "protected": bool(BOT_TOKEN), "tick": BOT_TICK, "max": BOT_MAX}


@app.post("/api/bot/backtest")
async def api_bot_backtest(request: Request):
    body = await _json_body(request)
    return await asyncio.to_thread(lambda: guard(lambda: backtest_request(body)))


@app.post("/api/bot/sweep")
async def api_bot_sweep(request: Request):
    body = await _json_body(request)
    return await asyncio.to_thread(lambda: guard(lambda: sweep_request(body)))


@app.get("/api/bot/list")
def api_bot_list():
    with _BOT_LOCK:
        bots = [bot_public(b) for b in sorted(_BOTS.values(), key=lambda x: x["created"])]
    eng = dict(_BOT_ENGINE)
    eng.update({"tick": BOT_TICK, "protected": bool(BOT_TOKEN), "dataDir": str(BOT_DIR), "persistent": bool(os.environ.get("AGULA_DATA_DIR")), "sessionOpen": _us_session_open()})
    return {"bots": bots, "engine": eng, "asof": _now_ms()}


@app.get("/api/bot/events")
def api_bot_events(since: int = 0):
    return {"events": [e for e in list(_BOT_EVENTS) if e["t"] > since][-50:], "asof": _now_ms()}


@app.get("/api/bot/export")
def api_bot_export():
    with _BOT_LOCK:
        return {"version": 1, "exported": _now_ms(), "bots": json.loads(json.dumps(list(_BOTS.values()), default=str))}


@app.get("/api/bot/{bid}")
def api_bot_get(bid: str):
    with _BOT_LOCK:
        b = _BOTS.get(bid)
        if not b:
            raise HTTPException(404, "No such bot. It may have been deleted, or the server restarted without saved data.")
        return bot_public(b, full=True)


@app.post("/api/bot")
async def api_bot_create(request: Request):
    bot_auth(request)
    body = await _json_body(request)
    b = await asyncio.to_thread(lambda: guard(lambda: bot_new(body)))
    return bot_public(b, full=True)


@app.post("/api/bot/import")
async def api_bot_import(request: Request):
    bot_auth(request)
    body = await _json_body(request, 8_000_000)
    bots = body.get("bots")
    if not isinstance(bots, list):
        raise HTTPException(400, "Expected {\"bots\": [...]} from an Agula bot export.")
    added = 0
    with _BOT_LOCK:
        for b in bots[:BOT_MAX]:
            if not isinstance(b, dict) or not {"id", "symbol", "strategy", "cash", "qty", "capital"} <= set(b):
                continue
            if b["strategy"] not in STRATEGIES or b["id"] in _BOTS or len(_BOTS) >= BOT_MAX:
                continue
            try:
                sym_ok(str(b["symbol"]))
                b["params"] = _strategy_params(b["strategy"], b.get("params"))
            except HTTPException:
                continue
            b.setdefault("status", "stopped")
            if b["status"] not in ("running", "stopped", "paused", "halted"):
                b["status"] = "stopped"
            _bot_log(b, "Imported into this server.")
            _BOTS[b["id"]] = b
            added += 1
    _bot_save()
    return {"added": added}


@app.post("/api/bot/kill")
def api_bot_kill(request: Request):
    """Kill switch: stop every bot and flatten every position at the last price."""
    bot_auth(request)
    n = 0
    with _BOT_LOCK:
        for b in _BOTS.values():
            if b["qty"] and b.get("lastPx"):
                _bot_go(b, 0.0, b["lastPx"], "kill switch")
            if b["status"] != "stopped":
                n += 1
            b["status"] = "stopped"
            _bot_log(b, "Kill switch: stopped and flattened.", "risk")
    _bot_save()
    return {"stopped": n}


@app.post("/api/bot/{bid}/{action}")
async def api_bot_action(bid: str, action: str, request: Request):
    bot_auth(request)
    body = await _json_body(request)
    with _BOT_LOCK:
        b = _BOTS.get(bid)
    if not b:
        raise HTTPException(404, "No such bot.")
    if action == "order":                                  # manual ticket, filled at the live price
        side = str(body.get("side") or "").upper()
        q = (await asyncio.to_thread(lambda: get_quotes([b["symbol"]]))).get(b["symbol"])
        if not q:
            raise HTTPException(502, f"No live quote for {b['symbol']} right now, so the order can't be filled.")
        px = float(q["last"])
        with _BOT_LOCK:
            b["lastPx"] = px
            if side == "FLAT":
                if not b["qty"]:
                    raise HTTPException(400, "Already flat.")
                _bot_go(b, 0.0, px, "manual")
            elif side in ("BUY", "SELL"):
                direction = 1.0 if side == "BUY" else -1.0
                try:
                    qty = float(body.get("qty") or 0)
                    pct = float(body.get("pct") or 0)
                except (TypeError, ValueError):
                    raise HTTPException(400, "Quantity must be a number.")
                if pct:
                    qty = _bot_equity(b, px) * pct / 100 / px
                if qty <= 0:
                    raise HTTPException(400, "Enter a quantity or a % of equity.")
                new = b["qty"] + direction * qty
                if new < -1e-9 and not b.get("allow_short"):
                    raise HTTPException(400, "Shorting is off for this bot. Turn on 'Allow shorts' in its settings, or sell no more than you hold.")
                if abs(new) * px > _bot_equity(b, px) * 1.0001 + 1e-6:
                    raise HTTPException(400, "Paper accounts can't use leverage: that order would exceed the account's equity.")
                _bot_fill(b, direction, px, "manual", qty)
            else:
                raise HTTPException(400, "side must be BUY, SELL or FLAT.")
            b["equityHist"].append([_now_ms(), round(_bot_equity(b, px), 4), round(px, 6)])
    elif action in ("start", "stop", "reset", "delete", "update"):
        with _BOT_LOCK:
            if action == "start":
                b["status"], b["haltReason"], b["waitFlip"] = "running", None, 0.0
                b["peakEq"] = _bot_equity(b)
                _bot_log(b, "Started.")
            elif action == "stop":
                if body.get("flatten") and b["qty"] and b.get("lastPx"):
                    _bot_go(b, 0.0, b["lastPx"], "stopped")
                b["status"] = "stopped"
                _bot_log(b, "Stopped" + (" and flattened." if body.get("flatten") else "; position kept."))
            elif action == "reset":
                now = _now_ms()
                b.update({"cash": b["capital"], "qty": 0.0, "entryPx": None, "entryT": None, "orders": [], "equityHist": [[now, b["capital"], None]],
                          "peakEq": b["capital"], "day": None, "haltReason": None, "waitFlip": 0.0, "lastBarT": None, "status": "stopped", "log": []})
                _bot_log(b, "Reset to starting capital.")
            elif action == "delete":
                _BOTS.pop(bid, None)
            elif action == "update":
                risk = _risk_cfg({**{k: b.get(k) for k in ("size_pct", "fee_bps", "slip_bps", "stop_pct", "take_pct", "trail_pct", "daily_loss_pct", "max_dd_pct", "allow_short")},
                                  "capital": b["capital"], **(body.get("risk") or {})})
                for k in ("size_pct", "fee_bps", "slip_bps", "stop_pct", "take_pct", "trail_pct", "daily_loss_pct", "max_dd_pct", "allow_short"):
                    b[k] = risk[k]
                if "session_only" in body:
                    b["session_only"] = bool(body["session_only"])
                if body.get("name"):
                    b["name"] = re.sub(r"[^\w .+\-/&()]", "", str(body["name"]))[:48] or b["name"]
                _bot_log(b, "Settings updated.")
    else:
        raise HTTPException(404, "Unknown bot action.")
    _bot_save()
    if action == "delete":
        return {"deleted": bid}
    with _BOT_LOCK:
        return bot_public(b, full=True)


# =============================================================================
# Background warming (always-on hosts): keeps first visits fast
# =============================================================================
def _warm_loop():
    time.sleep(2)
    while True:
        t0 = time.time()
        for name, fn in (("curve", get_curve), ("macro", get_macro), ("calendar", get_calendar), ("universe", get_universe), ("news", get_headlines), ("damodaran", get_damodaran),
                         ("quotes", lambda: get_quotes(SECTOR_ETFS + [BENCH, "^VIX", "^TNX", "DX-Y.NYB", "CL=F", "GC=F", "BTC-USD"]))):
            try:
                fn()
            except Exception as exc:
                log.info("warm %s failed: %s", name, exc)
        log.info("warm cycle done in %.1fs", time.time() - t0)
        time.sleep(int(os.environ.get("AGULA_WARM_INTERVAL", "1500")))


# =============================================================================
# The terminal page (HTML + CSS + JavaScript). build.py embeds it here in agula.py.
# =============================================================================
PAGE_HTML = None  # @@EMBEDDED_PAGE@@


if __name__ == "__main__":
    import webbrowser
    import uvicorn
    port = int(os.environ.get("PORT", "8000"))
    hosted = any(os.environ.get(k) for k in ("RENDER", "K_SERVICE", "CLOUDFLARE_APPLICATION_ID", "DYNO", "RAILWAY_ENVIRONMENT"))
    host = os.environ.get("HOST", "0.0.0.0" if hosted else "127.0.0.1")   # platforms need 0.0.0.0; your PC stays private
    if hosted:
        os.environ["NO_BROWSER"] = "1"
    url = f"http://localhost:{port}"
    print("\n" + "=" * 62 + f"\n  Agula Terminal is starting. Open {url}\n  Keep this window open; press Ctrl+C to stop.\n" + "=" * 62 + "\n", flush=True)
    if not os.environ.get("NO_BROWSER"):
        threading.Timer(2.5, lambda: webbrowser.open(url)).start()
    uvicorn.run(app, host=host, port=port, log_level="info", proxy_headers=True, forwarded_allow_ips="*")
