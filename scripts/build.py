"""Build the hourly data for the page from the raw JAO Core intraday downloads.

For every step of the intraday process ("stage") and every year, writes docs/data/<stage>/<year>.json with hourly series:

  atc   ATC offered per direction (MW, hourly mean of the 15-minute values, negative ATCs counted as 0)
  init  (stage a only) leftover ATC after SDAC before validation (MW)
  neg   quarter-hours in the hour with a negative published ATC (0-4), per direction
  mnp   min / max Core net position of the final flow-based domain per zone (MW), stages b-e
  sx    IDA scheduled exchange per direction (MW)                      } stages a (IDA1), b (IDA2),
  cong  quarter-hours in the hour congested in that direction (0-4)    } d (IDA3)
  ps    IDA price spread per border, sign as published for A_B (EUR/MWh, hourly mean, 0.1 precision)
  np    IDA Core net position per zone (MW)
  ci    IDA gross congestion income per border (EUR, sum over the hour)

A direction A->B is counted as congested in a quarter-hour when JAO's price spread for A_B is above 0.01 EUR/MWh.
Series that are all zero or empty in a year are left out (the page reads a missing series as 0 where data exist).
Writes docs/data/meta.json with the time axis and what is available.
"""
from __future__ import annotations

import json
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parents[1]
RAW = ROOT / "data" / "raw"
OUT = ROOT / "docs" / "data"
TZ = "Europe/Amsterdam"
ZONES = ["AT", "BE", "CZ", "DE", "FR", "HR", "HU", "NL", "PL", "RO", "SI", "SK"]
ZNAME = {z: z for z in ZONES} | {"DE": "DE_LU"}
BORDERS = ["AT_CZ", "AT_DE", "AT_HU", "AT_SI", "BE_DE", "BE_FR", "BE_NL", "CZ_DE", "CZ_PL", "CZ_SK",
           "DE_FR", "DE_NL", "DE_PL", "HR_HU", "HR_SI", "HU_RO", "HU_SI", "HU_SK", "PL_SK"]
DIRS = [d for b in BORDERS for d in (b, "_".join(b.split("_")[::-1]))]
# stage -> (capacity dataset, IDA number or None)
STAGES = {"a": ("atc_a", 1), "b": ("atc_b", 2), "c": ("atc_c", None), "d": ("atc_d", 3), "e": ("atc_e", None)}


def load(ds: str) -> pd.DataFrame:
    files = sorted((RAW / ds).glob("*.csv.gz"))
    if not files:
        return pd.DataFrame()
    df = pd.concat([pd.read_csv(f) for f in files], ignore_index=True)
    df["dateTimeUtc"] = pd.to_datetime(df["dateTimeUtc"], utc=True)
    df = df.drop_duplicates("dateTimeUtc", keep="last").set_index("dateTimeUtc").sort_index()
    return df.apply(pd.to_numeric, errors="coerce")


def cols(df: pd.DataFrame, prefix: str, keys: list[str]) -> pd.DataFrame:
    return pd.DataFrame({k: df[f"{prefix}{k}"] if f"{prefix}{k}" in df else np.nan for k in keys}, index=df.index)


def quarters(mask: pd.DataFrame, valid: pd.DataFrame) -> pd.DataFrame:
    """Share of the MTUs in each hour where mask is true, as quarter-hours 0-4 (works for 60- and 15-minute data)."""
    hit = (mask & valid).astype(float).where(valid).resample("h").sum(min_count=1)
    n = valid.astype(float).resample("h").sum()
    return (hit / n.replace(0, np.nan) * 4).round()


def series(arr: np.ndarray, decimals: int = 0) -> list:
    if decimals == 0:
        return [None if not np.isfinite(v) else int(round(v)) for v in arr]
    return [None if not np.isfinite(v) else round(float(v), decimals) for v in arr]


