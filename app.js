const PALETTE = ["#2e7257", "#c6794f", "#537a9c", "#9672a7", "#c19a42", "#4e9690", "#bd6471", "#66737d", "#839b4e", "#9c7355"];
const state = { data: null, mode: "performance", deemphasize: true, selected: null, analysis: null };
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
  $("#deemphasize-toggle").addEventListener("change", (event) => { state.deemphasize = event.target.checked; render(); });
  $("#about-button").addEventListener("click", () => $("#about-dialog").showModal());
}

function render() {
  const { models, benchmarks, generatedAt } = state.data;
  const mode = state.mode;
  const fields = benchmarks.map((benchmark) => benchmark.key);
  const includeCost = mode === "value";
  const values = models.map((model) => fields.map((field) => finite(model.scores?.[field])));
  if (includeCost) values.forEach((row, i) => row.push(costMetric(models[i])));
  const labels = benchmarks.map((benchmark) => benchmark.label);
  if (includeCost) labels.push("Price efficiency");
  const analysis = pcaWithMissing(values, labels);
  state.analysis = analysis;
  const points = models.map((model, index) => ({ ...model, index, coordinates: analysis.scores[index], estimated: analysis.estimated[index] }));
  orientFirstComponent(points, analysis.matrix.map((row) => mean(row.slice(0, fields.length))));
  state.points = points;
  const current = new Date(generatedAt || Date.now());
  $("#updated-label").textContent = `UPDATED ${current.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" }).toUpperCase()}`;
  $("#model-count").textContent = `${models.length} models`;
  $("#benchmark-count").textContent = `${benchmarks.length} benchmarks${includeCost ? " + cost" : ""}`;
  $("#mode-caption").textContent = includeCost ? "PERFORMANCE + COST" : "PERFORMANCE ONLY";
  $("#chart-title").textContent = includeCost ? "Performance meets price efficiency" : "The strongest models rise to the right";
  $("#axis-note").textContent = includeCost ? "Price is based on OpenRouter input/output rates; unknown prices are estimated and marked in details." : "Axes are data-driven; direction is oriented so stronger performance trends right.";
  const estimates = analysis.estimated.reduce((count, row) => count + row.slice(0, fields.length).filter(Boolean).length, 0);
  $("#loading-note").hidden = estimates === 0;
  if (estimates) $("#loading-note").textContent = `${estimates} benchmark value${estimates === 1 ? "" : "s"} estimated via low-rank projection (≈).`;
  $("#read-title").textContent = includeCost ? "Cheap and capable is its own kind of signal." : "A useful map, not a final answer.";
  $("#read-copy").textContent = includeCost
    ? "The second view adds log price per million tokens to the performance matrix. Inspect the axis loadings and actual provider prices: a component is a pattern, not a promise of value."
    : "Principal components compress correlated benchmark scores into a few independent axes. Models near each other have similar score profiles; select one for its measured and estimated scores.";
  drawChart(points, labels, analysis);
  renderFamilies(points);
}

