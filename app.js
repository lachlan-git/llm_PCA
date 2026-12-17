const PALETTE = ["#2e7257", "#c6794f", "#537a9c", "#9672a7", "#c19a42", "#4e9690", "#bd6471", "#66737d", "#839b4e", "#9c7355"];
const MAJOR_LABS = new Set(["openai", "anthropic", "google", "googledeepmind", "xai", "meta", "alibaba", "deepseek", "mistral", "amazon", "zai", "zhipu", "moonshot", "minimax", "xiaomi", "tencent", "cohere", "microsoft", "bytedance", "baidu", "nvidia", "perplexity"]);
const MIN_MEASURED_BENCHMARKS = 4;
const state = { data: null, mode: "performance", focus: true, view: "2d", axisIndices: [0, 1, 2], rotationX: -0.34, rotationY: 0.62, drag: null, selected: null, analysis: null, labelCount: 6, labelCountCustomized: false, labelIds: new Set() };
let calloutMeasureContext = null;
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

async function start() {
  try {
    const response = await fetch("./data/models.json", { cache: "no-cache" });
    if (!response.ok) throw new Error(`Could not load data (${response.status})`);
    state.data = await response.json();
    if (!state.data.models?.length || !state.data.benchmarks?.length) throw new Error("The latest data snapshot is empty.");
    bindControls();
    render();
  } catch (error) {
    $("#chart-wrap").innerHTML = `<div class="loading">${esc(error.message)}<br />Data refresh runs in GitHub Actions.</div>`;
    $("#updated-label").textContent = "Data unavailable";
    $("#loading-note").hidden = false;
    $("#loading-note").textContent = "This site needs data/models.json. Run the refresh workflow or build_data.py to generate it.";
  }
}

function bindControls() {
  document.querySelectorAll(".mode-button").forEach((button) => button.addEventListener("click", () => {
    state.mode = button.dataset.mode;
    document.querySelectorAll(".mode-button").forEach((item) => item.classList.toggle("active", item === button));
    render();
  }));
  $("#focus-toggle").addEventListener("change", (event) => { state.focus = event.target.checked; drawCurrentChart(); renderFamilies(state.points); });
  $("#label-count").addEventListener("input", handleLabelCountChange);
  // Some touch browsers only commit range changes on release.
  $("#label-count").addEventListener("change", handleLabelCountChange);
  document.querySelectorAll(".view-button").forEach((button) => button.addEventListener("click", () => {
    state.view = button.dataset.view;
    document.querySelectorAll(".view-button").forEach((item) => item.classList.toggle("active", item === button));
    $("#z-axis-wrap").hidden = state.view !== "3d";
    $("#drag-hint").hidden = state.view !== "3d";
    drawCurrentChart();
    renderDriverTable(state.analysis, state.analysis.labels);
  }));
  document.querySelectorAll(".axis-select").forEach((select) => select.addEventListener("change", () => {
    state.axisIndices = [Number($("#x-axis").value), Number($("#y-axis").value), Number($("#z-axis").value)];
    drawCurrentChart();
    renderDriverTable(state.analysis, state.analysis.labels);
  }));
  const host = $("#chart-wrap");
  host.addEventListener("pointerdown", (event) => {
    if (state.view !== "3d" || event.target.closest(".point")) return;
    state.drag = { pointerId: event.pointerId, x: event.clientX, y: event.clientY };
    host.classList.add("dragging");
    host.setPointerCapture(event.pointerId);
  });
  host.addEventListener("pointermove", (event) => {
    if (!state.drag || event.pointerId !== state.drag.pointerId) return;
    state.rotationY += (event.clientX - state.drag.x) * 0.008;
    state.rotationX += (event.clientY - state.drag.y) * 0.008;
    state.drag.x = event.clientX;
    state.drag.y = event.clientY;
    drawCurrentChart();
  });
  const stopDrag = () => { state.drag = null; host.classList.remove("dragging"); };
  host.addEventListener("pointerup", stopDrag);
  host.addEventListener("pointercancel", stopDrag);
  $("#about-button").addEventListener("click", () => $("#about-dialog").showModal());
}

