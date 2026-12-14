# Core intraday capacity & auctions
The dashboard is available at [this link](https://giacomobastianel.github.io/IDCC_Core/#s=a&p=last30&d=DE_FR)

What happens to cross-zonal capacity in the **Core intraday timeframe**, border by border: how much capacity each intraday
capacity calculation (**IDCC(a)–(e)**) publishes, and what the intraday auctions (**IDA1, IDA2, IDA3**) do with it. Any period
since go-live (May/June 2024).

- **Process strip**: the steps of the intraday chain in time order. Pick one (or press 1–5) and the whole page follows:

  | Step | Capacity | Allocation | Delivery covered | In JAO from |
  |---|---|---|---|---|
  | IDA1 (D-1 15:00) | IDCC(a): day-ahead leftover, validated | auction | all of D | 14 Jun 2024 |
  | IDA2 (D-1 22:00) | IDCC(b): intraday flow-based calculation | auction | all of D | 29 May 2024 |
  | Continuous (D 04:30) | IDCC(c): recalculation | SIDC continuous | 06:00–24:00 | 25 Jun 2025 |
  | IDA3 (D 10:00) | IDCC(d): recalculation | auction | 12:00–24:00 | 5 May 2026 (IDA3 results from 14 Jun 2024) |
  | Continuous (D 16:00) | IDCC(e): recalculation | SIDC continuous | 18:00–24:00 | 14 Oct 2026 |

- **Map**: an arrow per border and direction sized by *ATC offered*, *allocated in the auction*, *utilisation* or *share congested*;
  zones coloured by the mean IDA net position or by the max export / import of the flow-based domain. Click a zone to keep only its borders.
- **Table** per direction: ATC offered, before validation (IDCC(a)), change vs the previous calculation, allocated, utilisation,
  congested share, spread, share of negative ATCs.
- **Direction detail**: the ATC of every calculation over time together with the auction allocation (drag to zoom), ATC by hour of
  day for every calculation (shows how later calculations take over the rest of the day), the auction by hour of day and by month.
- **Moving around**: period chips, year / month / custom range, ◀ ▶ (or ← →) to slide the period, ↑ ↓ through the table rows,
  S for the opposite direction, 1–5 for the step. The view is kept in the URL (e.g. `#s=b&p=last30&d=DE_FR&b=cong`).

## Definitions

- **ATC offered**: JAO *Final ATCs for SIDC* (`IDCCx_intradayAtc`), hourly mean of the 15-minute values. A negative published
  ATC (capacity already allocated exceeds the new domain) offers nothing and counts as 0; its frequency is shown as "ATC < 0".
- **Before validation** (IDCC(a) only): `IDCCA_initialAtc`, the leftover after SDAC before TSO validation.
- **Allocated**: IDA scheduled exchange in that direction (`IDx_scheduledExchanges`).
- **Utilisation**: Σ allocated ÷ Σ ATC offered over the hours where both exist.
- **Congested**: share of quarter-hours where the IDA price spread for that direction (`IDx_priceSpread`, `border_A_B`) is > 0.01 €/MWh,
  i.e. B cleared above A. In the data, exchanges that hit the ATC go with a positive spread in their own direction.
- **Congestion income**: `IDx_congestionIncome` → `grossBorder_A_B`, summed.
- **Max export / import**: `IDCCx_maxNetPos` (min/max Core net position of the final flow-based domain), IDCC(b)–(e).

Caveat: continuous trading keeps running between a calculation and the next auction, so the capacity an auction really used can
differ a little from the published ATC (utilisation can exceed 100% now and then, and a border can be congested below its ATC).

## How it works

```
GitHub Action (5× a day, after the JAO publications)
  scripts/fetch_jao.py  -> data/raw/<dataset>/YYYY-MM.csv.gz     raw JAO coreID API responses (22 datasets)
  scripts/build.py      -> docs/data/<stage a–e>/YYYY.json      hourly series per direction / border / zone
GitHub Pages serves docs/ — all statistics are computed in the browser for the selected period.
```

The JAO API (`https://publicationtool.jao.eu/coreID/api/data/<endpoint>`) returns at most 2 delivery days per request and
rate-limits (HTTP 429, `Retry-After: 60`); the fetcher waits when asked. The first run downloads the full history (a few hours;
it stops after 4 hours and the next run continues from there).

## Setup

1. **Settings → Actions → General → Workflow permissions**: *Read and write permissions*.
2. **Actions → Update data → Run workflow** (first run downloads the history; re-run it if it stops on the time budget).
3. **Settings → Pages**: *Deploy from a branch*, `main`, folder `/docs` (or `/ (root)`, which redirects).

Data: [JAO Publication Tool, Core intraday](https://publicationtool.jao.eu/coreID/). Borders: Natural Earth.
