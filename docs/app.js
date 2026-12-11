/* Core intraday capacity calculation (IDCC a–e) and intraday auctions (IDA1–3), per border and direction, any period.
   Data: JAO Publication Tool, Core intraday. All statistics are computed in the browser from hourly data (docs/data/<stage>/<year>.json). */
(() => {
  "use strict";
  const H = 3600e3;
  const NAMES = { AT: "Austria", BE: "Belgium", CZ: "Czechia", DE_LU: "Germany–Luxembourg", FR: "France", HR: "Croatia",
    HU: "Hungary", NL: "Netherlands", PL: "Poland", RO: "Romania", SI: "Slovenia", SK: "Slovakia" };
  const STAGES = [
    { k: "a", ida: 1, name: "IDA1", kind: "auction", cap: "IDCC(a)", when: "D-1 15:00", color: "#7b5cc4",
      calc: "Day-ahead leftover (IDCC(a)), ready by 14:45 D-1", deliv: "All of day D", from: "14 Jun 2024",
      text: `After the day-ahead auction, the day-ahead flow-based domain is moved to the SDAC net positions and the capacity that is left
        is turned into an ATC per border and direction (<b>IDCC(a)</b>, “day-ahead leftover”). TSOs then validate these ATCs. They are offered in
        <b>IDA1</b> at 15:00 D-1, and afterwards in continuous trading until IDCC(b) replaces them.` },
    { k: "b", ida: 2, name: "IDA2", kind: "auction", cap: "IDCC(b)", when: "D-1 22:00", color: "#1b64be",
      calc: "Intraday flow-based calculation (IDCC(b)), ready by 21:45 D-1", deliv: "All of day D", from: "29 May 2024 (IDA2 from 14 Jun 2024)",
      text: `The first full intraday flow-based calculation (<b>IDCC(b)</b>) on new grid models. Its final domain, after the capacity already
        allocated (day-ahead, IDA1, continuous trading), gives new ATCs. They are offered in <b>IDA2</b> at 22:00 D-1 and then in continuous trading.` },
    { k: "c", ida: null, name: "Continuous", kind: "SIDC", cap: "IDCC(c)", when: "D 04:30", color: "#1f9e89",
      calc: "Recalculation (IDCC(c)), published 05:00 D", deliv: "06:00–24:00 of D", from: "25 Jun 2025",
      text: `A recalculation with the same method as IDCC(b) and fresher inputs (<b>IDCC(c)</b>). Its ATCs go straight to
        <b>continuous trading</b> (SIDC) from 04:30 on the delivery day, for the rest of the day. There is no auction at this step.` },
    { k: "d", ida: 3, name: "IDA3", kind: "auction", cap: "IDCC(d)", when: "D 10:00", color: "#d9822b",
      calc: "Recalculation (IDCC(d)), ready by 09:45 D", deliv: "12:00–24:00 of D", from: "5 May 2026 (IDA3 results from 14 Jun 2024)",
      text: `Another recalculation (<b>IDCC(d)</b>) whose ATCs feed <b>IDA3</b> at 10:00 on the delivery day, for the second half of the day.
        Before 5 May 2026 JAO publishes no separate capacity for IDA3, so only its results are shown.` },
    { k: "e", ida: null, name: "Continuous", kind: "SIDC", cap: "IDCC(e)", when: "D 16:00", color: "#b8406d",
      calc: "Recalculation (IDCC(e)), published 17:00 D", deliv: "18:00–24:00 of D", from: "14 Oct 2026",
      text: `The last recalculation of the day (<b>IDCC(e)</b>). Its ATCs go to <b>continuous trading</b> from 16:00 for the evening hours.
        No auction.` },
  ];
  const SK = STAGES.map((s) => s.k), ST = Object.fromEntries(STAGES.map((s) => [s.k, s]));
  const PREV = { b: ["a"], c: ["b"], d: ["c", "b"], e: ["d", "c"] };
  const zoneOf = (c) => (c === "DE" ? "DE_LU" : c);
  const zshort = (z) => z.replace("_", "-");
  const MID = "#efefef";
  const RED = [MID, "#fbd3d3", "#f4a3a3", "#ec6b6b", "#d63a3b", "#9e2223"];
  const BLUE = [MID, "#cce3fd", "#84b9f3", "#338ced", "#1b64be", "#0e3d7e"];
  const dark = matchMedia && matchMedia("(prefers-color-scheme: dark)").matches;
  const css = (v) => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
  const $ = (s) => document.querySelector(s);

  const state = { period: "last30", stage: "a", dir: "DE_FR", bm: "atc", zm: "np", zone: "", sortKey: "atc", sortDir: -1 };
  let META, GEO, CONTEXT, BORD, T0, N, map, zoneLayer, labelLayer, arrowLayer, DIRS, BORDERS;
  const zoneShapes = {}, labelPts = {}, charts = {};
  const DATA = {}, AV = {}, loaded = {};
  let dayKey, days, dayStart, localHour, lastAll, cur = null, rendering = 0;

  // ---------- formatting ----------
  const fmt = (v, d = 0) => (v == null || !isFinite(v) ? "–" : Number(v).toLocaleString("en-GB", { minimumFractionDigits: d, maximumFractionDigits: d }));
  const mw = (v, signed = false) => (v == null || !isFinite(v) ? "–" : `${signed && v > 0 ? "+" : v < 0 ? "−" : ""}${fmt(Math.abs(v))} MW`);
  const pct = (x, d = 0) => (x == null || !isFinite(x) ? "–" : `${fmt(x * 100, d)}%`);
  const eur = (v) => (v == null || !isFinite(v) ? "–" : v >= 1e6 ? `€${fmt(v / 1e6, 1)}m` : v >= 1e4 ? `€${fmt(v / 1e3, 0)}k` : `€${fmt(v)}`);
  const emwh = (v) => (v == null || !isFinite(v) ? "–" : `€${fmt(v, 2)}/MWh`);
  const kshort = (v) => (Math.abs(v) >= 1000 ? `${fmt(v / 1000, 1)}k` : fmt(v));
  const fmtDate = (d) => new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  const fmtMonth = (ym) => new Date(ym + "-15T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric", timeZone: "UTC" });
  const fmtHour = (ms) => new Date(ms).toLocaleString("en-GB", { timeZone: "Europe/Brussels", day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const dirLabel = (d) => d.replace("_", " → ");
  const rev = (d) => d.split("_").reverse().join("_");
  const borderOf = (d) => (BORDERS.includes(d) ? d : rev(d));

  const dstCache = {};
  function dstBounds(y) {
    if (dstCache[y]) return dstCache[y];
    const lastSun = (m) => { const d = new Date(Date.UTC(y, m + 1, 0)); return Date.UTC(y, m, d.getUTCDate() - d.getUTCDay(), 1); };
    return (dstCache[y] = [lastSun(2), lastSun(9)]);
  }
  function offsetH(ms) { const y = new Date(ms).getUTCFullYear(), [a, b] = dstBounds(y); return ms >= a && ms < b ? 2 : 1; }
  function hexRgb(h) { const n = parseInt(h.slice(1), 16); return [n >> 16, (n >> 8) & 255, n & 255]; }
  function mix(a, b, t) { const A1 = hexRgb(a), B1 = hexRgb(b); return "#" + A1.map((x, i) => Math.round(x + (B1[i] - x) * t).toString(16).padStart(2, "0")).join(""); }
  function ramp(arr, t) { t = Math.max(0, Math.min(1, t)); const x = t * (arr.length - 1), i = Math.min(arr.length - 2, Math.floor(x)); return mix(arr[i], arr[i + 1], x - i); }
  function niceMax(v) { if (!(v > 0)) return 1; const p = 10 ** Math.floor(Math.log10(v)); for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (m * p >= v) return m * p; return 10 * p; }
  const rgba = (hex, a) => { const [r, g, b] = hexRgb(hex); return `rgba(${r},${g},${b},${a})`; };

  // ---------- data ----------
  const get = (u) => fetch(u, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(`${u}: ${r.status}`); return r.json(); });
  const KEYS = () => ({ atc: DIRS, neg: DIRS, init: DIRS, sx: DIRS, cong: DIRS, ps: BORDERS, ci: BORDERS, np: META.zones, mnpmin: META.zones, mnpmax: META.zones });
  const PARENT = { neg: "atc", cong: "ps" };   // a category missing from a file is all zero where its parent has data

  async function loadGeo() {
    [GEO, CONTEXT, BORD] = await Promise.all([get("data/core_zones.geojson"), get("data/context.geojson").catch(() => null), get("data/borders.json")]);
  }
  async function loadMeta() {
    META = await get("data/meta.json");
    BORDERS = META.borders; DIRS = BORDERS.flatMap((b) => [b, rev(b)]);
    T0 = Date.parse(META.first); N = Math.round((Date.parse(META.last) - T0) / H) + 1;
    dayKey = new Array(N); localHour = new Uint8Array(N); days = []; dayStart = [];
    for (let i = 0; i < N; i++) {
      const ms = T0 + i * H, l = new Date(ms + offsetH(ms) * H), k = l.toISOString().slice(0, 10);
      dayKey[i] = k; localHour[i] = l.getUTCHours();
      if (!days.length || days[days.length - 1] !== k) { days.push(k); dayStart.push(i); }
    }
    dayStart.push(N);
    lastAll = {};
    for (const s of SK) {
      const av = META.stages[s] && META.stages[s].avail; if (!av) continue;
      const main = av.atc || av.sx; if (!main) continue;
      const hi = Math.round((Date.parse(main[1]) - T0) / H);
      lastAll[s] = days.indexOf(dayKey[Math.max(0, Math.min(N - 1, hi))]);
    }
  }
  function loadYear(s, y) {
    loaded[s] = loaded[s] || {};
    if (loaded[s][y]) return loaded[s][y];
    return (loaded[s][y] = get(`data/${s}/${y}.json`).then((f) => {
      const D = (DATA[s] = DATA[s] || {}), A = (AV[s] = AV[s] || {});
      const off = Math.round((Date.parse(f.start) - T0) / H), n = f.n, keys = KEYS();
      const masks = {};
      for (const cat of Object.keys(keys)) {
        if (!f[cat]) continue;
        const m = new Uint8Array(n);
        for (const arr of Object.values(f[cat])) for (let j = 0; j < n; j++) if (arr[j] != null) m[j] = 1;
        masks[cat] = m;
      }
      for (const [cat, par] of Object.entries(PARENT)) if ((!masks[cat] || !masks[cat].some(Boolean)) && masks[par]) { masks[cat] = masks[par]; f[cat] = f[cat] || {}; }
      for (const [cat, m] of Object.entries(masks)) {
        const av = (A[cat] = A[cat] || new Uint8Array(N)), dc = (D[cat] = D[cat] || {});
        for (let j = 0; j < n; j++) if (m[j]) av[off + j] = 1;
        for (const key of keys[cat]) {
          const src = f[cat][key], dst = (dc[key] = dc[key] || new Float32Array(N).fill(NaN));
          for (let j = 0; j < n; j++) { const v = src ? src[j] : null; if (v != null) dst[off + j] = v; else if (m[j]) dst[off + j] = 0; }
        }
      }
    }));
  }
  async function ensure(r) {
    const y0 = +days[r.d0].slice(0, 4), y1 = +days[r.d1].slice(0, 4), jobs = [];
    for (const s of SK) for (const y of (META.stages[s] || { years: [] }).years) if (y >= y0 && y <= y1) jobs.push(loadYear(s, y));
    await Promise.all(jobs);
  }
  const arr = (s, cat, key) => (DATA[s] && DATA[s][cat] && DATA[s][cat][key]) || null;
  const avl = (s, cat) => (AV[s] && AV[s][cat]) || null;

  // ---------- periods ----------
  const endDay = () => (lastAll[state.stage] != null && lastAll[state.stage] >= 0 ? lastAll[state.stage] : days.length - 1);
  function resolvePeriod(p) {
    const n = days.length, end = endDay();
    const first = (d) => days.findIndex((x) => x >= d);
    const last = (d) => { for (let i = n - 1; i >= 0; i--) if (days[i] <= d) return i; return -1; };
    let d0 = 0, d1 = end, label = "All time";
    if (p.startsWith("last")) { const k = +p.slice(4); d0 = Math.max(0, end - k + 1); label = k === 365 ? "Last 12 months" : k === 1 ? "Latest day" : `Last ${k} days`; }
    else if (p.startsWith("y")) { const y = p.slice(1); d0 = first(`${y}-01-01`); d1 = Math.min(end, last(`${y}-12-31`)); label = y; }
    else if (p.startsWith("m")) { const m = p.slice(1); d0 = first(`${m}-01`); d1 = Math.min(end, last(`${m}-31`)); label = fmtMonth(m); }
    else if (p.startsWith("c")) { const [a, b] = p.slice(1).split("_"); d0 = first(a); d1 = Math.min(end, last(b)); label = d0 === d1 ? "Day" : "Custom"; }
    if (d0 < 0 || d1 < 0 || d1 < d0) { d0 = Math.max(0, end - 29); d1 = end; label = "Last 30 days"; }
    return { d0, d1, h0: dayStart[d0], h1: dayStart[d1 + 1] - 1, label, from: days[d0], to: days[d1], ndays: d1 - d0 + 1 };
  }
  function shiftPeriod(dir) {
    const p = state.period, r = resolvePeriod(p), end = endDay();
    if (p.startsWith("m")) {
      const [y, m] = p.slice(1).split("-").map(Number), k = new Date(Date.UTC(y, m - 1 + dir, 15)).toISOString().slice(0, 7);
      if (k >= days[0].slice(0, 7) && k <= days[end].slice(0, 7)) setPeriod("m" + k);
      return;
    }
    if (p.startsWith("y")) { const y = +p.slice(1) + dir; if (y >= +days[0].slice(0, 4) && y <= +days[end].slice(0, 4)) setPeriod("y" + y); return; }
    const len = r.ndays;
    let d0 = r.d0 + dir * len, d1 = r.d1 + dir * len;
    if (d0 < 0) { d0 = 0; d1 = len - 1; }
    if (d1 > end) { d1 = end; d0 = Math.max(0, d1 - len + 1); }
    setPeriod(`c${days[d0]}_${days[d1]}`);
  }
  function setPeriod(p) { state.period = p; render(); }

  // ---------- statistics ----------
  function dirStats(s, d, h0, h1) {
    const atc = arr(s, "atc", d), aA = avl(s, "atc"), neg = arr(s, "neg", d), init = arr(s, "init", d);
    const sx = arr(s, "sx", d), aS = avl(s, "sx"), cg = arr(s, "cong", d), aC = avl(s, "cong");
    const b = borderOf(d), sign = b === d ? 1 : -1, ps = arr(s, "ps", b), aP = avl(s, "ps");
    let nA = 0, sA = 0, sN = 0, sI = 0, nI = 0, nS = 0, sS = 0, mS = 0, mSat = -1, sAb = 0, sSb = 0, nC = 0, sC = 0, nP = 0, sP = 0, sPc = 0, nPc = 0;
    for (let i = h0; i <= h1; i++) {
      const okA = aA && aA[i] && atc, okS = aS && aS[i] && sx;
      if (okA) { nA++; sA += atc[i]; if (neg) sN += neg[i]; }
      if (init && init[i] === init[i]) { nI++; sI += init[i]; }
      if (okS) { nS++; sS += sx[i]; if (sx[i] > mS) { mS = sx[i]; mSat = i; } }
      if (okA && okS) { sAb += atc[i]; sSb += sx[i]; }
      if (aC && aC[i] && cg) { nC++; sC += cg[i]; }
      if (aP && aP[i] && ps) { nP++; const v = Math.max(0, sign * ps[i]); sP += v; if (v > 0.01) { sPc += v; nPc++; } }
    }
    return {
      nA, nS, atc: nA ? sA / nA : NaN, neg: nA ? sN / (4 * nA) : NaN, init: nI ? sI / nI : NaN,
      sx: nS ? sS / nS : NaN, maxSx: nS ? mS : NaN, maxSxAt: mSat, util: sAb > 0 ? sSb / sAb : NaN,
      cong: nC ? sC / (4 * nC) : NaN, spread: nP ? sP / nP : NaN, spreadCong: nPc ? sPc / nPc : NaN,
    };
  }
  function prevStage(s, h0, h1) {
    for (const p of PREV[s] || []) { const a = avl(p, "atc"); if (a) for (let i = h0; i <= h1; i++) if (a[i]) return p; }
    return null;
  }
  function delta(s, p, d, h0, h1) {   // mean ATC change from the previous calculation, same hours
    const a = arr(s, "atc", d), b = arr(p, "atc", d), aa = avl(s, "atc"), ab = avl(p, "atc");
    if (!a || !b) return NaN;
    let n = 0, t = 0;
    for (let i = h0; i <= h1; i++) if (aa[i] && ab[i]) { n++; t += a[i] - b[i]; }
    return n ? t / n : NaN;
  }
  function borderCI(s, b, h0, h1) {
    const c = arr(s, "ci", b), a = avl(s, "ci"); if (!c) return NaN;
    let t = 0, n = 0; for (let i = h0; i <= h1; i++) if (a[i]) { t += c[i]; n++; }
    return n ? t : NaN;
  }
  function zoneStats(s, z, h0, h1) {
    const np = arr(s, "np", z), aN = avl(s, "np"), mn = arr(s, "mnpmin", z), mx = arr(s, "mnpmax", z), aM = avl(s, "mnpmin");
    let n = 0, t = 0, m = 0, a = 0, b = 0;
    for (let i = h0; i <= h1; i++) { if (np && aN[i]) { n++; t += np[i]; } if (mn && aM[i] && mn[i] === mn[i] && mx[i] === mx[i]) { m++; a += mn[i]; b += mx[i]; } }
    return { np: n ? t / n : NaN, mi: m ? -a / m : NaN, mx: m ? b / m : NaN };
  }

  // ---------- process strip ----------
  function buildStrip() {
    const cells = [`<div class="step ref" aria-disabled="true"><span class="when">D-1 12:00</span><span class="name">Day-ahead</span><span class="cap">SDAC, flow-based</span></div>`]
      .concat(STAGES.map((s, i) => `<button class="step" role="tab" data-s="${s.k}" title="${s.name} · capacity ${s.cap} (key ${i + 1})">
        <span class="key">${i + 1}</span><span class="when">${s.when}</span>
        <span class="name">${s.name}<span class="tag">${s.kind === "auction" ? "auction" : "SIDC"}</span></span>
        <span class="cap">capacity: ${s.cap}</span></button>`));
    $("#strip").innerHTML = cells.join("") + `<div class="day-split" id="day-split"><span>delivery day D →</span></div>`;
    $("#strip").querySelectorAll("button.step").forEach((b) => b.addEventListener("click", () => setStage(b.dataset.s)));
    const place = () => { const c = $('#strip [data-s="c"]'); $("#day-split").style.left = `${c.offsetLeft - 1}px`; };
    addEventListener("resize", place); requestAnimationFrame(place);
  }
  function renderStrip(r) {
    const s = ST[state.stage];
    $("#strip").querySelectorAll("button.step").forEach((b) => { b.classList.toggle("on", b.dataset.s === s.k); b.setAttribute("aria-selected", b.dataset.s === s.k); });
    const hasCap = !!avl(s.k, "atc"), hasIda = !!(s.ida && avl(s.k, "sx"));
    let cover = "";
    if (!hasCap && !hasIda) cover = `<p class="note">No data for this step in the selected period.</p>`;
    else if (!hasCap) cover = `<p class="note">No capacity published for this step in the selected period; only auction results are shown.</p>`;
    $("#explain").innerHTML = `<div><p>${s.text}</p>${cover}</div>
      <dl class="facts"><dt>Capacity</dt><dd>${s.calc}</dd><dt>Allocation</dt><dd>${s.ida ? `Intraday auction IDA${s.ida} at ${s.when.replace("D-1", "").replace("D ", "")} ${s.when.startsWith("D-1") ? "D-1" : "D"}` : "Continuous trading (SIDC), no auction"}</dd>
        <dt>Delivery covered</dt><dd>${s.deliv}</dd><dt>Data in JAO from</dt><dd>${s.from}</dd></dl>`;
    void r;
  }
  function setStage(k) { state.stage = k; if (META) render(); }

  // ---------- map ----------
  function buildMap() {
    map = L.map("map", { zoomSnap: 0.25, minZoom: 4, maxZoom: 8, scrollWheelZoom: false, maxBounds: [[30, -20], [66, 45]] });
    map.attributionControl.addAttribution("Borders: Natural Earth · Data: JAO");
    if (CONTEXT) L.geoJSON(CONTEXT, { interactive: false, style: { weight: 0.8, color: css("--surface"), fillColor: css("--land"), fillOpacity: 1 } }).addTo(map);
    zoneLayer = L.geoJSON(GEO, {
      style: () => ({ weight: 1, color: dark ? "#191919" : "#ffffff", fillOpacity: 0.85, fillColor: MID }),
      onEachFeature: (f, layer) => {
        const z = f.properties.zone; zoneShapes[z] = layer; labelPts[z] = f.properties.label;
        layer.on("click", () => { if (!META) return; state.zone = state.zone === z ? "" : z; render(); });
        layer.on("mouseover", () => layer.setStyle({ weight: 2.5 }));
        layer.on("mouseout", () => layer.setStyle({ weight: z === state.zone ? 2.5 : 1 }));
      },
    }).addTo(map);
    map.fitBounds(zoneLayer.getBounds(), { padding: [6, 6] });
    labelLayer = L.layerGroup().addTo(map);
    arrowLayer = L.layerGroup().addTo(map);
    map.on("zoomend", () => cur && renderArrows(cur));
  }
  const ZM = {
    np: { label: "Mean IDA net position", ok: (s) => !!ST[s].ida },
    mx: { label: "Max export allowed by the flow-based domain", ok: (s) => s !== "a" },
    mi: { label: "Max import allowed by the flow-based domain", ok: (s) => s !== "a" },
    none: { label: "", ok: () => true },
  };
  const BM = {
    atc: { label: "ATC offered", ok: () => true, val: (x) => x.atc, fmt: (v) => kshort(v), full: (v) => mw(v) },
    sx: { label: "Allocated in the auction", ok: (s) => !!ST[s].ida, val: (x) => x.sx, fmt: (v) => kshort(v), full: (v) => mw(v) },
    util: { label: "Utilisation (allocated ÷ ATC)", ok: (s) => !!ST[s].ida, val: (x) => x.util, fmt: (v) => pct(v), full: (v) => pct(v, 1) },
    cong: { label: "Share of quarter-hours congested", ok: (s) => !!ST[s].ida, val: (x) => x.cong, fmt: (v) => pct(v), full: (v) => pct(v, 1) },
  };
  function renderZones(r, zs) {
    const s = state.stage, zm = state.zm;
    const vals = Object.values(zs).map((x) => x[zm]).filter(isFinite);
    const max = zm === "np" ? niceMax(Math.max(1, ...vals.map(Math.abs))) : niceMax(Math.max(1, ...vals));
    labelLayer.clearLayers();
    for (const [z, layer] of Object.entries(zoneShapes)) {
      const x = zs[z], v = zm === "none" ? NaN : x[zm], t = isFinite(v) ? v / max : 0;
      const fill = zm === "none" || !isFinite(v) ? (zm === "none" ? css("--surface-2") || MID : "#cccccc")
        : zm === "np" ? ramp(v >= 0 ? BLUE : RED, Math.abs(t)) : ramp(zm === "mx" ? BLUE : RED, t);
      const filtered = state.zone && state.zone !== z;
      layer.setStyle({ fillColor: fill, fillOpacity: filtered ? 0.35 : 0.85, weight: z === state.zone ? 2.5 : 1, color: z === state.zone ? css("--text") : dark ? "#191919" : "#ffffff" });
      layer.unbindTooltip();
      const parts = [`<b>${NAMES[z]}</b>`];
      if (isFinite(x.np)) parts.push(`IDA${ST[s].ida} net position ${mw(x.np, true)} (mean)`);
      if (isFinite(x.mx)) parts.push(`FB domain: max export ${mw(x.mx)}, max import ${mw(x.mi)}`);
      parts.push(`<span style="opacity:.7">Click to show only its borders</span>`);
      layer.bindTooltip(parts.join("<br>"), { sticky: true });
      const light = Math.abs(t) > 0.62;
      const val = zm === "none" || !isFinite(v) ? "" : `<br><span class="val">${zm === "np" ? mw(v, true) : mw(v)}</span>`;
      L.marker(labelPts[z], { interactive: false, icon: L.divIcon({ className: "", iconSize: [0, 0],
        html: `<div class="zone-label${light ? " light" : ""}">${zshort(z)}${val}</div>` }) }).addTo(labelLayer);
    }
    return { max, label: ZM[zm].label };
  }
  function renderArrows(c) {
    const { ds, s } = c, m = BM[state.bm];
    arrowLayer.clearLayers();
    const vals = DIRS.map((d) => m.val(ds[d])).filter(isFinite);
    const max = state.bm === "util" || state.bm === "cong" ? Math.max(0.05, Math.min(1.2, Math.max(...vals))) : niceMax(Math.max(1, ...vals));
    c.arrowMax = max;
    const arrowC = css("--arrow"), halo = css("--halo"), acc = css("--accent"), cands = [];
    for (const d of DIRS) {
      const [a, b] = d.split("_"), bk = borderOf(d), anchor = BORD[bk] && BORD[bk].at;
      if (!anchor) continue;
      const v = m.val(ds[d]), pa = map.latLngToContainerPoint(labelPts[zoneOf(a)]), pb = map.latLngToContainerPoint(labelPts[zoneOf(b)]);
      const ang = Math.atan2(pb.y - pa.y, pb.x - pa.x), deg = (ang * 180) / Math.PI;
      const w = isFinite(v) ? 1.5 + 9 * Math.max(0, Math.min(1, v / max)) : 0;
      const off = 7, nx = -Math.sin(ang), ny = Math.cos(ang);           // right-hand side of the direction of travel
      const ap = map.latLngToContainerPoint(anchor);
      const px = ap.x + nx * off, py = ap.y + ny * off;
      const sel = d === state.dir, len = 34, col = sel ? acc : arrowC;
      const faded = state.zone && a !== zshort(state.zone).slice(0, 2) && b !== zshort(state.zone).slice(0, 2);
      const head = Math.max(6, w * 1.05), body = len / 2 - head;
      const path = w ? `M${-len / 2},${-w / 2} L${body},${-w / 2} L${body},${-w / 2 - head * 0.45} L${len / 2},0 L${body},${w / 2 + head * 0.45} L${body},${w / 2} L${-len / 2},${w / 2} Z`
        : `M${-len / 2},0 L${len / 2},0`;
      const html = `<svg width="80" height="80" viewBox="-40 -40 80 80" style="position:absolute;left:${px - 40}px;top:${py - 40}px;transform:rotate(${deg}deg);opacity:${faded ? 0.25 : 1}">
        <path d="${path}" fill="${w ? col : "none"}" stroke="${w ? halo : col}" stroke-width="${w ? 1.2 : 1}" ${w ? "" : 'stroke-dasharray="2 3"'} data-d="${d}"/></svg>`;
      const pt = map.containerPointToLatLng([0, 0]);
      const mk = L.marker(pt, { icon: L.divIcon({ className: "barrow", iconSize: [0, 0], html }), keyboard: false }).addTo(arrowLayer);
      const el = mk.getElement().querySelector("path");
      el.addEventListener("click", (e) => { e.stopPropagation(); selectDir(d); });
      el.addEventListener("mousemove", (e) => showTip(e, d, c));
      el.addEventListener("mouseleave", hideTip);
      if (isFinite(v) && (v >= max * 0.04 || sel) && !faded) {
        const lo = off + w / 2 + 9;
        cands.push({ v: sel ? Infinity : v, sel, txt: m.fmt(v), x: ap.x + nx * lo + Math.cos(ang) * 4, y: ap.y + ny * lo + Math.sin(ang) * 4 });
      }
    }
    // labels: biggest values first, skip any that would overlap one already placed
    const placed = [];
    for (const l of cands.sort((p, q) => q.v - p.v)) {
      const hw = 3.5 * l.txt.length + 5, hh = 8;
      if (placed.some((o) => Math.abs(o.x - l.x) < o.hw + hw && Math.abs(o.y - l.y) < hh * 2)) continue;
      placed.push({ x: l.x, y: l.y, hw });
      L.marker(map.containerPointToLatLng([l.x, l.y]), { interactive: false, icon: L.divIcon({ className: "", iconSize: [0, 0], html: `<div class="blabel${l.sel ? " sel" : ""}">${l.txt}</div>` }) }).addTo(arrowLayer);
    }
  }
  function showTip(e, d, c) {
    const s = c.s, x = c.ds[d], tip = $("#tip"), ida = ST[s].ida;
    const rows = [`<b>${dirLabel(d)}</b> · ${ST[s].name} (${ST[s].cap})`, `ATC offered ${mw(x.atc)}${x.neg > 0 ? ` · ATC &lt; 0 in ${pct(x.neg)} of MTUs` : ""}`];
    if (ida) rows.push(`Allocated ${mw(x.sx)} · utilisation ${pct(x.util)}`, `Congested ${pct(x.cong)} of quarter-hours · spread ${emwh(x.spread)}`);
    rows.push(`<span style="opacity:.7">Click for details</span>`);
    tip.innerHTML = rows.join("<br>"); tip.hidden = false;
    tip.style.left = `${Math.min(innerWidth - 300, e.clientX + 14)}px`; tip.style.top = `${e.clientY + 14}px`;
  }
  function hideTip() { $("#tip").hidden = true; }
  function renderLegend(zl, c) {
    const m = BM[state.bm], max = c.arrowMax;
    const zpart = state.zm === "none" ? "" : state.zm === "np"
      ? `<div>${zl.label}</div><div class="bar" style="background:linear-gradient(90deg,${[...RED].reverse().concat(BLUE.slice(1)).join(",")})"></div>
         <div class="ticks"><span>${mw(-zl.max)}</span><span>0</span><span>${mw(zl.max, true)}</span></div><div class="ends"><span>◀ import</span><span>export ▶</span></div>`
      : `<div>${zl.label}</div><div class="bar" style="background:linear-gradient(90deg,${(state.zm === "mx" ? BLUE : RED).join(",")})"></div>
         <div class="ticks"><span>0</span><span>${mw(zl.max)}</span></div>`;
    const ar = (w) => `<svg width="30" height="14"><path d="M0,${7 - w / 2} L20,${7 - w / 2} L20,${7 - w / 2 - 3} L30,7 L20,${7 + w / 2 + 3} L20,${7 + w / 2} L0,${7 + w / 2} Z" fill="${css("--arrow")}"/></svg>`;
    $("#legend").innerHTML = `${zpart}<div class="row2">Arrows: ${m.label}, per direction</div>
      <div class="arrow-key">${ar(2.5)}<span>0</span>${ar(7)}<span>${m.full(max / 2)}</span>${ar(10.5)}<span>${m.full(max)}</span></div>`;
  }

  // ---------- table ----------
  function renderTable(c) {
    const { s, ds, r } = c, ida = !!ST[s].ida, hasInit = s === "a", pv = c.prev;
    let rows = DIRS.map((d) => ({ d, x: ds[d] })).filter((o) => isFinite(o.x.atc) || isFinite(o.x.sx));
    if (state.zone) { const zz = zshort(state.zone).slice(0, 2); rows = rows.filter((o) => o.d.split("_").includes(zz)); }
    const key = state.sortKey, dirn = state.sortDir;
    const val = (o) => (key === "dir" ? o.d : key === "delta" ? c.dl[o.d] : o.x[key]);
    rows.sort((p, q) => { let a = val(p), b = val(q); if (!(a === a)) a = -Infinity; if (!(b === b)) b = -Infinity; return (a > b ? 1 : a < b ? -1 : 0) * dirn; });
    const cols = [["dir", "Direction"], ["atc", "ATC offered", "mean ATC published by " + ST[s].cap]];
    if (hasInit) cols.push(["init", "Before validation", "leftover ATC after SDAC as first computed, before TSO validation"]);
    if (pv) cols.push(["delta", `Δ vs ${ST[pv].cap}`, `mean change of the ATC compared with ${ST[pv].cap}, same hours`]);
    if (ida) cols.push(["sx", "Allocated", `mean IDA${ST[s].ida} scheduled exchange`], ["util", "Util.", "allocated ÷ ATC offered"], ["cong", "Congested", "share of quarter-hours with a positive price spread in this direction"], ["spread", "Spread", "mean positive IDA price spread in this direction"]);
    cols.push(["neg", "ATC < 0", "share of MTUs where the published ATC was negative"]);
    const amax = Math.max(1, ...rows.map((o) => o.x.atc).filter(isFinite));
    const th = ([k, l, t]) => `<th data-k="${k}" title="${t || ""}">${l}${state.sortKey === k ? (state.sortDir > 0 ? " ▲" : " ▼") : ""}</th>`;
    const cell = (k, o) => {
      const x = o.x;
      switch (k) {
        case "dir": return `<td>${dirLabel(o.d)}</td>`;
        case "atc": return `<td class="bar-cell"><i style="width:${isFinite(x.atc) ? (100 * x.atc) / amax : 0}%"></i>${mw(x.atc)}</td>`;
        case "init": return `<td class="dim">${mw(x.init)}</td>`;
        case "delta": return `<td>${mw(c.dl[o.d], true)}</td>`;
        case "sx": return `<td>${mw(x.sx)}</td>`;
        case "util": return `<td>${pct(x.util)}</td>`;
        case "cong": return `<td>${pct(x.cong)}</td>`;
        case "spread": return `<td>${isFinite(x.spread) ? `€${fmt(x.spread, 1)}` : "–"}</td>`;
        case "neg": return `<td class="${x.neg > 0 ? "" : "dim"}">${pct(x.neg)}</td>`;
      }
      return "<td></td>";
    };
    $("#table").innerHTML = `<thead><tr>${cols.map(th).join("")}</tr></thead><tbody>` +
      rows.map((o) => `<tr data-d="${o.d}" class="${o.d === state.dir ? "sel" : ""}">${cols.map(([k]) => cell(k, o)).join("")}</tr>`).join("") + "</tbody>";
    $("#table").querySelectorAll("th").forEach((h) => h.addEventListener("click", () => {
      const k = h.dataset.k; state.sortDir = state.sortKey === k ? -state.sortDir : k === "dir" ? 1 : -1; state.sortKey = k; renderTable(c);
    }));
    $("#table").querySelectorAll("tbody tr").forEach((tr) => tr.addEventListener("click", () => selectDir(tr.dataset.d)));
    c.order = rows.map((o) => o.d);
    $("#table-title").textContent = `${ST[s].name} · capacity ${ST[s].cap}${state.zone ? ` · ${zshort(state.zone)} borders` : ""}`;
    $("#filter-row").innerHTML = `Zone: <button data-z="" class="${state.zone ? "" : "on"}">All</button>` +
      META.zones.map((z) => `<button data-z="${z}" class="${state.zone === z ? "on" : ""}">${zshort(z)}</button>`).join("");
    $("#filter-row").querySelectorAll("button").forEach((b) => b.addEventListener("click", () => { state.zone = b.dataset.z; render(); }));
    const tot = (k) => DIRS.reduce((t, d) => t + (isFinite(ds[d][k]) ? ds[d][k] : 0), 0);
    const ci = BORDERS.reduce((t, b) => t + (isFinite(c.ci[b]) ? c.ci[b] : 0), 0);
    const anyA = DIRS.some((d) => isFinite(ds[d].atc));
    $("#core-summary").textContent = [anyA ? `ATC offered on all borders ${fmt(tot("atc") / 1000, 1)} GW` : "no capacity published",
      ida ? `allocated ${mw(tot("sx"))}` : "", ida && ci ? `congestion income ${eur(ci)}` : ""].filter(Boolean).join(" · ");
    $("#table-note").innerHTML = `Means over the hours with data in the period (MW). ${ida ? "Utilisation: allocated ÷ ATC. Congested: quarter-hours with a positive price spread in that direction. " : ""}` +
      `Click a row or an arrow for details; ↑/↓ move through the rows, S flips the direction, 1–5 switch the step.`;
  }

  // ---------- direction detail ----------
  function chartColors() { return { acc: css("--accent"), text2: css("--text-2"), border: css("--border"), text: css("--text"), imp: css("--imp") }; }
  function mkChart(id, cfg) { if (charts[id]) charts[id].destroy(); charts[id] = new Chart($(id), cfg); return charts[id]; }
  const baseScales = (c, xcfg = {}) => ({
    x: { grid: { display: false }, ticks: { color: c.text2, maxRotation: 0, autoSkip: true }, ...xcfg },
    y: { grid: { color: (ctx) => (ctx.tick.value === 0 ? c.text2 : c.border) }, ticks: { color: c.text2, callback: (v) => fmt(v) }, beginAtZero: true },
  });

  function renderDetail(c) {
    const { s, r } = c, d = state.dir, st = ST[s], x = c.ds[d], b = borderOf(d), col = chartColors();
    $("#dir-title").textContent = `${dirLabel(d)} · ${st.name} (capacity ${st.cap})`;
    const tile = (k, v, sub = "", na = false) => `<div class="stat"><div class="k">${k}</div><div class="v${na ? " na" : ""}">${v}</div>${sub ? `<div class="k">${sub}</div>` : ""}</div>`;
    let tiles = tile("ATC offered", mw(x.atc), `mean, ${st.cap}`, !isFinite(x.atc));
    if (s === "a") tiles += tile("Before validation", mw(x.init), "leftover after SDAC");
    if (c.prev) tiles += tile(`Δ vs ${ST[c.prev].cap}`, mw(c.dl[d], true), "same hours");
    tiles += tile("ATC < 0", pct(x.neg, 1), "share of MTUs");
    if (st.ida) {
      tiles += tile(`Allocated in IDA${st.ida}`, mw(x.sx), "mean") + tile("Largest allocation", mw(x.maxSx), x.maxSxAt >= 0 ? fmtHour(T0 + x.maxSxAt * H) : "") +
        tile("Utilisation", pct(x.util, 1), "allocated ÷ ATC") + tile("Congested", pct(x.cong, 1), "of quarter-hours") +
        tile("Spread when congested", emwh(x.spreadCong), `mean over all hours ${emwh(x.spread)}`) +
        tile("Congestion income", eur(c.ci[b]), `${b.replace("_", "–")}, both directions`);
    }
    $("#dir-stats").innerHTML = tiles;
    $("#border-sel").innerHTML = DIRS.map((k) => `<option value="${k}" ${k === d ? "selected" : ""}>${dirLabel(k)}</option>`).join("");

    // time series: ATC of every calculation + allocation of this auction
    const hourly = r.ndays <= 62, pts = {}, alloc = [];
    for (const k of SK) pts[k] = [];
    const push = (x0, get) => { for (const k of SK) pts[k].push({ x: x0, y: get(k) }); };
    const aS = avl(s, "sx"), sxa = arr(s, "sx", d);
    if (hourly) {
      for (let i = r.h0; i <= r.h1; i++) {
        const x0 = T0 + i * H;
        push(x0, (k) => { const a = arr(k, "atc", d), m = avl(k, "atc"); return a && m[i] ? a[i] : null; });
        alloc.push({ x: x0, y: sxa && aS[i] ? sxa[i] : null });
      }
    } else {
      for (let dd = r.d0; dd <= r.d1; dd++) {
        const x0 = Date.parse(days[dd] + "T12:00:00Z"), i0 = dayStart[dd], i1 = dayStart[dd + 1];
        push(x0, (k) => { const a = arr(k, "atc", d), m = avl(k, "atc"); if (!a) return null; let t = 0, n = 0; for (let i = i0; i < i1; i++) if (m[i]) { t += a[i]; n++; } return n ? t / n : null; });
        let t = 0, n = 0; if (sxa) for (let i = i0; i < i1; i++) if (aS[i]) { t += sxa[i]; n++; }
        alloc.push({ x: x0, y: n ? t / n : null });
      }
    }
    const datasets = [];
    if (st.ida && sxa) datasets.push({ label: `Allocated in IDA${st.ida}`, data: alloc, borderColor: col.text, backgroundColor: rgba(dark ? "#ffffff" : "#191919", 0.18), borderWidth: 1, pointRadius: 0, fill: "origin", order: 9, spanGaps: false });
    for (const k of SK) if (pts[k].some((p) => p.y != null)) datasets.push({
      label: `ATC ${ST[k].cap}${k === s ? " ◀" : ""}`, data: pts[k], borderColor: ST[k].color, borderWidth: k === s ? 2.4 : 1.2,
      borderDash: k === s ? [] : [4, 3], pointRadius: 0, spanGaps: false, order: k === s ? 0 : 1, hidden: false,
    });
    $("#series-title").textContent = `${dirLabel(d)}: ATC of every calculation${st.ida ? ` and IDA${st.ida} allocation` : ""} (${hourly ? "hourly" : "daily mean"})`;
    $("#series-note").textContent = `Thick line: the step selected above. Click a legend entry to hide it. Drag across the chart to zoom, Shift + drag to pan.${hourly ? "" : " Periods longer than two months are shown as daily means of the hours each calculation covers."}`;
    const xmin = alloc.length ? alloc[0].x : 0, xmax = alloc.length ? alloc[alloc.length - 1].x : 1;
    const xFmt = (v) => new Date(v).toLocaleString("en-GB", { timeZone: "Europe/Brussels", day: "numeric", month: "short", ...(hourly && r.ndays <= 3 ? { hour: "2-digit", minute: "2-digit" } : {}), ...(r.ndays > 400 ? { year: "2-digit" } : {}) });
    mkChart("#c-series", {
      type: "line", data: { datasets },
      options: { responsive: true, maintainAspectRatio: false, animation: false, parsing: false, normalized: true,
        interaction: { mode: "nearest", axis: "x", intersect: false },
        plugins: {
          legend: { labels: { color: col.text, boxWidth: 14, sort: (a, b) => a.datasetIndex - b.datasetIndex } },
          decimation: { enabled: true, algorithm: "lttb", samples: 1500 },
          tooltip: { callbacks: { title: (it) => (hourly ? fmtHour(it[0].parsed.x) : fmtDate(new Date(it[0].parsed.x).toISOString().slice(0, 10))), label: (it) => `${it.dataset.label.replace(" ◀", "")}: ${mw(it.parsed.y)}` } },
          zoom: { limits: { x: { min: xmin, max: xmax } }, pan: { enabled: true, mode: "x", modifierKey: "shift" },
            zoom: { drag: { enabled: true, backgroundColor: "rgba(27,100,190,0.12)" }, mode: "x" } },
        },
        scales: baseScales(col, { type: "linear", min: xmin, max: xmax, ticks: { color: col.text2, maxRotation: 0, maxTicksLimit: 9, ...(r.ndays <= 3 ? { stepSize: (r.ndays === 1 ? 3 : 12) * H } : {}), callback: (v) => xFmt(v) } }) },
    });

    // ATC by hour of day per calculation
    const hrs = [...Array(24).keys()], byStage = [];
    for (const k of SK) {
      const a = arr(k, "atc", d), m = avl(k, "atc"); if (!a) continue;
      const t = new Array(24).fill(0), n = new Array(24).fill(0);
      for (let i = r.h0; i <= r.h1; i++) if (m[i]) { t[localHour[i]] += a[i]; n[localHour[i]]++; }
      if (n.some(Boolean)) byStage.push({ label: ST[k].cap, data: t.map((v, h) => (n[h] ? v / n[h] : null)), borderColor: ST[k].color, backgroundColor: ST[k].color,
        borderWidth: k === s ? 2.6 : 1.4, pointRadius: k === s ? 2 : 0, spanGaps: false });
    }
    if (st.ida && sxa) {
      const t = new Array(24).fill(0), n = new Array(24).fill(0);
      for (let i = r.h0; i <= r.h1; i++) if (aS[i]) { t[localHour[i]] += sxa[i]; n[localHour[i]]++; }
      byStage.push({ type: "bar", label: `Allocated IDA${st.ida}`, data: t.map((v, h) => (n[h] ? v / n[h] : null)), backgroundColor: rgba(dark ? "#ffffff" : "#191919", 0.18), borderWidth: 0, order: 9 });
    }
    mkChart("#c-stages", {
      type: "line", data: { labels: hrs.map((h) => String(h).padStart(2, "0")), datasets: byStage },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { color: col.text, boxWidth: 14 } }, tooltip: { callbacks: { title: (it) => `${it[0].label}:00–${it[0].label}:59`, label: (it) => `${it.dataset.label}: ${mw(it.parsed.y)}` } } },
        scales: baseScales(col) },
    });

    // auction (or capacity) by hour of day
    const hb = new Array(24).fill(0), hn = new Array(24).fill(0), hc = new Array(24).fill(0), hcn = new Array(24).fill(0);
    const cg = arr(s, "cong", d), aC = avl(s, "cong"), at = arr(s, "atc", d), aA = avl(s, "atc"), ng = arr(s, "neg", d);
    for (let i = r.h0; i <= r.h1; i++) {
      const h = localHour[i];
      if (st.ida) { if (sxa && aS[i]) { hb[h] += sxa[i]; hn[h]++; } if (cg && aC[i]) { hc[h] += cg[i] / 4; hcn[h]++; } }
      else if (at && aA[i]) { hb[h] += at[i]; hn[h]++; hc[h] += ng ? ng[i] / 4 : 0; hcn[h]++; }
    }
    $("#hour-title").textContent = st.ida ? `IDA${st.ida} by hour of day: allocation and congestion` : `${st.cap} by hour of day: ATC and negative ATCs`;
    $("#hour-note").textContent = st.ida ? "Bars: mean allocated (MW, left). Line: share of quarter-hours congested in this direction (right)." : "Bars: mean ATC offered (MW, left). Line: share of MTUs with a negative published ATC (right).";
    mkChart("#c-hour", {
      type: "bar",
      data: { labels: hrs.map((h) => String(h).padStart(2, "0")), datasets: [
        { type: "bar", label: st.ida ? "Allocated" : "ATC offered", data: hb.map((v, h) => (hn[h] ? v / hn[h] : null)), backgroundColor: st.color, borderRadius: 2, order: 2, yAxisID: "y" },
        { type: "line", label: st.ida ? "Congested" : "ATC < 0", data: hc.map((v, h) => (hcn[h] ? v / hcn[h] : null)), borderColor: col.text, borderWidth: 2, pointRadius: 2, order: 1, yAxisID: "y2" }] },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        plugins: { legend: { labels: { color: col.text, boxWidth: 14 } }, tooltip: { callbacks: { title: (it) => `${it[0].label}:00–${it[0].label}:59`, label: (it) => `${it.dataset.label}: ${it.dataset.yAxisID === "y2" ? pct(it.parsed.y, 1) : mw(it.parsed.y)}` } } },
        scales: { ...baseScales(col), y2: { position: "right", min: 0, suggestedMax: 0.5, grid: { display: false }, ticks: { color: col.text2, callback: (v) => pct(v) } } } },
    });

    // by month
    const mk = new Map();
    const ad = (k) => { let o = mk.get(k); if (!o) mk.set(k, (o = { a: 0, an: 0, x: 0, xn: 0, c: 0, cn: 0 })); return o; };
    for (let i = r.h0; i <= r.h1; i++) {
      const k = dayKey[i].slice(0, 7);
      if (at && aA[i]) { const o = ad(k); o.a += at[i]; o.an++; if (!st.ida) { o.c += ng ? ng[i] / 4 : 0; o.cn++; } }
      if (st.ida && sxa && aS[i]) { const o = ad(k); o.x += sxa[i]; o.xn++; }
      if (st.ida && cg && aC[i]) { const o = ad(k); o.c += cg[i] / 4; o.cn++; }
    }
    const months = [...mk.keys()].sort(), g = (k, f, n) => { const o = mk.get(k); return o[n] ? o[f] / o[n] : null; };
    const mds = [{ type: "bar", label: "ATC offered", data: months.map((k) => g(k, "a", "an")), backgroundColor: rgba(st.color, 0.45), borderRadius: 2, order: 3, yAxisID: "y" }];
    if (st.ida) mds.push({ type: "bar", label: `Allocated IDA${st.ida}`, data: months.map((k) => g(k, "x", "xn")), backgroundColor: st.color, borderRadius: 2, order: 2, yAxisID: "y" });
    mds.push({ type: "line", label: st.ida ? "Congested" : "ATC < 0", data: months.map((k) => g(k, "c", "cn")), borderColor: col.text, borderWidth: 2, pointRadius: 2, order: 1, yAxisID: "y2" });
    $("#month-title").textContent = `${dirLabel(d)} by month · ${st.name}`;
    mkChart("#c-month", {
      type: "bar", data: { labels: months, datasets: mds },
      options: { responsive: true, maintainAspectRatio: false, animation: false, interaction: { mode: "index", intersect: false },
        onClick: (ev, els) => { if (els.length) setPeriod("m" + months[els[0].index]); },
        plugins: { legend: { labels: { color: col.text, boxWidth: 14 } }, tooltip: { callbacks: { title: (it) => fmtMonth(it[0].label), label: (it) => `${it.dataset.label}: ${it.dataset.yAxisID === "y2" ? pct(it.parsed.y, 1) : mw(it.parsed.y)}` } } },
        scales: { ...baseScales(col, { ticks: { color: col.text2, maxRotation: 0, autoSkip: true, callback: function (v) { const l = this.getLabelForValue(v); return months.length <= 14 ? fmtMonth(l).slice(0, 3) : l.slice(5) === "01" ? l.slice(0, 4) : ""; } } }),
          y2: { position: "right", min: 0, suggestedMax: 0.5, grid: { display: false }, ticks: { color: col.text2, callback: (v) => pct(v) } } } },
    });
  }

  function selectDir(d) { state.dir = d; render(); }

  // ---------- controls ----------
  function buildControls() {
    const end = Math.max(...Object.values(lastAll));
    const ys = [...new Set(days.slice(0, end + 1).map((d) => d.slice(0, 4)))];
    const ms = [...new Set(days.slice(0, end + 1).map((d) => d.slice(0, 7)))].reverse();
    $("#year").insertAdjacentHTML("beforeend", ys.map((y) => `<option value="y${y}">${y}</option>`).join(""));
    $("#month").insertAdjacentHTML("beforeend", ms.map((m) => `<option value="m${m}">${fmtMonth(m)}</option>`).join(""));
    for (const id of ["#from", "#to"]) { $(id).min = days[0]; $(id).max = days[end]; }
    document.querySelectorAll("#quick .chip").forEach((b) => b.addEventListener("click", () => setPeriod(b.dataset.p)));
    $("#year").addEventListener("change", (e) => e.target.value && setPeriod(e.target.value));
    $("#month").addEventListener("change", (e) => e.target.value && setPeriod(e.target.value));
    $("#apply").addEventListener("click", () => { const a = $("#from").value, b = $("#to").value; if (a && b) setPeriod(`c${a < b ? a : b}_${a < b ? b : a}`); });
    $("#prev").addEventListener("click", () => shiftPeriod(-1));
    $("#next").addEventListener("click", () => shiftPeriod(1));
    document.querySelectorAll("[data-b]").forEach((b) => b.addEventListener("click", () => { state.bm = b.dataset.b; render(); }));
    document.querySelectorAll("[data-zm]").forEach((b) => b.addEventListener("click", () => { state.zm = b.dataset.zm; render(); }));
    $("#swap").addEventListener("click", () => selectDir(rev(state.dir)));
    $("#border-sel").addEventListener("change", (e) => selectDir(e.target.value));
    $("#zoom-reset").addEventListener("click", () => charts["#c-series"] && charts["#c-series"].resetZoom());
    $("#zoom-apply").addEventListener("click", () => {
      const ch = charts["#c-series"]; if (!ch) return;
      const toDay = (ms) => new Date(ms + offsetH(ms) * H).toISOString().slice(0, 10);
      setPeriod(`c${toDay(ch.scales.x.min)}_${toDay(ch.scales.x.max)}`);
    });
    document.addEventListener("keydown", (e) => {
      if (/^(INPUT|SELECT|TEXTAREA)$/.test(e.target.tagName) || e.altKey || e.ctrlKey || e.metaKey) return;
      const order = (cur && cur.order && cur.order.length ? cur.order : DIRS), zi = order.indexOf(state.dir);
      if (e.key === "ArrowLeft") { shiftPeriod(-1); e.preventDefault(); }
      else if (e.key === "ArrowRight") { shiftPeriod(1); e.preventDefault(); }
      else if (e.key === "ArrowUp") { selectDir(order[(zi + order.length - 1) % order.length]); e.preventDefault(); }
      else if (e.key === "ArrowDown") { selectDir(order[(zi + 1) % order.length]); e.preventDefault(); }
      else if (/^[1-5]$/.test(e.key)) setStage(SK[+e.key - 1]);
      else if (e.key === "s" || e.key === "S") selectDir(rev(state.dir));
    });
  }
  function syncControls(r) {
    const p = state.period, s = state.stage;
    document.querySelectorAll("#quick .chip").forEach((b) => b.classList.toggle("on", b.dataset.p === p));
    $("#year").value = p.startsWith("y") ? p : ""; $("#month").value = p.startsWith("m") ? p : "";
    $("#from").value = r.from; $("#to").value = r.to; $("#apply").classList.toggle("on", p.startsWith("c"));
    if (!BM[state.bm].ok(s)) state.bm = "atc";
    if (!ZM[state.zm].ok(s)) state.zm = s === "a" ? "np" : ST[s].ida ? "np" : "mx";
    document.querySelectorAll("[data-b]").forEach((b) => { b.classList.toggle("on", b.dataset.b === state.bm); b.disabled = !BM[b.dataset.b].ok(s); b.title = b.disabled ? "Only for auction steps" : ""; });
    document.querySelectorAll("[data-zm]").forEach((b) => { b.classList.toggle("on", b.dataset.zm === state.zm); b.disabled = !ZM[b.dataset.zm].ok(s); b.title = b.disabled ? (b.dataset.zm === "np" ? "Only for auction steps" : "Not published for IDCC(a)") : ""; });
    $("#prev").disabled = r.d0 <= 0; $("#next").disabled = r.d1 >= endDay();
    $("#range-label").textContent = `${ST[s].name} (${ST[s].cap}) · ${r.label} · ${fmtDate(r.from)}${r.ndays > 1 ? ` – ${fmtDate(r.to)} · ${fmt(r.ndays)} days` : ""}`;
  }

  // ---------- URL ----------
  function readHash() {
    const h = new URLSearchParams(location.hash.slice(1));
    if (h.get("p")) state.period = h.get("p");
    if (SK.includes(h.get("s"))) state.stage = h.get("s");
    if (h.get("d") && DIRS.includes(h.get("d"))) state.dir = h.get("d");
    if (BM[h.get("b")]) state.bm = h.get("b");
    if (ZM[h.get("zm")]) state.zm = h.get("zm");
    if (h.get("z") && META.zones.includes(h.get("z"))) state.zone = h.get("z");
  }
  function writeHash() {
    const h = new URLSearchParams({ s: state.stage, p: state.period, d: state.dir });
    if (state.bm !== "atc") h.set("b", state.bm);
    if (state.zm !== "np") h.set("zm", state.zm);
    if (state.zone) h.set("z", state.zone);
    history.replaceState(null, "", "#" + h.toString());
  }

  async function render() {
    const ticket = ++rendering;
    const r = resolvePeriod(state.period);
    syncControls(r);
    const missing = SK.some((s) => (META.stages[s] || { years: [] }).years.some((y) => y >= +r.from.slice(0, 4) && y <= +r.to.slice(0, 4) && !(loaded[s] && loaded[s][y])));
    if (missing) { $("#range-label").textContent += " · loading…"; document.body.classList.add("busy"); }
    try { await ensure(r); } catch (e) { $("#range-label").textContent = `Could not load data (${e.message}).`; return; }
    document.body.classList.remove("busy");
    if (ticket !== rendering) return;
    syncControls(r);
    const s = state.stage, ds = {}, zs = {}, dl = {}, ci = {};
    for (const d of DIRS) ds[d] = dirStats(s, d, r.h0, r.h1);
    for (const z of META.zones) zs[z] = zoneStats(s, z, r.h0, r.h1);
    for (const b of BORDERS) ci[b] = borderCI(s, b, r.h0, r.h1);
    const prev = prevStage(s, r.h0, r.h1);
    if (prev) for (const d of DIRS) dl[d] = delta(s, prev, d, r.h0, r.h1);
    cur = { s, r, ds, zs, dl, ci, prev };
    renderStrip(r);
    const zl = renderZones(r, zs);
    renderArrows(cur);
    renderLegend(zl, cur);
    renderTable(cur);
    renderDetail(cur);
    writeHash();
  }

  function noData(msg) {
    // draw the strip and an empty map so the page still explains itself while the first download runs
    state.stage = SK.includes(new URLSearchParams(location.hash.slice(1)).get("s")) ? new URLSearchParams(location.hash.slice(1)).get("s") : state.stage;
    buildStrip();
    $("#strip").querySelectorAll("button.step").forEach((b) => b.addEventListener("click", () => { state.stage = b.dataset.s; noDataStage(); }));
    noDataStage();
    buildMap();
    for (const [z, layer] of Object.entries(zoneShapes)) {
      layer.setStyle({ fillColor: css("--surface-2"), fillOpacity: 0.9 });
      L.marker(labelPts[z], { interactive: false, icon: L.divIcon({ className: "", iconSize: [0, 0], html: `<div class="zone-label">${zshort(z)}</div>` }) }).addTo(labelLayer);
    }
    const notice = `<b>No data yet.</b> ${msg}`;
    $("#legend").innerHTML = `<div class="hint" style="max-width:300px;color:var(--text)">${notice}</div>`;
    $("#table-title").textContent = "Borders";
    $("#table").innerHTML = "";
    $("#table-note").innerHTML = notice;
    $("#range-label").textContent = "Waiting for the first data download from JAO";
    $("#dir-stats").innerHTML = `<p class="note">${notice}</p>`;
    document.querySelectorAll(".map-options button, .controls button, .controls select, .controls input, #swap, #border-sel, #zoom-reset, #zoom-apply").forEach((b) => { b.disabled = true; });
  }
  function noDataStage() {
    const s = ST[state.stage];
    $("#strip").querySelectorAll("button.step").forEach((b) => b.classList.toggle("on", b.dataset.s === s.k));
    $("#explain").innerHTML = `<div><p>${s.text}</p></div><dl class="facts"><dt>Capacity</dt><dd>${s.calc}</dd><dt>Delivery covered</dt><dd>${s.deliv}</dd><dt>Data in JAO from</dt><dd>${s.from}</dd></dl>`;
  }

  async function init() {
    try { await loadGeo(); }
    catch (e) { $("#range-label").textContent = `Could not load the map (${e.message}).`; return; }
    try { await loadMeta(); }
    catch (e) {
      noData("The first download from the JAO Publication Tool is still running (GitHub Actions → Update data); the map, table and charts fill in when it finishes.");
      return;
    }
    $("#generated").textContent = `Last update ${META.generated.replace("T", " ").replace("Z", " UTC")}.`;
    readHash();
    buildStrip();
    buildMap();
    buildControls();
    render();
  }
  init();
})();