function render() {
  const { models: allModels, benchmarks, generatedAt } = state.data;
  const { kept: activeBenchmarks, dropped: duplicateBenchmarks } = uniqueBenchmarks(benchmarks, allModels);
  const models = allModels.filter((model) => activeBenchmarks.reduce((count, benchmark) => count + (Number.isFinite(model.scores?.[benchmark.key]) ? 1 : 0), 0) >= MIN_MEASURED_BENCHMARKS);
  state.excludedInsufficientBenchmarks = allModels.length - models.length;
  state.visibleModels = models;
  state.activeBenchmarks = activeBenchmarks;
  state.duplicateBenchmarks = duplicateBenchmarks;
  if (models.length < 3) throw new Error(`Not enough models have at least ${MIN_MEASURED_BENCHMARKS} measured benchmarks for PCA.`);
  const mode = state.mode;
  const fields = activeBenchmarks.map((benchmark) => benchmark.key);
  const includeCost = mode === "value";
  const values = models.map((model) => fields.map((field) => finite(model.scores?.[field])));
  if (includeCost) values.forEach((row, i) => row.push(costMetric(models[i])));
  const labels = activeBenchmarks.map((benchmark) => benchmark.label);
  if (includeCost) labels.push("Price efficiency");
  const analysis = pcaWithMissing(values, labels);
  state.analysis = analysis;
  const points = models.map((model, index) => ({ ...model, index, coordinates: analysis.scores[index], estimated: analysis.estimated[index] }));
  orientFirstComponent(points, analysis.matrix.map((row) => mean(row.slice(0, fields.length))), analysis);
  orientFrontierComponent(points, analysis);
  state.highlightIds = chooseSpotlight(points, analysis);
  state.points = points;
  configureLabelControl();
  configureAxes(analysis.scores[0].length);
  const current = new Date(generatedAt || Date.now());
  $("#updated-label").textContent = `UPDATED ${current.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }).toUpperCase()}`;
  $("#model-count").textContent = `${models.length} models`;
  $("#benchmark-count").textContent = `${activeBenchmarks.length} series${includeCost ? " + cost" : ""}`;
  $("#focus-count").textContent = state.focus ? `${state.highlightIds.size} selected` : "all colored";
  $("#mode-caption").textContent = includeCost ? "PERFORMANCE + COST" : "PERFORMANCE ONLY";
  $("#chart-title").textContent = includeCost ? "Performance meets price efficiency" : "The strongest models rise to the right";
  const duplicateNote = duplicateBenchmarks.length
    ? ` ${duplicateBenchmarks.map(({ dropped, kept }) => `${dropped.label} duplicates ${kept.label}`).join("; ")} — excluded from PCA.`
    : "";
  $("#axis-note").textContent = (includeCost
    ? `Models with fewer than ${MIN_MEASURED_BENCHMARKS} measured benchmarks omitted (${state.excludedInsufficientBenchmarks}); missing prices are estimated for the map.`
    : `Models with fewer than ${MIN_MEASURED_BENCHMARKS} measured benchmarks omitted (${state.excludedInsufficientBenchmarks}) before PCA; spotlight shows requested model families and leaders.`) + duplicateNote;
  const estimates = analysis.estimated.reduce((count, row) => count + row.slice(0, fields.length).filter(Boolean).length, 0);
  $("#loading-note").hidden = estimates === 0;
  if (estimates) $("#loading-note").textContent = `${estimates} benchmark value${estimates === 1 ? "" : "s"} estimated via low-rank projection (≈).`;
  $("#read-title").textContent = includeCost ? "Cheap and capable is its own kind of signal." : "A useful map, not a final answer.";
  $("#read-copy").textContent = includeCost
    ? "The second view adds log price per million tokens to the performance matrix. Inspect the axis loadings and actual provider prices: a component is a pattern, not a promise of value."
    : "The spotlight selects DeepSeek, OpenAI’s four model classes, Anthropic’s Sonnet/Opus/Fable, key Google families, and three strong alternatives. The rest stay faint for context.";
  drawChart(points, labels, analysis);
  renderDriverTable(analysis, labels);
  renderFamilies(points);
}

// Exclude exact affine copies on substantial measured overlap, even when one
// board lists extra models. Sparse coincidental alignments are not enough.
function uniqueBenchmarks(benchmarks, models) {
  const kept = [], dropped = [];
  for (const candidate of benchmarks) {
    const duplicate = kept.find((benchmark) => {
      const pairs = [];
      let candidateCount = 0, benchmarkCount = 0;
      for (const model of models) {
        const x = model.scores?.[benchmark.key], y = model.scores?.[candidate.key];
        if (Number.isFinite(x)) benchmarkCount++;
        if (Number.isFinite(y)) candidateCount++;
        if (Number.isFinite(x) && Number.isFinite(y)) pairs.push([x, y]);
      }
      if (pairs.length < 10 || pairs.length < 0.8 * Math.min(candidateCount, benchmarkCount)) return false;
      const [x0, y0] = pairs[0];
      const distinct = pairs.find(([x]) => Math.abs(x - x0) > 1e-8 * Math.max(1, Math.abs(x), Math.abs(x0)));
      if (!distinct) return false;
      const slope = (distinct[1] - y0) / (distinct[0] - x0);
      if (!Number.isFinite(slope) || Math.abs(slope) < 1e-12) return false;
      const intercept = y0 - slope * x0;
      return pairs.every(([x, y]) => Math.abs(y - (slope * x + intercept)) <= 1e-9 * Math.max(1, Math.abs(y), Math.abs(slope * x + intercept)));
    });
    if (duplicate) dropped.push({ dropped: candidate, kept: duplicate });
    else kept.push(candidate);
  }
  return { kept, dropped };
}

function configureAxes(componentCount) {
  document.querySelectorAll(".axis-select").forEach((select, selectIndex) => {
    const previous = Number(select.value);
    select.innerHTML = Array.from({ length: componentCount }, (_, index) => `<option value="${index}">PC${index + 1}</option>`).join("");
    const preferred = Number.isInteger(previous) && previous < componentCount ? previous : state.axisIndices[selectIndex];
    select.value = String(Math.min(componentCount - 1, Math.max(0, preferred)));
    state.axisIndices[selectIndex] = Number(select.value);
  });
  if (new Set(state.axisIndices).size < 3 && componentCount >= 3) {
    state.axisIndices = [0, 1, 2];
    ["#x-axis", "#y-axis", "#z-axis"].forEach((selector, index) => { $(selector).value = String(index); });
  }
}

function drawCurrentChart() {
  if (state.points && state.analysis) {
    drawChart(state.points, state.analysis.labels, state.analysis);
    $("#focus-count").textContent = state.focus ? `${state.highlightIds.size} selected` : "all colored";
  }
}

