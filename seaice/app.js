(function () {
  "use strict";

  const DATA = window.ATLAS_DATA;
  const METRICS = window.ATLAS_METRICS || {};
  if (!DATA) {
    document.body.innerHTML = "<p style='padding:2rem;color:#fff'>Missing atlas data.</p>";
    return;
  }

  const STAGES = {
    "20180423": "Spring ice · mostly high concentration",
    "20180612": "Break-up · mixed concentrations",
    "20180717": "Midsummer · ice edge to open water",
  };
  const LAYER_NAMES = {
    image: "Satellite image", truth: "CIS analyst chart", pred: "SegFormer-B4 prediction",
    compare: "CIS chart vs SegFormer-B4",
  };
  const CLASS_KEYS = ["open_water", "conc_1", "conc_2", "conc_3", "conc_4", "conc_5", "conc_6", "land"];
  const DEFAULT_HINT = "Hover a tile · <kbd>1</kbd>–<kbd>4</kbd> views · <kbd>←</kbd><kbd>→</kbd> dates · <kbd>space</kbd> play";
  const COMPARE_HINT = "Drag the divider · <kbd>1</kbd>–<kbd>4</kbd> views · <kbd>←</kbd><kbd>→</kbd> dates · <kbd>space</kbd> play";
  const CHART_ONLY_HINT = "Full CIS chart · no Sentinel-2/model patch this week · <kbd>1</kbd>–<kbd>4</kbd> views · <kbd>←</kbd><kbd>→</kbd> dates · <kbd>space</kbd> play";

  function clamp(v, lo, hi) { return Math.min(hi, Math.max(lo, v)); }

  function stampToTime(stamp) {
    const digits = String(stamp).replace(/-/g, "");
    const m = /^(\d{4})(\d{2})(\d{2})$/.exec(digits);
    if (!m) return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }

  function nearestWeekIndex(stamp) {
    const target = stampToTime(stamp);
    if (!Number.isFinite(target)) return 0;
    let best = 0, bestDiff = Infinity;
    DATA.dates.forEach((d, i) => {
      const diff = Math.abs(stampToTime(d.stamp) - target);
      if (diff < bestDiff) { bestDiff = diff; best = i; }
    });
    return best;
  }

  function monthTicks(startMs, endMs, stepMonths = 3) {
    const out = [];
    let cur = Date.UTC(new Date(startMs).getUTCFullYear(),
                       new Date(startMs).getUTCMonth(), 1);
    while (cur <= endMs) {
      const dt = new Date(cur);
      out.push({ t: cur, year: dt.getUTCFullYear(), month: dt.getUTCMonth() });
      const next = new Date(cur);
      next.setUTCMonth(next.getUTCMonth() + stepMonths);
      cur = next.getTime();
    }
    return out;
  }

  const CURATED = DATA.curated || [];
  const DEFAULT_DATE = "20180612"; // nearest weekly frame is Jun 11, closest to curated Jun 12

  const initial = (() => {
    const params = new URLSearchParams(window.location.search);
    const dateParam = params.get("d");
    const dateIndex = dateParam ? nearestWeekIndex(dateParam) : nearestWeekIndex(DEFAULT_DATE);
    const layerParam = params.get("l");
    const layer = ["image", "truth", "pred", "compare"].includes(layerParam) ? layerParam : "compare";
    const x = clamp(parseFloat(params.get("x")) || 0.5, 0.04, 0.96);
    return { dateIndex, layer, compareX: x };
  })();

  const state = {
    dateIndex: initial.dateIndex,
    layer: initial.layer,
    compareX: initial.compareX,
    hovered: null,
    playing: false,
    playTimer: null,
    dragging: false,
  };

  const $ = (id) => document.getElementById(id);
  const stage = $("stage");
  const canvas = $("hover-layer");
  const ctx = canvas.getContext("2d");
  const tooltip = $("tooltip");
  const layerImgs = {
    image: $("img-image"),
    truth: $("img-truth"),
    pred: $("img-pred"),
  };
  const dateSlider = $("date-slider");
  const timelineFill = $("timeline-fill");
  const timelineDots = $("timeline-dots");
  const timelineMonths = $("timeline-months");
  const timelineCurrent = $("timeline-current");
  const graphEl = $("coverage-graph");
  const graphCaption = $("graph-caption");
  const layerControls = $("layer-controls");
  const playBtn = $("play-btn");
  const mapHint = $("map-hint");
  const compareLine = $("compare-line");
  const compareHandle = $("compare-handle");
  const detailImages = {};

  function getDetailSheet(stamp) {
    if (!detailImages[stamp]) {
      const img = new Image();
      img.src = `assets/${stamp}_details.webp`;
      detailImages[stamp] = img;
    }
    return detailImages[stamp];
  }

  function drawDetail(patch) {
    const cv = $("detail-canvas");
    if (!cv || !DATA.detail_sheet) return;
    const sheet = DATA.detail_sheet;
    const c2 = cv.getContext("2d");
    const img = getDetailSheet(currentDate().stamp);
    const render = () => {
      if (!img.complete || !img.naturalWidth) return;
      c2.clearRect(0, 0, cv.width, cv.height);
      const col = patch.sprite % sheet.cols;
      const row = Math.floor(patch.sprite / sheet.cols);
      const sx = col * sheet.cell_w;
      const sy = row * sheet.cell_h;
      for (let k = 0; k < 3; k++) {
        c2.drawImage(
          img,
          sx + k * (sheet.panel_w + sheet.gap), sy, sheet.panel_w, sheet.panel_h,
          k * (sheet.panel_w + sheet.gap), 0, sheet.panel_w, sheet.panel_h
        );
      }
    };
    if (img.complete && img.naturalWidth) render();
    else img.addEventListener("load", render, { once: true });
  }

  const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  function prettyDate(iso) {
    const [y, m, d] = iso.slice(0, 10).split("-").map(Number);
    return `${MONTHS[m - 1]} ${d}, ${y}`;
  }

  function shortDate(iso) {
    const [, m, d] = iso.slice(0, 10).split("-").map(Number);
    return `${MONTHS[m - 1]} ${d}`;
  }

  function deltaText(days) {
    if (days === 0) return "same day";
    return `${Math.abs(days)} day${Math.abs(days) === 1 ? "" : "s"} ${days < 0 ? "earlier" : "later"}`;
  }

  function classSwatch(cls) {
    const c = DATA.classes[cls];
    return `<span class="swatch" style="background:${c.color}"></span>`;
  }

  function currentDate() {
    return DATA.dates[state.dateIndex];
  }

  // ---------- build controls ----------
  const yearStart = stampToTime(DATA.dates[0].stamp);
  const yearEnd = stampToTime(DATA.dates[DATA.dates.length - 1].stamp);
  const yearSpan = Math.max(1, yearEnd - yearStart);

  dateSlider.max = String(Math.max(0, DATA.dates.length - 1));
  dateSlider.value = String(state.dateIndex);
  dateSlider.addEventListener("input", () => setDate(Number(dateSlider.value)));

  // Three prominent (non-interactive) markers for the curated dates.
  CURATED.forEach((c) => {
    const pos = clamp((stampToTime(c.stamp) - yearStart) / yearSpan, 0, 1);
    const dot = document.createElement("span");
    dot.className = "timeline-dot";
    dot.dataset.stamp = c.stamp;
    dot.style.left = `${(pos * 100).toFixed(3)}%`;
    dot.title = `${c.label} (curated date)`;
    timelineDots.appendChild(dot);
  });

  // A few month labels under the rail for orientation.
  monthTicks(yearStart, yearEnd, 3).forEach(({ t, month }) => {
    const pos = clamp((t - yearStart) / yearSpan, 0, 1);
    const tick = document.createElement("span");
    tick.textContent = MONTHS[month];
    tick.style.left = `${(pos * 100).toFixed(3)}%`;
    timelineMonths.appendChild(tick);
  });
  const startYear = new Date(yearStart).getUTCFullYear();
  const endYear = new Date(yearEnd).getUTCFullYear();
  const yearEl = document.querySelector(".timeline-year");
  if (yearEl) {
    yearEl.textContent = startYear === endYear
      ? String(startYear) : `${startYear}–${String(endYear).slice(-2)}`;
  }

  layerControls.querySelectorAll(".chip").forEach((btn) => {
    btn.addEventListener("click", () => setLayer(btn.dataset.layer));
  });
  playBtn.addEventListener("click", () => setPlaying(!state.playing));

  // subtle map labels and a 500 km scale bar
  (DATA.labels || []).forEach((lab) => {
    const el = document.createElement("span");
    el.className = `map-label ${lab.kind}`;
    el.style.left = `${(lab.x * 100).toFixed(2)}%`;
    el.style.top = `${(lab.y * 100).toFixed(2)}%`;
    el.textContent = lab.text;
    $("map-labels").appendChild(el);
  });
  function updateScaleBar() {
    if (!DATA.grid || !DATA.grid.bounds) return;
    const [x0, , x1] = DATA.grid.bounds;
    const frac = 500000 / (x1 - x0);
    const px = Math.max(24, stage.clientWidth * frac);
    $("scale-fill").style.width = `${px.toFixed(1)}px`;
  }
  updateScaleBar();
  window.addEventListener("resize", updateScaleBar);

  const legend = $("legend");
  DATA.classes.forEach((c) => {
    const item = document.createElement("span");
    item.className = "legend-item";
    item.innerHTML = `<span class="legend-swatch" style="background:${c.color}"></span>${c.label}`;
    legend.appendChild(item);
  });

  // ---------- metrics ----------
  if (METRICS.overall_accuracy != null) {
    $("m-acc").textContent = `${(METRICS.overall_accuracy * 100).toFixed(1)}%`;
    $("m-iou").textContent = METRICS.mean_iou.toFixed(3);
    $("m-note").textContent =
      `Trained on ${METRICS.train.toLocaleString()} patches, evaluated on ` +
      `${METRICS.test.toLocaleString()} held-out patches (random 70/30 split, seed 42). ` +
      `Best checkpoint at epoch ${METRICS.best_epoch}.`;
    const bars = $("per-class-iou");
    CLASS_KEYS.forEach((key, i) => {
      const v = METRICS.per_class_iou && METRICS.per_class_iou[key];
      if (v == null) return;
      const row = document.createElement("div");
      row.className = "bar-row";
      const label = DATA.classes[i] ? DATA.classes[i].label : key;
      row.innerHTML =
        `<span>${label}</span>` +
        `<span class="bar-track"><span style="width:${Math.max(0, Math.min(100, v * 100)).toFixed(1)}%"></span></span>` +
        `<span class="bar-value">${v.toFixed(2)}</span>`;
      bars.appendChild(row);
    });
  } else {
    $("m-note").textContent = "Metrics are generated by atlas/train_b4.py.";
  }

  // ---------- URL state ----------
  function updateUrl() {
    const params = new URLSearchParams();
    params.set("d", currentDate().stamp);
    params.set("l", state.layer);
    if (state.layer === "compare") params.set("x", state.compareX.toFixed(2));
    const url = `${window.location.pathname}?${params.toString()}`;
    try {
      window.history.replaceState(null, "", url);
    } catch (_) {
      window.location.hash = params.toString();
    }
  }

  // ---------- render state ----------
  function showDate(i, { pause = true } = {}) {
    if (pause) setPlaying(false);
    state.dateIndex = (i + DATA.dates.length) % DATA.dates.length;
    clearHover();
    render();
  }

  function setDate(i) { showDate(i, { pause: true }); }

  function setPlaying(on) {
    state.playing = !!on;
    if (state.playTimer) {
      window.clearInterval(state.playTimer);
      state.playTimer = null;
    }
    playBtn.setAttribute("aria-pressed", String(state.playing));
    playBtn.querySelector(".play-icon").textContent = state.playing ? "❚❚" : "▶";
    playBtn.querySelector(".play-label").textContent = state.playing ? "Pause" : "Play";
    if (state.playing) {
      state.playTimer = window.setInterval(
        () => showDate(state.dateIndex + 1, { pause: false }), 700);
    }
  }

  function setLayer(layer) {
    if (!(layer in LAYER_NAMES)) return;
    state.layer = layer;
    renderLayers();
    updateUrl();
  }

  function setCompareX(x) {
    state.compareX = clamp(x, 0.04, 0.96);
    renderLayers();
    updateUrl();
  }

  function renderLayers() {
    const isCompare = state.layer === "compare";
    const hasModel = currentDate().window_count > 0;
    const compareSplit = isCompare && hasModel;
    layerImgs.image.classList.toggle("is-active", state.layer === "image");
    layerImgs.truth.classList.toggle("is-active", state.layer === "truth" || isCompare);
    layerImgs.pred.classList.toggle("is-active", state.layer === "pred" || compareSplit);
    if (compareSplit) {
      layerImgs.truth.style.clipPath =
        `inset(0 ${((1 - state.compareX) * 100).toFixed(2)}% 0 0)`;
      layerImgs.pred.style.clipPath =
        `inset(0 0 0 ${(state.compareX * 100).toFixed(2)}%)`;
    } else {
      layerImgs.truth.style.clipPath = "";
      layerImgs.pred.style.clipPath = "";
    }
    stage.classList.toggle("is-compare", compareSplit);
    const pct = `${(state.compareX * 100).toFixed(2)}%`;
    compareLine.style.left = pct;
    compareHandle.style.left = pct;
    compareHandle.setAttribute("aria-valuenow", String(Math.round(state.compareX * 100)));
    mapHint.innerHTML = compareSplit ? COMPARE_HINT : (isCompare ? CHART_ONLY_HINT : DEFAULT_HINT);
    Object.entries(layerImgs).forEach(([name, img]) => {
      img.alt = `${LAYER_NAMES[name]} for ${currentDate().label}`;
    });
    layerControls.querySelectorAll(".chip").forEach((btn) => {
      btn.setAttribute("aria-selected", String(btn.dataset.layer === state.layer));
    });
  }

  function renderCoverageGraph() {
    if (!graphEl) return;
    const dates = DATA.dates;
    const counts = dates.map((d) => d.window_count);
    const n = dates.length;
    const W = 340, H = 155;
    const left = 34, right = 8, top = 14, bottom = 28;
    const plotW = W - left - right;
    const plotH = H - top - bottom;
    const maxY = Math.max(100, Math.ceil(Math.max(...counts, 1) / 100) * 100);
    const xAt = (i) => left + (n > 1 ? (i / (n - 1)) * plotW : 0);
    const yAt = (v) => top + plotH * (1 - v / maxY);
    const pts = dates.map((_, i) => [xAt(i), yAt(counts[i])]);
    const line = pts.map(([x, y], i) => `${i ? "L" : "M"} ${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
    const area = `${line} L ${pts[n - 1][0].toFixed(1)} ${(top + plotH).toFixed(1)} L ${pts[0][0].toFixed(1)} ${(top + plotH).toFixed(1)} Z`;

    let grid = "";
    for (let v = 0; v <= maxY; v += 100) {
      const y = yAt(v).toFixed(1);
      grid += `<line class="axis" x1="${left}" x2="${W - right}" y1="${y}" y2="${y}"/>`;
      grid += `<text x="${left - 6}" y="${(Number(y) + 4).toFixed(1)}" text-anchor="end">${v}</text>`;
    }

    const start = yearStart;
    const span = yearSpan;
    let months = "";
    monthTicks(yearStart, yearEnd, 3).forEach(({ t, year, month }) => {
      const pos = (t - start) / span;
      const x = (left + clamp(pos, 0, 1) * plotW).toFixed(1);
      months += `<line class="axis" x1="${x}" x2="${x}" y1="${top + plotH}" y2="${top + plotH + 4}"/>`;
      months += `<text class="month" x="${x}" y="${H - 7}" text-anchor="middle">${MONTHS[month]} '${String(year).slice(-2)}</text>`;
    });

    let dots = "";
    dates.forEach((d, i) => {
      const [x, y] = pts[i];
      dots += `<circle class="wk" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="1.7"><title>${d.label}: ${d.window_count} patches</title></circle>`;
    });

    let curated = "";
    CURATED.forEach((c) => {
      const i = nearestWeekIndex(c.stamp);
      const [x, y] = pts[i];
      curated += `<circle class="curated" cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="3.4"><title>${c.label} (curated)</title></circle>`;
    });

    const ci = state.dateIndex;
    const [cx, cy] = pts[ci];
    const current =
      `<line class="current-line" x1="${cx.toFixed(1)}" x2="${cx.toFixed(1)}" y1="${top}" y2="${top + plotH}"/>` +
      `<circle class="current-dot" cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="3.9"/>`;

    graphEl.innerHTML =
      `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Patches available per ±${DATA.window_days}-day window, ${DATA.range?.label || "selected range"}">` +
      grid + months +
      `<path class="area" d="${area}"/>` +
      `<path class="line" d="${line}"/>` +
      dots + curated + current +
      `</svg>`;

    const d = currentDate();
    const afterDatasetEnd = DATA.last_observation && d.id > DATA.last_observation;
    const endNote = d.window_count === 0 && afterDatasetEnd
      ? `; dataset ends ${prettyDate(DATA.last_observation)}`
      : "";
    graphCaption.innerHTML =
      `<b>${d.window_count}</b> patches on ${d.label} ` +
      `(±${DATA.window_days}-day window${endNote}).`;
  }

  function render() {
    const d = currentDate();
    const empty = !d.window_count;
    const [cw, ch] = DATA.canvas;
    stage.style.aspectRatio = `${cw} / ${ch}`;
    canvas.width = cw;
    canvas.height = ch;

    layerImgs.truth.src = `assets/${d.stamp}_truth.png`;
    if (!empty) {
      layerImgs.image.src = `assets/${d.stamp}_image.webp`;
      layerImgs.pred.src = `assets/${d.stamp}_pred.png`;
    } else {
      layerImgs.image.removeAttribute("src");
      layerImgs.pred.removeAttribute("src");
    }
    stage.classList.toggle("is-empty", empty);
    renderLayers();

    dateSlider.value = String(state.dateIndex);
    const progress = DATA.dates.length > 1 ? state.dateIndex / (DATA.dates.length - 1) : 0;
    timelineFill.style.width = `calc((100% - 14px) * ${progress.toFixed(5)})`;
    timelineCurrent.textContent = `${shortDate(d.id)} · ${d.window_count} tiles`;
    dateSlider.setAttribute("aria-valuetext",
      `${d.label}, ${d.window_count} patches in a ±${DATA.window_days}-day window`);
    timelineDots.querySelectorAll(".timeline-dot").forEach((dot) => {
      dot.classList.toggle("is-active", nearestWeekIndex(dot.dataset.stamp) === state.dateIndex);
    });

    $("caption-date").textContent = d.label;
    if (empty) {
      const afterEnd = DATA.last_observation && d.id > DATA.last_observation;
      const end = afterEnd ? ` · dataset ends ${prettyDate(DATA.last_observation)}` : "";
      $("caption-meta").textContent =
        `Full CIS chart · no Sentinel-2 patch within ±${DATA.window_days} days${end}`;
      $("frame-sub").textContent = "Full CIS chart · no Sentinel-2/model patch";
      $("meter-note").textContent =
        `The full CIS chart is shown for this week; no Sentinel-2 patch falls within ±${DATA.window_days} days. ` +
        `Across the whole dataset, imagery exists for ${DATA.grid.dataset_present} of ${DATA.grid.cells} cells.`;
    } else {
      $("caption-meta").textContent =
        `${d.window_count} of ${DATA.grid.cells} grid tiles · nearest observation within ±${DATA.window_days} days · ` +
        `${d.exact_count} observed on the day itself`;
      const curated = CURATED.find((c) => nearestWeekIndex(c.stamp) === state.dateIndex);
      $("frame-sub").textContent =
        STAGES[curated ? curated.stamp : d.stamp] ||
        `Weekly · ±${DATA.window_days}-day nearest-observation window`;
      $("meter-note").textContent =
        `${d.window_count} / ${DATA.grid.cells} grid cells have a usable patch in the ±${DATA.window_days}-day window. ` +
        `Across the whole dataset, imagery exists for ${DATA.grid.dataset_present} of ${DATA.grid.cells} cells.`;
    }

    $("frame-title").textContent = d.label;
    $("stat-tiles").textContent = `${d.window_count}`;
    $("stat-coverage").textContent = `${Math.round(d.coverage * 100)}%`;
    $("stat-exact").textContent = `${d.exact_count}`;
    $("coverage-bar").style.width = `${Math.min(100, d.coverage * 100).toFixed(1)}%`;

    const bar = $("class-bar");
    bar.innerHTML = "";
    const shares = d.class_share || [];
    if (!shares.some((share) => share > 0)) {
      $("class-caption").textContent = "No CIS chart data in this frame.";
    } else {
      shares.forEach((share, i) => {
        if (share <= 0) return;
        const span = document.createElement("span");
        span.style.width = `${(share * 100).toFixed(2)}%`;
        span.style.background = DATA.classes[i].color;
        span.title = `${DATA.classes[i].label}: ${(share * 100).toFixed(1)}%`;
        bar.appendChild(span);
      });
      const ranked = shares
        .map((share, i) => ({ share, i }))
        .sort((a, b) => b.share - a.share)
        .slice(0, 3);
      $("class-caption").innerHTML =
        `Across full CIS chart: ` +
        ranked.map(({ share, i }) =>
          `<b>${DATA.classes[i].label}</b> ${(share * 100).toFixed(0)}%`).join(" · ") +
        ` <span class="muted">(share of non-land chart pixels)</span>`;
    }
    renderCoverageGraph();
    updateScaleBar();
    updateUrl();
    preloadAround(state.dateIndex, 2);
  }

  // ---------- hover ----------
  function clearHover() {
    state.hovered = null;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    tooltip.hidden = true;
    const readout = $("readout");
    readout.innerHTML =
      '<p class="readout-empty">Hover any tile on the map to inspect its date, chart class and model prediction.</p>';
  }

  function updateHover(ev) {
    const rect = stage.getBoundingClientRect();
    const x = (ev.clientX - rect.left) / rect.width;
    const y = (ev.clientY - rect.top) / rect.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return clearHover();

    const d = currentDate();
    const patch = d.patches.find((p) => {
      const [bx, by, bw, bh] = p.box;
      return x >= bx && x <= bx + bw && y >= by && y <= by + bh;
    });
    if (!patch) return clearHover();

    state.hovered = patch;
    drawHighlight(d, patch);

    const chart = DATA.classes[patch.true_maj];
    const pred = DATA.classes[patch.pred_maj];
    const obs = shortDate(patch.iso);
    tooltip.innerHTML =
      `<div class="tt-title">Patch P${patch.p} · ${obs}</div>` +
      `<div class="tt-row"><span>Chart</span><span>${classSwatch(patch.true_maj)}${chart.label}</span></div>` +
      `<div class="tt-row"><span>Model</span><span>${classSwatch(patch.pred_maj)}${pred.label}</span></div>` +
      `<div class="tt-row"><span>Agreement</span><span>${(patch.agreement * 100).toFixed(0)}%</span></div>`;
    tooltip.hidden = false;
    const tx = Math.min(Math.max(x * rect.width + 14, 8), Math.max(8, rect.width - 228));
    const ty = Math.min(Math.max(y * rect.height + 14, 8), Math.max(8, rect.height - 125));
    tooltip.style.left = `${tx}px`;
    tooltip.style.top = `${ty}px`;

    const acc = Math.round(patch.agreement * 100);
    const sheet = DATA.detail_sheet;
    const detailHtml = sheet
      ? `<div class="detail-strip">` +
        `<canvas id="detail-canvas" width="${sheet.tile_w}" height="${sheet.panel_h}"></canvas>` +
        `<div class="detail-labels"><span>Satellite</span><span>Chart</span><span>Model</span></div>` +
        `</div>`
      : "";
    $("readout").innerHTML =
      `<div class="readout-head"><span class="readout-patch">Patch P${patch.p}</span>` +
      `<span class="readout-date">${prettyDate(patch.iso)}</span></div>` +
      detailHtml +
      `<div class="readout-rows">` +
      `<div class="readout-row"><span>Observation</span><b>${deltaText(patch.delta_days)}</b></div>` +
      `<div class="readout-row"><span>Chart majority</span><b>${classSwatch(patch.true_maj)}${chart.label}</b></div>` +
      `<div class="readout-row"><span>Model majority</span><b>${classSwatch(patch.pred_maj)}${pred.label}</b></div>` +
      `<div class="readout-row"><span>Tile ID</span><b>${patch.key}</b></div>` +
      `</div>` +
      `<div class="readout-agree">Pixel agreement with chart <b>${acc}%</b></div>` +
      `<div class="readout-bar"><span style="width:${acc}%"></span></div>`;
    drawDetail(patch);
  }

  function drawHighlight(d, patch) {
    const [cw, ch] = DATA.canvas;
    const [bx, by, bw, bh] = patch.box;
    const x = bx * cw, y = by * ch, w = bw * cw, h = bh * ch;
    ctx.clearRect(0, 0, cw, ch);
    ctx.lineJoin = "round";
    ctx.strokeStyle = "rgba(4, 10, 16, 0.9)";
    ctx.lineWidth = 6;
    ctx.strokeRect(x, y, w, h);
    ctx.fillStyle = "rgba(255, 210, 122, 0.10)";
    ctx.fillRect(x, y, w, h);
    ctx.strokeStyle = "#ffd27a";
    ctx.lineWidth = 3;
    ctx.strokeRect(x, y, w, h);
  }

  stage.addEventListener("pointermove", (ev) => {
    if (state.dragging || ev.pointerType === "touch") return;
    updateHover(ev);
  });
  stage.addEventListener("pointerleave", () => {
    if (!state.dragging) clearHover();
  });
  stage.addEventListener("pointerdown", (ev) => {
    if (!state.dragging && ev.pointerType === "touch") updateHover(ev);
  });

  // Compare divider drag (mouse/pen/touch)
  compareHandle.addEventListener("pointerdown", (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    state.dragging = true;
    clearHover();
    try { compareHandle.setPointerCapture(ev.pointerId); } catch (_) {}
  });
  window.addEventListener("pointermove", (ev) => {
    if (!state.dragging) return;
    const rect = stage.getBoundingClientRect();
    setCompareX((ev.clientX - rect.left) / rect.width);
  });
  const endDrag = (ev) => {
    if (!state.dragging) return;
    state.dragging = false;
    try { compareHandle.releasePointerCapture(ev.pointerId); } catch (_) {}
  };
  window.addEventListener("pointerup", endDrag);
  window.addEventListener("pointercancel", endDrag);
  compareHandle.addEventListener("keydown", (ev) => {
    const step = ev.shiftKey ? 0.08 : 0.03;
    if (ev.key === "ArrowLeft") { ev.preventDefault(); ev.stopPropagation(); setCompareX(state.compareX - step); }
    else if (ev.key === "ArrowRight") { ev.preventDefault(); ev.stopPropagation(); setCompareX(state.compareX + step); }
    else if (ev.key === "Home") { ev.preventDefault(); ev.stopPropagation(); setCompareX(0.04); }
    else if (ev.key === "End") { ev.preventDefault(); ev.stopPropagation(); setCompareX(0.96); }
  });

  document.addEventListener("keydown", (ev) => {
    if (ev.target && /INPUT|TEXTAREA|SELECT/.test(ev.target.tagName)) return;
    if (ev.key === "ArrowLeft") { setDate(state.dateIndex - 1); ev.preventDefault(); }
    else if (ev.key === "ArrowRight") { setDate(state.dateIndex + 1); ev.preventDefault(); }
    else if (ev.key === "1") setLayer("image");
    else if (ev.key === "2") setLayer("truth");
    else if (ev.key === "3") setLayer("pred");
    else if (ev.key === "4") setLayer("compare");
    else if (ev.key === " " && ev.target && ev.target.tagName !== "BUTTON") {
      ev.preventDefault();
      setPlaying(!state.playing);
    }
  });

  // Preload only nearby frames so scrubbing/playing stays smooth without
  // pulling every weekly layer sheet up front.
  const preloaded = new Set();
  function preloadFrame(i) {
    const n = DATA.dates.length;
    const d = DATA.dates[((i % n) + n) % n];
    if (!d) return;
    const layers = ["truth"];
    if (d.window_count > 0) layers.push("image", "pred");
    layers.forEach((layer) => {
      const ext = layer === "image" ? "webp" : "png";
      const src = `assets/${d.stamp}_${layer}.${ext}`;
      if (preloaded.has(src)) return;
      preloaded.add(src);
      const img = new Image();
      img.src = src;
    });
  }
  function preloadAround(center, radius) {
    for (let k = -radius; k <= radius; k++) preloadFrame(center + k);
  }
  window.addEventListener("load", () => preloadAround(state.dateIndex, 4));

  clearHover();
  render();
})();
