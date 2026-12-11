"""Incrementally download Core intraday capacity calculation (IDCC) and intraday auction (IDA) data from JAO.

Source: JAO Publication Tool, Core intraday (https://publicationtool.jao.eu/coreID), public JSON API.
Raw responses are stored unchanged (one gzipped CSV per month and dataset) in data/raw/<dataset>/YYYY-MM.csv.gz,
so the build step can be re-run at any time without hitting JAO again.

Usage:
    python scripts/fetch_jao.py                          # continue every dataset from its last stored MTU
    python scripts/fetch_jao.py --start 2025-01-01 --end 2025-02-01
    python scripts/fetch_jao.py --only atc_b sx_2         # just some datasets
    python scripts/fetch_jao.py --time-budget 30          # stop after ~30 minutes (progress is kept)
    python scripts/fetch_jao.py --fill-gaps               # first ask JAO again for every delivery day still missing
"""
from __future__ import annotations

import argparse
import sys
import time
from pathlib import Path

import pandas as pd
import requests

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
TZ = "Europe/Amsterdam"
BASE = "https://publicationtool.jao.eu/coreID/api/data/"

# dataset key -> (JAO endpoint, first delivery day with data)
# IDCC(a): day-ahead leftover capacity, feeds IDA1 (15:00 D-1)
# IDCC(b): flow-based ID capacity, feeds IDA2 (22:00 D-1) and continuous SIDC
# IDCC(c): recalculation for continuous SIDC (04:30 D)
# IDCC(d): recalculation that feeds IDA3 (10:00 D, MTUs 12-24)
# IDCC(e): recalculation for continuous SIDC (16:00 D, MTUs 18-24)
DATASETS: dict[str, tuple[str, str]] = {
    "atcinit_a": ("IDCCA_initialAtc", "2024-06-14"),   # leftover ATC after SDAC, before validation
    "atc_a": ("IDCCA_intradayAtc", "2024-06-14"),      # final ATC offered
    "atc_b": ("IDCCB_intradayAtc", "2024-05-29"),
    "atc_c": ("IDCCC_intradayAtc", "2025-06-25"),
    "atc_d": ("IDCCD_intradayAtc", "2026-05-05"),
    "atc_e": ("IDCCE_intradayAtc", "2026-10-14"),
    "mnp_b": ("IDCCB_maxNetPos", "2024-05-29"),        # min/max Core net position of the final FB domain
    "mnp_c": ("IDCCC_maxNetPos", "2025-06-25"),
    "mnp_d": ("IDCCD_maxNetPos", "2026-05-05"),
    "mnp_e": ("IDCCE_maxNetPos", "2026-10-14"),
    "np_1": ("ID1_netPos", "2024-06-14"),               # IDA results
    "np_2": ("ID2_netPos", "2024-06-14"),
    "np_3": ("ID3_netPos", "2024-06-14"),
    "sx_1": ("ID1_scheduledExchanges", "2024-06-14"),
    "sx_2": ("ID2_scheduledExchanges", "2024-06-14"),
    "sx_3": ("ID3_scheduledExchanges", "2024-06-14"),
    "ps_1": ("ID1_priceSpread", "2024-06-14"),
    "ps_2": ("ID2_priceSpread", "2024-06-14"),
    "ps_3": ("ID3_priceSpread", "2024-06-14"),
    "ci_1": ("ID1_congestionIncome", "2024-06-14"),
    "ci_2": ("ID2_congestionIncome", "2024-06-14"),
    "ci_3": ("ID3_congestionIncome", "2024-06-14"),
}
OVERLAP_DAYS = 3   # re-download the last few days to pick up late publications / corrections
CHUNK_DAYS = 2     # the API accepts at most ~2 delivery days per request
SAVE_EVERY = 14    # days of data between two saves

session = requests.Session()
session.headers["user-agent"] = "IDCC_Core dashboard (github.com/GiacomoBastianel/IDCC_Core)"


def month_file(ds: str, month: str) -> Path:
    return RAW / ds / f"{month}.csv.gz"


def last_stored_mtu(ds: str) -> pd.Timestamp | None:
    files = sorted((RAW / ds).glob("*.csv.gz"))
    for f in reversed(files):
        df = pd.read_csv(f, usecols=["dateTimeUtc"])
        if not df.empty:
            return pd.to_datetime(df["dateTimeUtc"], utc=True).max().tz_convert(TZ)
    return None


def save(ds: str, records: list[dict]) -> int:
    """Merge new records into the monthly files; newer rows win on the same MTU."""
    if not records:
        return 0
    new = pd.DataFrame(records).drop(columns=["id", "lastModifiedOn"], errors="ignore")
    new["dateTimeUtc"] = pd.to_datetime(new["dateTimeUtc"], utc=True)
    new["_month"] = new["dateTimeUtc"].dt.tz_convert(TZ).dt.strftime("%Y-%m")
    for month, part in new.groupby("_month"):
        part = part.drop(columns="_month")
        path = month_file(ds, month)
        if path.exists():
            old = pd.read_csv(path)
            old["dateTimeUtc"] = pd.to_datetime(old["dateTimeUtc"], utc=True)
            part = pd.concat([old, part], ignore_index=True)
        part = part.drop_duplicates("dateTimeUtc", keep="last").sort_values("dateTimeUtc")
        part["dateTimeUtc"] = part["dateTimeUtc"].dt.strftime("%Y-%m-%dT%H:%M:%SZ")
        path.parent.mkdir(parents=True, exist_ok=True)
        part.to_csv(path, index=False, compression="gzip")
    return len(new)