function renderDriverTable(analysis, labels) {
  if (!analysis) return;
  $("#driver-mode").textContent = state.mode === "value" ? "PERFORMANCE + COST LOADINGS" : "PERFORMANCE LOADINGS";
  const plottedDimensions = state.view === "3d" ? state.axisIndices : state.axisIndices.slice(0, 2);
  let cumulative = 0;
  const rows = [];
  for (let dimension = 0; dimension < analysis.variance.length; dimension++) {
    const variance = analysis.variance[dimension];
    cumulative += variance;
    const drivers = labels.map((label, index) => ({ label, loading: analysis.loadings[index][dimension] }))
      .sort((a, b) => Math.abs(b.loading) - Math.abs(a.loading)).slice(0, 3);
    const isPlotted = plottedDimensions.includes(dimension);
    const cells = drivers.map(({ label, loading }) => `<td><span class="driver-chip ${loading >= 0 ? "positive" : "negative"}"><b>${loading >= 0 ? "+" : "−"}${Math.abs(loading).toFixed(2)}</b>${esc(label)}</span></td>`).join("");
    const interpretation = interpretComponent(analysis, labels, dimension);
    const positiveDirection = interpretation.positive.length ? interpretation.positive.join(" / ") : "no substantial positive loading";
    const negativeDirection = interpretation.negative.length ? interpretation.negative.join(" / ") : "no substantial negative loading";
    const caution = interpretation.caution ? `<small class="direction-caution">${esc(interpretation.caution)}</small>` : "";
    rows.push(`<tr class="${isPlotted ? "plotted-component" : ""}"><th scope="row">PC${dimension + 1}${isPlotted ? " <span class=\"plotted-mark\">IN VIEW</span>" : ""}</th><td>${(variance * 100).toFixed(1)}%<small>${(cumulative * 100).toFixed(1)}% cumulative</small></td><td class="interpretation-cell"><strong>${esc(interpretation.title)}</strong><small><b class="direction-plus">+ Positive PC score:</b> ${esc(positiveDirection)}<br /><b class="direction-minus">− Negative PC score:</b> ${esc(negativeDirection)}</small><small class="practical-reading"><b>In practice:</b> ${esc(interpretation.practical)}</small>${caution}</td>${cells}</tr>`);
  }
  $("#pc-driver-rows").innerHTML = rows.join("");
  const frontierCount = state.points ? Math.max(1, Math.ceil(state.points.length * 0.1)) : 0;
  $("#driver-note").textContent = `Only PC1–PC${analysis.variance.length} are computed and selectable; together they explain ${(cumulative * 100).toFixed(1)}% of variance. The + and − labels name opposite directions: positive PC scores align with higher scores on the listed + features; negative PC scores align with higher scores on the listed − features. PC1 + points toward higher average measured performance. PC2 is oriented so the top ${Math.round((frontierCount / Math.max(1, state.points?.length || 1)) * 100)}% of PC1 models has a positive median PC2 score. That puts the frontier group in the upper-right on the default PC1 × PC2 map, but individual models can still sit below it. The practical reads are benchmark-based hypotheses, not guarantees for your workload or evidence about training method.`;
}

function interpretComponent(analysis, labels, dimension) {
  const features = labels.map((label, index) => ({ label, loading: analysis.loadings[index][dimension], theme: featureTheme(label) }));
  const ranked = [...features].sort((a, b) => Math.abs(b.loading) - Math.abs(a.loading));
  const totalEnergy = features.reduce((sum, feature) => sum + feature.loading ** 2, 0) || 1;
  const positiveEnergy = features.filter((feature) => feature.loading > 0).reduce((sum, feature) => sum + feature.loading ** 2, 0);
  const negativeEnergy = features.filter((feature) => feature.loading < 0).reduce((sum, feature) => sum + feature.loading ** 2, 0);
  const signCoherence = Math.max(positiveEnergy, negativeEnergy) / totalEnergy;
  const topThemes = new Set(ranked.slice(0, 6).map((feature) => feature.theme));

  const meaningfulLoading = Math.max(0.08, Math.abs(ranked[0].loading) * 0.2);
  const positiveDrivers = features.filter((feature) => feature.loading >= meaningfulLoading).sort((a, b) => b.loading - a.loading).slice(0, 2).map((feature) => feature.label);
  const negativeDrivers = features.filter((feature) => feature.loading <= -meaningfulLoading).sort((a, b) => a.loading - b.loading).slice(0, 2).map((feature) => feature.label);
  let title, caution = "";

  const sideThemes = (sign) => {
    const groups = new Map();
    for (const feature of features) {
      if (Math.sign(feature.loading) !== sign) continue;
      groups.set(feature.theme, (groups.get(feature.theme) || 0) + feature.loading ** 2);
    }
    const rankedGroups = [...groups].sort((a, b) => b[1] - a[1]);
    if (rankedGroups[1] && rankedGroups[1][1] >= rankedGroups[0][1] * 0.55) rankedGroups.length = 2;
    else rankedGroups.length = Math.min(1, rankedGroups.length);
    return rankedGroups.map(([theme]) => theme);
  };
  const positive = sideThemes(1), negative = sideThemes(-1);
  const positiveSummary = positive.slice(0, 2).join(" / ");
  const negativeSummary = negative.slice(0, 2).join(" / ");

  if (dimension === 0 && signCoherence > 0.85 && topThemes.size >= 4) {
    title = "General capability";
  }

  else if (ranked[0].loading ** 2 / totalEnergy > 0.72) {
    const variance = (analysis.variance[dimension] * 100).toFixed(1);
    title = `${ranked[0].theme} residual`;
    caution = `Narrow signal: mostly ${ranked[0].label}; ${variance}% of variance.`;
  }

  else {
    title = positiveSummary && negativeSummary && positiveSummary !== negativeSummary
      ? `${positiveSummary} ↔ ${negativeSummary}`
      : `${ranked[0].theme} variation`;
    if (analysis.variance[dimension] < 0.02) caution = "Low-variance residual; interpret cautiously.";
  }
  const positivePractical = positiveSummary || [...new Set(positiveDrivers.map(featureTheme))].join(" / ") || "the positive-loading benchmarks";
  const negativePractical = negativeSummary || [...new Set(negativeDrivers.map(featureTheme))].join(" / ") || "the negative-loading benchmarks";
  const priceIndex = labels.findIndex((label) => label.toLowerCase().includes("price"));
  const priceLoading = priceIndex >= 0 ? analysis.loadings[priceIndex][dimension] : 0;
  const loadingFor = (text) => features.find((feature) => feature.label.includes(text))?.loading || 0;
  const bash = loadingFor("bash reliability"), documents = loadingFor("Document Arena"), searchFactuality = loadingFor("Search Arena · factuality");
  let practical;
  if (dimension === 0 && signCoherence > 0.85 && topThemes.size >= 4 && priceLoading < 0) {
    practical = "Performance/price trade-off: positive side generally tracks stronger measured benchmarks; negative side leans toward better price efficiency. Compare actual prices and your task-specific scores.";
  } else if (dimension === 0 && signCoherence > 0.85 && topThemes.size >= 4) {
    practical = "Use as a broad benchmark-strength screen: more positive (rightward in the default view) generally means stronger across this benchmark mix. Check the task-specific scores before choosing.";
  } else if (priceIndex < 0 && dimension === 1 && Math.abs(bash) > 0.3 && Math.abs(documents) > 0.2 && documents * bash < 0 && documents * searchFactuality > 0) {
    title = documents > 0 ? "Grounded interpretation ↔ operational reliability" : "Operational reliability ↔ grounded interpretation";
    practical = `${documents > 0 ? "+" : "−"} leans toward making sense of PDFs and giving more factually grounded search answers; ${bash > 0 ? "+" : "−"} leans toward reliable shell/tool use and agent task execution. A relative profile, not a direct test of retrieval or aesthetics.`;
    caution = "Search factuality has limited measured coverage; inspect a model’s measured scores (without ≈) before relying on this read.";
  } else if (priceIndex < 0 && dimension === 2 && bash > 0.3 && loadingFor("Vision Arena") > 0.2 && loadingFor("Search Arena · style-controlled") < 0) {
    title = "Mixed tool / perception residual";
    practical = "The positive side mixes tool-call reliability with vision/text scores; the negative side leans toward search, coding and user-feedback signals. This is not a single clean practical skill.";
  } else {
    practical = `A trade-off, not a universal rank: + favors ${positivePractical.toLowerCase()}; − favors ${negativePractical.toLowerCase()}. Use the side that matches your workload, then check task-specific scores.`;
  }
  return { title, positive: positiveDrivers, negative: negativeDrivers, practical, caution };
}