function finite(value) { return Number.isFinite(value) ? value : null; }
function mean(values) { const items = values.filter(Number.isFinite); return items.length ? items.reduce((a, b) => a + b, 0) / items.length : 0; }
function costMetric(model) {
  const rates = [model.price?.prompt, model.price?.completion].filter((x) => Number.isFinite(x) && x > 0);
  return rates.length ? -Math.log10(Math.sqrt(rates.reduce((a, b) => a * b, 1))) : null;
}
function orientFirstComponent(points, performance) {
  const association = points.reduce((sum, point, i) => sum + point.coordinates[0] * performance[i], 0);
  if (association < 0) points.forEach((point) => { point.coordinates[0] *= -1; });
}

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
  const rank = Math.max(1, Math.min(3, p - 1, n - 1));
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
  const fitted = fitPca(matrix, rank);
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
  const mobile = width < 550, margin = { top: 24, right: mobile ? 16 : 34, bottom: 56, left: mobile ? 49 : 62 };
  const plotW = width - margin.left - margin.right, plotH = height - margin.top - margin.bottom;
  const xs = points.map((point) => point.coordinates[0] || 0), ys = points.map((point) => point.coordinates[1] || 0);
  const extent = (values) => { let min = Math.min(...values), max = Math.max(...values); if (min === max) { min -= 1; max += 1; } const pad = (max - min) * .12; return [min - pad, max + pad]; };
  const [xMin, xMax] = extent(xs), [yMin, yMax] = extent(ys);
  const x = (v) => margin.left + ((v - xMin) / (xMax - xMin)) * plotW;
  const y = (v) => margin.top + (1 - (v - yMin) / (yMax - yMin)) * plotH;
  const ticks = (min, max, count = 4) => Array.from({ length: count + 1 }, (_, i) => min + (max - min) * i / count);
  const xTicks = ticks(xMin, xMax), yTicks = ticks(yMin, yMax);
  const families = [...new Set(points.map((point) => point.provider || "Unknown"))];
  const colors = new Map(families.map((name, i) => [name, PALETTE[i % PALETTE.length]]));
  const performanceScores = points.map((point) => mean(analysis.matrix[point.index].slice(0, state.data.benchmarks.length)));
  const sorted = [...performanceScores].sort((a, b) => a - b), weakThreshold = sorted[Math.floor(sorted.length / 3)] ?? -Infinity;
  const oldThreshold = Date.now() / 1000 - 18 * 30.44 * 86400;
  const dimmed = (point) => state.deemphasize && ((Number.isFinite(point.created) && point.created < oldThreshold) || performanceScores[point.index] <= weakThreshold);
  const loadingNames = labels.map((label, j) => ({ label, loading: analysis.loadings[j][0] }))
    .sort((a, b) => Math.abs(b.loading) - Math.abs(a.loading)).slice(0, 3)
    .map(({ label, loading }) => `${loading >= 0 ? "+" : "−"}${label}`).join(" · ");
  let svg = `<svg viewBox="0 0 ${width} ${height}" role="img" aria-label="Scatter plot of models using principal components">`;
  xTicks.forEach((tick) => { const px = x(tick); svg += `<line class="grid-line" x1="${px}" y1="${margin.top}" x2="${px}" y2="${margin.top + plotH}"/><text class="tick-label" text-anchor="middle" x="${px}" y="${height - margin.bottom + 18}">${tick.toFixed(1)}</text>`; });
  yTicks.forEach((tick) => { const py = y(tick); svg += `<line class="grid-line" x1="${margin.left}" y1="${py}" x2="${margin.left + plotW}" y2="${py}"/><text class="tick-label" text-anchor="end" x="${margin.left - 10}" y="${py + 3}">${tick.toFixed(1)}</text>`; });
  if (xMin < 0 && xMax > 0) svg += `<line class="zero-line" x1="${x(0)}" y1="${margin.top}" x2="${x(0)}" y2="${margin.top + plotH}"/>`;
  if (yMin < 0 && yMax > 0) svg += `<line class="zero-line" x1="${margin.left}" y1="${y(0)}" x2="${margin.left + plotW}" y2="${y(0)}"/>`;
  svg += `<text class="axis-label" text-anchor="middle" x="${margin.left + plotW / 2}" y="${height - 12}">PC1 · ${(analysis.variance[0] * 100).toFixed(0)}% variance</text>`;
  svg += `<text class="axis-label" text-anchor="middle" transform="translate(13 ${margin.top + plotH / 2}) rotate(-90)">PC2 · ${((analysis.variance[1] || 0) * 100).toFixed(0)}% variance</text>`;
  svg += `<text class="tick-label" x="${margin.left + 2}" y="${margin.top - 8}">PC1 drivers: ${esc(loadingNames)}</text>`;
  const labelPoints = [...points].sort((a, b) => b.coordinates[0] - a.coordinates[0]).slice(0, mobile ? 3 : 5);
  points.forEach((point) => {
    const cx = x(point.coordinates[0] || 0), cy = y(point.coordinates[1] || 0), selected = state.selected === point.id;
    svg += `<circle class="point${dimmed(point) ? " dimmed" : ""}${selected ? " selected" : ""}" data-index="${point.index}" cx="${cx}" cy="${cy}" r="${selected ? 6.7 : 5}" fill="${colors.get(point.provider || "Unknown")}" stroke="white" stroke-width="1.5" tabindex="0" role="button" aria-label="${esc(point.name)}"/>`;
  });
  labelPoints.forEach((point) => { const cx = x(point.coordinates[0] || 0), cy = y(point.coordinates[1] || 0); svg += `<text class="point-label" x="${cx + 8}" y="${cy - 8}">${esc(shortName(point.name))}</text>`; });
  svg += `</svg>`;
  host.innerHTML = svg;
  host.querySelectorAll(".point").forEach((circle) => {
    const point = points[Number(circle.dataset.index)];
    circle.addEventListener("click", () => showModel(point));
    circle.addEventListener("keydown", (event) => { if (event.key === "Enter" || event.key === " ") { event.preventDefault(); showModel(point); } });
    circle.addEventListener("mouseenter", () => { circle.setAttribute("r", "7"); });
    circle.addEventListener("mouseleave", () => { circle.setAttribute("r", state.selected === point.id ? "6.7" : "5"); });
    circle.appendChild(document.createElementNS("http://www.w3.org/2000/svg", "title")).textContent = `${point.name} · PC1 ${point.coordinates[0].toFixed(2)} · PC2 ${(point.coordinates[1] || 0).toFixed(2)}`;
  });
  state.colors = colors;
  state.dimmed = dimmed;
}