def get(endpoint: str, d_from: pd.Timestamp, d_to: pd.Timestamp) -> list[dict]:
    params = {"FromUtc": d_from.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%S.000Z"),
              "ToUtc": d_to.tz_convert("UTC").strftime("%Y-%m-%dT%H:%M:%S.000Z")}
    for attempt in range(8):
        try:
            r = session.get(BASE + endpoint, params=params, timeout=300)
            if r.status_code == 429:  # JAO rate limit: wait as long as it asks
                wait = int(r.headers.get("retry-after", 60)) + 1
                print(f"  rate limited, waiting {wait}s", flush=True)
                time.sleep(wait)
                continue
            if r.status_code == 404:
                return []
            if r.status_code == 400 and "range" in r.text and d_to - d_from > pd.Timedelta(days=1):
                # around DST two local days can exceed the 48 h limit: ask one day at a time
                mid = (d_from + pd.Timedelta(days=1)).normalize()
                return get(endpoint, d_from, mid - pd.Timedelta(minutes=1)) + get(endpoint, mid, d_to)
            r.raise_for_status()
            return r.json().get("data", [])
        except requests.RequestException as exc:  # network hiccups, 5xx, ...
            wait = 20 * (attempt + 1)
            print(f"  {endpoint} {d_from:%Y-%m-%d}: {exc!r}, retrying in {wait}s", flush=True)
            time.sleep(wait)
    raise RuntimeError(f"giving up on {endpoint} {d_from} - {d_to}")


def stored_days(ds: str) -> set:
    days: set = set()
    for f in (RAW / ds).glob("*.csv.gz"):
        t = pd.to_datetime(pd.read_csv(f, usecols=["dateTimeUtc"])["dateTimeUtc"], utc=True)
        days |= set(t.dt.tz_convert(TZ).dt.strftime("%Y-%m-%d"))
    return days


def fill_gaps(keys: list[str], today: pd.Timestamp, t0: float, budget_min: float) -> None:
    """JAO sometimes publishes a day late (or never, e.g. a failed auction): ask again for every day still missing."""
    for ds in keys:
        endpoint, first = DATASETS[ds]
        have = stored_days(ds)
        if not have:
            continue
        missing = [d for d in pd.date_range(pd.Timestamp(first, tz=TZ), today - pd.Timedelta(days=1), freq="D").strftime("%Y-%m-%d") if d not in have]
        got: list[dict] = []
        for d in missing:
            if (time.time() - t0) / 60 > budget_min:
                break
            day = pd.Timestamp(d, tz=TZ)
            got += get(endpoint, day, day.replace(hour=23, minute=59))
        n = save(ds, got)
        print(f"gaps {ds}: {len(missing)} days missing, {n} rows recovered", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--start", help="first delivery day (YYYY-MM-DD), default: continue")
    ap.add_argument("--end", help="last delivery day (YYYY-MM-DD), default: tomorrow")
    ap.add_argument("--only", nargs="*", help="dataset keys to fetch (default: all)")
    ap.add_argument("--fill-gaps", action="store_true", help="re-request delivery days missing from the stored history")
    ap.add_argument("--time-budget", type=float, default=300, help="stop starting new requests after this many minutes")
    args = ap.parse_args()

    t0 = time.time()
    today = pd.Timestamp.now(tz=TZ).normalize()
    end = pd.Timestamp(args.end, tz=TZ) if args.end else today + pd.Timedelta(days=1)
    end = end.replace(hour=23, minute=59)
    keys = args.only or list(DATASETS)
    if args.fill_gaps:
        fill_gaps(keys, today, t0, args.time_budget / 2)

    # round-robin over the datasets in 2-week slices, so an interrupted run leaves all datasets at about
    # the same date (the next run continues from there)
    cursors: dict[str, pd.Timestamp] = {}
    for ds in keys:
        endpoint, first = DATASETS[ds]
        go_live = pd.Timestamp(first, tz=TZ)
        if args.start:
            start = max(go_live, pd.Timestamp(args.start, tz=TZ))
        else:
            last = last_stored_mtu(ds)
            start = go_live if last is None else max(go_live, last.normalize() - pd.Timedelta(days=OVERLAP_DAYS))
        cursors[ds] = start
        print(f"{ds} ({endpoint}): {start:%Y-%m-%d} -> {end:%Y-%m-%d}", flush=True)

    while any(c <= end for c in cursors.values()):
        for ds in keys:
            cur = cursors[ds]
            if cur > end:
                continue
            buf: list[dict] = []
            slice_end = min(end, cur + pd.Timedelta(days=SAVE_EVERY))
            while cur <= slice_end:
                if (time.time() - t0) / 60 > args.time_budget:
                    save(ds, buf)
                    print("time budget reached, stopping; the next run continues from here", flush=True)
                    return 0
                chunk_end = min(end, (cur + pd.Timedelta(days=CHUNK_DAYS - 1)).replace(hour=23, minute=59))
                buf += get(DATASETS[ds][0], cur, chunk_end)
                cur = (chunk_end + pd.Timedelta(minutes=1)).normalize()
            n = save(ds, buf)
            print(f"  {ds} ..{cur - pd.Timedelta(days=1):%Y-%m-%d}: {n} rows", flush=True)
            cursors[ds] = cur
    return 0


if __name__ == "__main__":
    sys.exit(main())