function featureTheme(label) {
  const value = label.toLowerCase();
  if (value.includes("price")) return "Price efficiency";
  if (value.includes("tool hallucination")) return "Tool accuracy";
  if (value.includes("bash reliability") || value.includes("tool efficiency")) return "Agent execution";
  if (value.includes("task outcome")) return "Agent task outcomes";
  if (value.includes("steerability") || value.includes("praise / complaint")) return "Agent interaction";
  if (value.includes("agent")) return "Agent capability";
  if (value.includes("vision")) return "Vision";
  if (value.includes("coding") || value.includes("code arena")) return "Coding";
  if (value.includes("search")) return "Search";
  if (value.includes("document")) return "Documents";
  if (value.includes("factuality")) return "Factuality";
  if (value.includes("text")) return "Text preference";
  return label;
}

function finite(value) { return Number.isFinite(value) ? value : null; }
function mean(values) { const items = values.filter(Number.isFinite); return items.length ? items.reduce((a, b) => a + b, 0) / items.length : 0; }
function costMetric(model) {
  const rates = [model.price?.prompt, model.price?.completion].filter((x) => Number.isFinite(x) && x > 0);
  return rates.length ? -Math.log10(Math.sqrt(rates.reduce((a, b) => a * b, 1))) : null;
}
function orientFirstComponent(points, performance, analysis) {
  const association = points.reduce((sum, point, i) => sum + point.coordinates[0] * performance[i], 0);
  if (association < 0) {
    points.forEach((point) => { point.coordinates[0] *= -1; });
    analysis?.loadings.forEach((feature) => { feature[0] *= -1; });
  }
}

// PCA component signs are arbitrary. Keep PC1 pointing toward overall measured
// performance, then orient PC2 so the top-PC1 frontier cohort sits above zero.
function orientFrontierComponent(points, analysis) {
  if (points.length < 2 || !analysis?.loadings?.length || analysis.loadings[0].length < 2) return;
  const frontierCount = Math.max(1, Math.ceil(points.length * 0.1));
  const frontier = [...points].sort((a, b) => b.coordinates[0] - a.coordinates[0]).slice(0, frontierCount);
  const scores = frontier.map((point) => point.coordinates[1]).sort((a, b) => a - b);
  const middle = Math.floor(scores.length / 2);
  const median = scores.length % 2 ? scores[middle] : (scores[middle - 1] + scores[middle]) / 2;
  if (median < 0) {
    points.forEach((point) => { point.coordinates[1] *= -1; });
    analysis.loadings.forEach((feature) => { feature[1] *= -1; });
  }
}