function shortName(name) { return String(name).replace(/\s*\([^)]*\)/g, "").replace(/\s+(\d{4}-\d{2}-\d{2}).*/, "").trim(); }
function renderFamilies(points) {
  const counts = new Map();
  points.forEach((point) => counts.set(point.provider || "Unknown", (counts.get(point.provider || "Unknown") || 0) + 1));
  $("#family-list").innerHTML = [...counts].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([name, count]) => `<div class="family-chip"><span class="family-dot" style="background:${state.colors.get(name)}"></span>${esc(name)} <b>${count}</b></div>`).join("");
}

function showModel(point) {
  state.selected = point.id;
  const benchmarkRows = state.data.benchmarks.map((benchmark, index) => {
    const estimate = point.estimated[index];
    const measured = point.scores?.[benchmark.key];
    const score = Number.isFinite(measured)
      ? measured
      : state.analysis.matrix[point.index][index] * state.analysis.scales[index] + state.analysis.means[index];
    const display = Number.isFinite(score) ? score.toFixed(1) : "—";
    return `<div class="detail-row"><span>${esc(benchmark.label)}</span><span class="${estimate ? "estimated" : ""}">${estimate ? "≈ " : ""}${display}</span></div>`;
  }).join("");
  const price = point.price;
  const costIndex = state.data.benchmarks.length;
  const inferredRate = state.mode === "value" && point.estimated[costIndex]
    ? 10 ** -(state.analysis.matrix[point.index][costIndex] * state.analysis.scales[costIndex] + state.analysis.means[costIndex])
    : null;
  const priceInfo = price && (Number.isFinite(price.prompt) || Number.isFinite(price.completion))
    ? `<div class="detail-row"><span>Input / output · $ per 1M tokens</span><span>$${fmt(price.prompt)} / $${fmt(price.completion)}</span></div>`
    : `<div class="detail-row"><span>Input / output · $ per 1M tokens</span><span class="estimated">${Number.isFinite(inferredRate) ? `≈$${fmt(inferredRate)} geometric mean` : "Not listed"}</span></div>`;
  const components = point.coordinates.slice(0, 3).map((score, i) => `<span class="component-pill">PC${i + 1} ${score.toFixed(2)}</span>`).join("");
  $("#model-details").innerHTML = `<div class="detail-family">${esc(point.provider || "Unknown provider")}</div><h2>${esc(point.name)}</h2><div class="detail-sub">${esc(point.id)}${point.license ? ` · ${esc(point.license)}` : ""}</div><div class="component-score">${components}</div><div class="detail-table">${benchmarkRows}${priceInfo}</div><div class="price-note">≈ indicates an iterative low-rank estimate, not a measured benchmark. A geometric-mean price is only a projection when no provider price is listed. Listed rates may vary.</div>`;
  $("#model-dialog").showModal();
  render();
}
function fmt(value) { return Number.isFinite(value) ? value.toFixed(value < .01 ? 4 : 2) : "—"; }

window.addEventListener("resize", () => { if (state.points) { drawChart(state.points, state.analysis.labels, state.analysis); renderFamilies(state.points); } });
start();