def main() -> None:
    built: dict[str, dict[str, pd.DataFrame]] = {}
    for st, (atc_ds, ida) in STAGES.items():
        parts: dict[str, pd.DataFrame] = {}
        atc = load(atc_ds)
        if not atc.empty:
            a = cols(atc, "border_", DIRS)
            parts["atc"] = a.clip(lower=0).resample("h").mean()
            parts["neg"] = quarters(a < -0.5, a.notna())
        if st == "a":
            init = load("atcinit_a")
            if not init.empty:
                parts["init"] = cols(init, "border_", DIRS).clip(lower=0).resample("h").mean()
        else:
            mnp = load(f"mnp_{st}")
            if not mnp.empty:
                parts["mnpmin"] = cols(mnp, "min", ZONES).resample("h").mean()
                parts["mnpmax"] = cols(mnp, "max", ZONES).resample("h").mean()
        if ida:
            sx, ps, npos, ci = (load(f"{k}_{ida}") for k in ("sx", "ps", "np", "ci"))
            if not sx.empty:
                parts["sx"] = cols(sx, "border_", DIRS).resample("h").mean()
            if not ps.empty:
                p = cols(ps, "border_", DIRS)
                parts["cong"] = quarters(p > 0.01, p.notna())
                parts["ps"] = cols(ps, "border_", BORDERS).resample("h").mean()
            if not npos.empty:
                parts["np"] = cols(npos, "hub_", ZONES).resample("h").mean()
            if not ci.empty:
                parts["ci"] = cols(ci, "grossBorder_", BORDERS).resample("h").sum(min_count=1)
        if parts:
            built[st] = parts
            print(f"stage {st}: " + ", ".join(f"{k} {v.index.min():%Y-%m-%d}..{v.index.max():%Y-%m-%d}" for k, v in parts.items()))
    if not built:
        raise SystemExit("raw data missing - run scripts/fetch_jao.py first")

    t_first = min(df.index.min() for p in built.values() for df in p.values())
    t_last = max(df.index.max() for p in built.values() for df in p.values())
    idx = pd.date_range(t_first, t_last, freq="h", tz="UTC")
    local_year = idx.tz_convert(TZ).year
    decimals = {"ps": 1}
    stages_meta = {}
    for st, parts in built.items():
        (OUT / st).mkdir(parents=True, exist_ok=True)
        for f in (OUT / st).glob("*.json"):
            f.unlink()
        full = {k: v.reindex(idx) for k, v in parts.items()}
        has = pd.concat([v.notna().any(axis=1) for v in full.values()], axis=1).any(axis=1).values
        years = sorted({int(y) for y in local_year[has]})
        for y in years:
            sel = (local_year == y) & has
            i0, i1 = np.flatnonzero(sel)[[0, -1]]
            payload = {"start": idx[i0].strftime("%Y-%m-%dT%H:%MZ"), "n": int(i1 - i0 + 1)}
            for k, df in full.items():
                sub = df.iloc[i0:i1 + 1]
                payload[k] = {(ZNAME.get(c, c)): series(sub[c].to_numpy(dtype=float), decimals.get(k, 0))
                              for c in df.columns if (sub[c].fillna(0) != 0).any()}
            (OUT / st / f"{y}.json").write_text(json.dumps(payload, separators=(",", ":")))
        avail = {k: [v.first_valid_index().strftime("%Y-%m-%dT%H:%MZ"), v.last_valid_index().strftime("%Y-%m-%dT%H:%MZ")]
                 for k, v in parts.items() if v.notna().any().any()}
        stages_meta[st] = {"years": years, "avail": avail}
    meta = {
        "generated": pd.Timestamp.now(tz="UTC").strftime("%Y-%m-%dT%H:%MZ"),
        "first": idx[0].strftime("%Y-%m-%dT%H:%MZ"),
        "last": idx[-1].strftime("%Y-%m-%dT%H:%MZ"),
        "zones": [ZNAME[z] for z in ZONES],
        "borders": BORDERS,
        "stages": stages_meta,
    }
    (OUT / "meta.json").write_text(json.dumps(meta, separators=(",", ":")))
    size = sum(f.stat().st_size for f in OUT.glob("*/*.json")) / 1e6
    print(f"wrote {sum(len(m['years']) for m in stages_meta.values())} stage-year files ({size:.1f} MB), {len(idx)} hours")


if __name__ == "__main__":
    main()