function chooseSpotlight(points) {
  const picked = new Set();
  const choose = (provider, pattern) => {
    const matches = points.filter((point) => cleanProvider(point.provider) === provider && pattern.test(point.name));
    matches.sort((a, b) => (b.created || 0) - (a.created || 0) || Object.keys(b.scores || {}).length - Object.keys(a.scores || {}).length || b.coordinates[0] - a.coordinates[0]);
    if (matches[0]) picked.add(matches[0].id);
  };

  // One representative from each requested OpenAI model class.
  for (const family of ["Luna", "Terra", "Sol", "Astra"]) choose("openai", new RegExp(`\\b${family}\\b`, "i"));
  // Latest measured Sonnet, Opus, and Fable representatives.
  for (const family of ["Sonnet", "Opus", "Fable"]) choose("anthropic", new RegExp(`\\b${family}\\b`, "i"));
  // DeepSeek's current distinct model lines.
  for (const pattern of [/deepseek.*v4\.1.*flash/i, /deepseek.*v4.*pro/i, /deepseek.*v4.*flash/i, /deepseek.*v3\.2/i]) choose("deepseek", pattern);
  // Current Google families: the four Gemini 4 variants, Flash, Pro, and Gemma.
  for (const pattern of [/^Gemini 4 Neon/i, /^Gemini 4 Hydrogen/i, /^Gemini 4 Carbon/i, /^Gemini 4 Argon/i, /^Gemini .*Flash/i, /^Gemini .*Pro/i, /^Gemma/i]) choose("google", pattern);

  // Add three strong models from other labs so the map has useful reference points.
  const excludedProviders = new Set(["openai", "anthropic", "deepseek", "google"]);
  const bestByProvider = new Map();
  for (const point of points) {
    const provider = cleanProvider(point.provider);
    if (excludedProviders.has(provider)) continue;
    const current = bestByProvider.get(provider);
    if (!current || point.coordinates[0] > current.coordinates[0]) bestByProvider.set(provider, point);
  }
  [...bestByProvider.values()].sort((a, b) => b.coordinates[0] - a.coordinates[0]).slice(0, 3).forEach((point) => picked.add(point.id));
  return picked;
}
function cleanProvider(value) { return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, ""); }

// Standardize columns, iteratively reconstruct only missing cells, and fit PCA.
function pcaWithMissing(input, labels) {
  const n = input.length, p = input[0]?.length || 0;
  const means = Array.from({ length: p }, (_, j) => mean(input.map((row) => row[j]).filter(Number.isFinite)));
  const scales = Array.from({ length: p }, (_, j) => {
    const values = input.map((row) => row[j]).filter(Number.isFinite);
    const avg = mean(values), variance = mean(values.map((x) => (x - avg) ** 2));
    return Math.sqrt(variance) || 1;
  });
  const missing = input.map((row) => row.map((value) => !Number.isFinite(value)));
  const matrix = input.map((row) => row.map((value, j) => Number.isFinite(value) ? (value - means[j]) / scales[j] : 0));
  const rank = Math.max(1, Math.min(3, p, n - 1));
  for (let iteration = 0; iteration < 35; iteration++) {
    const model = fitPca(matrix, rank);
    let change = 0;
    for (let i = 0; i < n; i++) for (let j = 0; j < p; j++) if (missing[i][j]) {
      const prediction = model.scores[i].reduce((sum, score, d) => sum + score * model.loadings[j][d], 0);
      const delta = prediction - matrix[i][j];
      matrix[i][j] += 0.65 * delta;
      change = Math.max(change, Math.abs(delta));
    }
    if (change < 1e-4) break;
  }
  const dimensions = Math.max(1, Math.min(3, p, n - 1));
  const fitted = fitPca(matrix, dimensions);
  return { ...fitted, matrix, missing, means, scales, estimated: missing, labels };
}

function fitPca(matrix, dimensions) {
  const n = matrix.length, p = matrix[0].length;
  const covariance = Array.from({ length: p }, (_, a) => Array.from({ length: p }, (_, b) => matrix.reduce((sum, row) => sum + row[a] * row[b], 0) / Math.max(1, n - 1)));
  const { values, vectors } = jacobi(covariance);
  const order = values.map((value, i) => i).sort((a, b) => values[b] - values[a]).slice(0, dimensions);
  const loadings = Array.from({ length: p }, (_, j) => order.map((k) => vectors[j][k]));
  const scores = matrix.map((row) => order.map((k) => row.reduce((sum, value, j) => sum + value * vectors[j][k], 0)));
  const total = values.reduce((sum, value) => sum + Math.max(0, value), 0) || 1;
  return { loadings, scores, variance: order.map((i) => Math.max(0, values[i]) / total) };
}

function jacobi(source) {
  const n = source.length, a = source.map((row) => row.slice());
  const v = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i === j ? 1 : 0));
  for (let iteration = 0; iteration < Math.max(1, n * n * 12); iteration++) {
    let p = 0, q = 0, max = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (Math.abs(a[i][j]) > max) { max = Math.abs(a[i][j]); p = i; q = j; }
    if (max < 1e-10) break;
    const angle = 0.5 * Math.atan2(2 * a[p][q], a[q][q] - a[p][p]);
    const c = Math.cos(angle), s = Math.sin(angle), app = a[p][p], aqq = a[q][q], apq = a[p][q];
    a[p][p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q][q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p][q] = a[q][p] = 0;
    for (let k = 0; k < n; k++) if (k !== p && k !== q) { const akp = a[k][p], akq = a[k][q]; a[k][p] = a[p][k] = c * akp - s * akq; a[k][q] = a[q][k] = s * akp + c * akq; }
    for (let k = 0; k < n; k++) { const vkp = v[k][p], vkq = v[k][q]; v[k][p] = c * vkp - s * vkq; v[k][q] = s * vkp + c * vkq; }
  }
  return { values: a.map((row, i) => row[i]), vectors: v };
}

function drawChart(points, labels, analysis) {
  const host = $("#chart-wrap"), width = Math.max(320, host.clientWidth), height = host.clientHeight || 430;
  const families = [...new Set(points.map((point) => point.provider || "Unknown"))];
  const colors = new Map(families.map((name, i) => [name, PALETTE[i % PALETTE.length]]));
  state.labelIds = new Set(points.filter((point) => state.highlightIds.has(point.id))
    .sort((a, b) => b.coordinates[0] - a.coordinates[0])
    .slice(0, state.labelCount).map((point) => point.id));
  state.colors = colors;
  host.classList.toggle("is-3d", state.view === "3d");
  if (state.view === "3d") draw3D(host, points, labels, analysis, colors, width, height);
  else draw2D(host, points, labels, analysis, colors, width, height);
}

function contextPoint(point) { return state.focus && !state.highlightIds.has(point.id); }

function draw2D(host, points, labels, analysis, colors, width, height) {
  const mobile = width < 550, margin = { top: 26, right: mobile ? 16 : 34, bottom: 56, left: mobile ? 49 : 62 };
  const plotW = width - margin.left - margin.right, plotH = height - margin.top - margin.bottom;
  const [xIndex, yIndex] = state.axisIndices;
  const xs = points.map((point) => point.coordinates[xIndex] || 0), ys = points.map((point) => point.coordinates[yIndex] || 0);
  const extent = (values) => { let min = Math.min(...values), max = Math.max(...values); if (min === max) { min -= 1; max += 1; } const pad = (max - min) * .12; return [min - pad, max + pad]; };
  const [xMin, xMax] = extent(xs), [yMin, yMax] = extent(ys);
  const x = (v) => margin.left + ((v - xMin) / (xMax - xMin)) * plotW;
  const y = (v) => margin.top + (1 - (v - yMin) / (yMax - yMin)) * plotH;
  const ticks = (min, max, count = 4) => Array.from({ length: count + 1 }, (_, i) => min + (max - min) * i / count);
  const xTicks = ticks(xMin, xMax), yTicks = ticks(yMin, yMax);
  const xLabel = `PC${xIndex + 1}`, yLabel = `PC${yIndex + 1}`;
  const drivers = componentDrivers(labels, analysis, xIndex);
  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Model PCA scatter plot: ${xLabel} by ${yLabel}">`;
  xTicks.forEach((tick) => { const px = x(tick); svg += `<line class="grid-line" x1="${px}" y1="${margin.top}" x2="${px}" y2="${margin.top + plotH}"/><text class="tick-label" text-anchor="middle" x="${px}" y="${height - margin.bottom + 18}">${tick.toFixed(1)}</text>`; });
  yTicks.forEach((tick) => { const py = y(tick); svg += `<line class="grid-line" x1="${margin.left}" y1="${py}" x2="${margin.left + plotW}" y2="${py}"/><text class="tick-label" text-anchor="end" x="${margin.left - 10}" y="${py + 3}">${tick.toFixed(1)}</text>`; });
  if (xMin < 0 && xMax > 0) svg += `<line class="zero-line" x1="${x(0)}" y1="${margin.top}" x2="${x(0)}" y2="${margin.top + plotH}"/>`;
  if (yMin < 0 && yMax > 0) svg += `<line class="zero-line" x1="${margin.left}" y1="${y(0)}" x2="${margin.left + plotW}" y2="${y(0)}"/>`;
  svg += `<text class="axis-label" text-anchor="middle" x="${margin.left + plotW / 2}" y="${height - 12}">${xLabel} · ${(analysis.variance[xIndex] * 100).toFixed(1)}% variance</text>`;
  svg += `<text class="axis-label" text-anchor="middle" transform="translate(13 ${margin.top + plotH / 2}) rotate(-90)">${yLabel} · ${(analysis.variance[yIndex] * 100).toFixed(1)}% variance</text>`;
  svg += `<text class="tick-label" x="${margin.left + 2}" y="${margin.top - 9}">${xLabel} drivers: ${esc(drivers)}</text>`;
  const labelPoints = points.filter((point) => state.labelIds.has(point.id)).map((point) => ({
    point, x: x(point.coordinates[xIndex] || 0), y: y(point.coordinates[yIndex] || 0), text: shortName(point.name),
  }));
  points.forEach((point) => {
    const cx = x(point.coordinates[xIndex] || 0), cy = y(point.coordinates[yIndex] || 0), selected = state.selected === point.id;
    svg += `<circle class="point${contextPoint(point) ? " context" : ""}${selected ? " selected" : ""}" data-index="${point.index}" cx="${cx}" cy="${cy}" r="${selected ? 6.8 : state.highlightIds.has(point.id) ? 5.2 : 4.1}" fill="${colors.get(point.provider || "Unknown")}" stroke="white" stroke-width="1.3" tabindex="0" role="button" aria-label="${esc(point.name)}"/>`;
  });
  svg += calloutMarkup(labelPoints, {
    left: margin.left + 4, top: margin.top + 10,
    right: margin.left + plotW - 4, bottom: margin.top + plotH - 4,
  });
  svg += `</svg>`;
  host.innerHTML = svg;
  bindPoints(host, points, [xIndex, yIndex]);
}

function draw3D(host, points, labels, analysis, colors, width, height) {
  const axisIndices = state.axisIndices;
  const domains = axisIndices.map((dimension) => {
    const values = points.map((point) => point.coordinates[dimension]);
    const min = Math.min(...values), max = Math.max(...values), mid = (min + max) / 2;
    return { min, max, mid, half: (max - min) / 2 || 1 };
  });
  const normalized = points.map((point) => axisIndices.map((dimension, axis) => (point.coordinates[dimension] - domains[axis].mid) / domains[axis].half));
  const size = Math.min(width - 48, height - 48) * 0.39, centerX = width / 2, centerY = height / 2 + 5;
  const camera = 3.8, cx = Math.cos(state.rotationX), sx = Math.sin(state.rotationX), cy = Math.cos(state.rotationY), sy = Math.sin(state.rotationY);
  const project = ([x, y, z]) => {
    const rx = x * cy + z * sy, rz = -x * sy + z * cy;
    const ry = y * cx - rz * sx, depth = y * sx + rz * cx;
    const perspective = camera / (camera - depth * 0.58);
    return { x: centerX + rx * size * perspective, y: centerY - ry * size * perspective, depth, perspective };
  };
  const origin = project([0, 0, 0]);
  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Interactive three-dimensional model PCA plot; drag to rotate">`;
  const axisColors = ["#2e7257", "#c6794f", "#537a9c"];
  for (let axis = 0; axis < 3; axis++) {
    const end = project([axis === 0 ? 1 : 0, axis === 1 ? 1 : 0, axis === 2 ? 1 : 0]);
    svg += `<line class="axis-3d" stroke="${axisColors[axis]}" x1="${origin.x}" y1="${origin.y}" x2="${end.x}" y2="${end.y}"/>`;
    const labelX = end.x + (end.x - origin.x) * .06, labelY = end.y + (end.y - origin.y) * .06;
    const dimension = axisIndices[axis], label = `PC${dimension + 1} · ${(analysis.variance[dimension] * 100).toFixed(1)}%`;
    svg += `<text class="axis-3d-label" fill="${axisColors[axis]}" x="${labelX}" y="${labelY}">${esc(label)}</text>`;
  }
  const ordered = points.map((point, index) => ({ point, index, screen: project(normalized[index]) })).sort((a, b) => a.screen.depth - b.screen.depth);
  for (const item of ordered) {
    const { point, screen } = item, selected = state.selected === point.id;
    svg += `<circle class="point${contextPoint(point) ? " context" : ""}${selected ? " selected" : ""}" data-index="${point.index}" cx="${screen.x}" cy="${screen.y}" r="${(selected ? 6.8 : state.highlightIds.has(point.id) ? 5.2 : 4.1) * Math.max(.72, screen.perspective)}" fill="${colors.get(point.provider || "Unknown")}" stroke="white" stroke-width="1.3" tabindex="0" role="button" aria-label="${esc(point.name)}"/>`;
  }
  const labelPoints = ordered.filter(({ point }) => state.labelIds.has(point.id)).map(({ point, screen }) => ({
    point, x: screen.x, y: screen.y, text: shortName(point.name),
  }));
  svg += calloutMarkup(labelPoints, { left: 8, top: 24, right: width - 8, bottom: height - 24 });
  svg += `</svg>`;
  host.innerHTML = svg;
  bindPoints(host, points, axisIndices);
}

function componentDrivers(labels, analysis, dimension) {
  return labels.map((label, index) => ({ label, loading: analysis.loadings[index][dimension] }))
    .sort((a, b) => Math.abs(b.loading) - Math.abs(a.loading)).slice(0, 3)
    .map(({ label, loading }) => `${loading >= 0 ? "+" : "−"}${label}`).join(" · ");
}

function calloutMarkup(items, bounds) {
  if (!calloutMeasureContext) calloutMeasureContext = document.createElement("canvas").getContext("2d");
  const context = calloutMeasureContext;
  if (context) context.font = '600 10px "DM Sans", sans-serif';
  const maxWidth = Math.min(190, bounds.right - bounds.left - 4);
  const placed = [];
  const blockers = items.map((item) => ({ x: item.x, y: item.y, id: item.point.id }));
  const directions = Array.from({ length: 16 }, (_, index) => {
    const angle = index * Math.PI / 8;
    return [Math.cos(angle), Math.sin(angle)];
  });
  const offsets = [15, 24, 34, 46, 60, 78, 100, 125, 150, 178];
  const sorted = [...items].sort((a, b) => b.point.coordinates[0] - a.point.coordinates[0]);

  for (const item of sorted) {
    let text = item.text;
    const measure = (value) => context ? context.measureText(value).width : value.length * 5.4;
    while (text.length > 8 && measure(text) + 14 > maxWidth) text = `${text.slice(0, -2).trimEnd()}…`;
    const box = { width: Math.min(maxWidth, Math.max(54, measure(text) + 14)), height: 18 };
    let best = null;
    for (const offset of offsets) for (const [dx, dy] of directions) {
      const desiredX = item.x + dx * offset, desiredY = item.y + dy * offset;
      const x = Math.max(bounds.left, Math.min(bounds.right - box.width, desiredX - box.width / 2));
      const y = Math.max(bounds.top, Math.min(bounds.bottom - box.height, desiredY - box.height / 2));
      const clampedDistance = Math.abs(x + box.width / 2 - desiredX) + Math.abs(y + box.height / 2 - desiredY);
      const candidate = { x, y, width: box.width, height: box.height, point: item.point, anchorX: item.x, anchorY: item.y, text };
      let overlapArea = 0;
      for (const other of placed) overlapArea += rectOverlap(candidate, other);
      const pointHits = blockers.reduce((count, point) => count + (point.id !== item.point.id && point.x >= x - 3 && point.x <= x + box.width + 3 && point.y >= y - 3 && point.y <= y + box.height + 3 ? 1 : 0), 0);
      const score = overlapArea * 5000 + pointHits * 1200 + clampedDistance * 2 + offset * 0.35;
      if (!best || score < best.score) best = { ...candidate, score };
    }
    placed.push(best);
  }

  return placed.map((label) => {
    const edgeX = Math.max(label.x, Math.min(label.x + label.width, label.anchorX));
    const edgeY = Math.max(label.y, Math.min(label.y + label.height, label.anchorY));
    const connector = Math.hypot(edgeX - label.anchorX, edgeY - label.anchorY) > 5
      ? `<line class="callout-line" x1="${label.anchorX}" y1="${label.anchorY}" x2="${edgeX}" y2="${edgeY}"/>`
      : "";
    return `<g class="model-callout" aria-hidden="true">${connector}<rect class="callout-box" x="${label.x}" y="${label.y}" width="${label.width}" height="${label.height}" rx="4"/><text class="callout-label" x="${label.x + 7}" y="${label.y + 12}">${esc(label.text)}</text></g>`;
  }).join("");
}

function rectOverlap(a, b) {
  const gutter = 3;
  const width = Math.max(0, Math.min(a.x + a.width + gutter, b.x + b.width + gutter) - Math.max(a.x - gutter, b.x - gutter));
  const height = Math.max(0, Math.min(a.y + a.height + gutter, b.y + b.height + gutter) - Math.max(a.y - gutter, b.y - gutter));
  return width * height;
}

function bindPoints(host, points, dimensions) {
  host.querySelectorAll(".point").forEach((circle) => {
    const point = points[Number(circle.dataset.index)];
    circle.addEventListener("click", () => showModel(point));
    circle.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); showModel(point); } });
    circle.addEventListener("mouseenter", () => { circle.setAttribute("r", "7"); });
    circle.addEventListener("mouseleave", () => { circle.setAttribute("r", state.selected === point.id ? "6.8" : state.highlightIds.has(point.id) ? "5.2" : "4.1"); });
    const tooltip = dimensions.map((dimension) => `PC${dimension + 1} ${point.coordinates[dimension].toFixed(2)}`).join(" · ");
    circle.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "title")).textContent = `${point.name} · ${tooltip}`;
  });
}

function configureLabelControl() {
  const control = $("#label-count");
  if (!control || !state.highlightIds) return;
  const maximum = state.highlightIds.size;
  control.max = String(maximum);
  if (!state.labelCountCustomized) {
    state.labelCount = window.matchMedia("(max-width: 700px)").matches ? Math.min(6, maximum) : maximum;
  } else {
    state.labelCount = Math.min(state.labelCount, maximum);
  }
  control.value = String(state.labelCount);
  updateLabelCountOutput();
}

function handleLabelCountChange(event) {
  const count = Number(event.currentTarget.value);
  const changed = count !== state.labelCount || !state.labelCountCustomized;
  state.labelCount = count;
  state.labelCountCustomized = true;
  updateLabelCountOutput();
  if (changed) drawCurrentChart();
}

function updateLabelCountOutput() {
  const output = $("#label-count-value");
  if (output) output.value = `${state.labelCount} / ${state.highlightIds?.size ?? 0}`;
}

function shortName(name) { return String(name).replace(/\s*\([^)]*\)/g, "").replace(/\s+\d{4}-\d{2}-\d{2}\b/g, "").replace(/[- ]\d{8}\b/g, "").trim(); }
function renderFamilies(points) {
  const counts = new Map();
  points.filter((point) => !state.focus || state.highlightIds.has(point.id)).forEach((point) => counts.set(point.provider || "Unknown", (counts.get(point.provider || "Unknown") || 0) + 1));
  $("#family-list").innerHTML = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, count]) => `<div class="family-chip"><span class="family-dot" style="background:${state.colors.get(name)}"></span>${esc(name)} <b>${count}</b></div>`).join("");
}

function showModel(point) {
  state.selected = point.id;
  const benchmarkRows = state.data.benchmarks.map((benchmark) => {
    const index = state.activeBenchmarks.findIndex((active) => active.key === benchmark.key);
    const duplicate = state.duplicateBenchmarks.find(({ dropped }) => dropped.key === benchmark.key);
    const estimate = index >= 0 && point.estimated[index];
    const measured = point.scores?.[benchmark.key];
    const score = Number.isFinite(measured)
      ? measured
      : index >= 0 ? state.analysis.matrix[point.index][index] * state.analysis.scales[index] + state.analysis.means[index] : null;
    const display = Number.isFinite(score) ? score.toFixed(1) : "—";
    const label = duplicate ? `${benchmark.label} · excluded from PCA (copy of ${duplicate.kept.label})` : benchmark.label;
    return `<div class="detail-row"><span>${esc(label)}</span><span class="${estimate ? "estimated" : ""}">${estimate ? "≈ " : ""}${display}</span></div>`;
  }).join("");
  const price = point.price;
  const costIndex = state.activeBenchmarks.length;
  const inferredRate = state.mode === "value" && point.estimated[costIndex]
    ? 10 ** -(state.analysis.matrix[point.index][costIndex] * state.analysis.scales[costIndex] + state.analysis.means[costIndex])
    : null;
  const priceInfo = price && (Number.isFinite(price.prompt) || Number.isFinite(price.completion))
    ? `<div class="detail-row"><span>Input / output · $ per 1M tokens</span><span>$${fmt(price.prompt)} / $${fmt(price.completion)}</span></div>`
    : `<div class="detail-row"><span>Input / output · $ per 1M tokens</span><span class="estimated">${Number.isFinite(inferredRate) ? `≈$${fmt(inferredRate)} geometric mean` : "Not listed"}</span></div>`;
  const components = point.coordinates.slice(0, 10).map((score, i) => `<span class="component-pill">PC${i + 1} ${score.toFixed(2)}</span>`).join("");
  $("#model-details").innerHTML = `<div class="detail-family">${esc(point.provider || "Unknown provider")}</div><h2>${esc(point.name)}</h2><div class="detail-sub">${esc(point.id)}${point.license ? ` · ${esc(point.license)}` : ""}</div><div class="component-score">${components}</div><div class="detail-table">${benchmarkRows}${priceInfo}</div><div class="price-note">≈ indicates an iterative low-rank estimate, not a measured benchmark. Duplicate scores remain visible above but are excluded from PCA. A geometric-mean price is only a projection when no provider price is listed. Listed rates may vary.</div>`;
  $("#model-dialog").showModal();
  drawCurrentChart();
}
function fmt(value) { return Number.isFinite(value) ? value.toFixed(value < .01 ? 4 : 2) : "—"; }

window.addEventListener("resize", () => { if (state.points) { configureLabelControl(); drawChart(state.points, state.analysis.labels, state.analysis); renderFamilies(state.points); } });
start();
