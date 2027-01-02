import init, { PlantModel, Settings, simulate } from "./pkg/pidstack_playground.js";
import { fields, encodeExperiment, decodeExperiment, lessonExperiment } from "./experiment.js";

const ROW_SIZE = 13;
const form = document.querySelector("#settings");
const error = document.querySelector("#error");
const parametersToggle = document.querySelector("#parameters-toggle");
const narrowLayout = window.matchMedia("(max-width: 800px)");
function setParametersExpanded(expanded) {
  form.hidden = !expanded;
  parametersToggle.textContent = expanded ? "Hide" : "Adjust";
  parametersToggle.setAttribute("aria-expanded", String(expanded));
}
function syncParametersLayout() {
  parametersToggle.hidden = !narrowLayout.matches;
  setParametersExpanded(!narrowLayout.matches);
}
syncParametersLayout();
narrowLayout.addEventListener("change", syncParametersLayout);
parametersToggle.addEventListener("click", () => setParametersExpanded(form.hidden));
const status = document.querySelector("#status");
const reset = document.querySelector("#reset");
const share = document.querySelector("#share");
const linkError = document.querySelector("#link-error");
const plantModel = document.querySelector("#plant_model");
const referenceMode = document.querySelector("#reference_mode");
const controls = new Map();
const sampleTime = document.querySelector("#sample-time");
const theme = document.querySelector("#theme");
const presetButtons = [...document.querySelectorAll("[data-preset]")];
const presets = { p: [2, 0, 0], pi: [2, 1, 0], pid: [2, 1, 0.1] };
let currentData = null;
let currentRun = null;
let pinnedRun = null;
let splitComparison = false;
const pinRun = document.querySelector("#pin-run");
const clearRun = document.querySelector("#clear-run");
const splitRun = document.querySelector("#split-run");
const showTerms = document.querySelector("#show-terms");
const windupDemo = document.querySelector("#windup-demo");
const plots = new Map();
function syncChartViews() {
  const profile = referenceMode.value === "profile";
  const slew = outputSlew.checked;
  document.querySelector("#motion-plots").hidden = !profile;
  document.querySelector("#slew-plot-panel").hidden = !slew;
  const results = document.querySelector(".results");
  results.classList.toggle("multiple-charts", profile || slew);
  results.classList.toggle("all-charts", profile && slew);
}
const desktopLayout = window.matchMedia("(min-width: 1024px) and (min-height: 700px)");

function applyTheme(value) {
  if (value === "light" || value === "dark") document.documentElement.dataset.theme = value;
  else delete document.documentElement.dataset.theme;
}
try { theme.value = localStorage.getItem("pidstack-theme") || "system"; } catch { /* private browsing */ }
if (!["system", "light", "dark"].includes(theme.value)) theme.value = "system";
applyTheme(theme.value);
theme.addEventListener("change", () => {
  applyTheme(theme.value);
  try { localStorage.setItem("pidstack-theme", theme.value); } catch { /* private browsing */ }
});

for (const [key, title, min, max, step, group] of fields) {
  const container = document.createElement("div");
  container.className = "control";
  const label = document.createElement("label");
  label.htmlFor = key;
  label.textContent = title;
  const number = document.createElement("input");
  Object.assign(number, { type: "number", id: key, name: key, min, max, step, required: true });
  const slider = document.createElement("input");
  Object.assign(slider, { type: "range", min, max, step });
  slider.setAttribute("aria-label", title + " slider");
  slider.addEventListener("input", () => { number.value = slider.value; });
  number.addEventListener("input", () => { if (number.validity.valid) slider.value = number.value; });
  container.append(label, number, slider);
  document.getElementById(group).append(container);
  controls.set(key, { number, slider, container });
}
const antiWindup = document.querySelector("#anti_windup");
const pidForm = document.querySelector("#pid_form");
const beta = document.querySelector("#beta");
const gamma = document.querySelector("#gamma");
const pidForms = { pid: [1, 1], "pi-d": [1, 0], "i-pd": [0, 0], "id-p": [0, 1] };
function pidFormKey(b, g) {
  return Object.keys(pidForms).find(key => pidForms[key][0] === b && pidForms[key][1] === g) ?? "custom";
}
function pidFormLabel(b, g) {
  const key = pidFormKey(b, g);
  return key === "custom" ? "Custom 2-DOF" : key.toUpperCase();
}
pidForm.addEventListener("input", () => {
  if (pidForms[pidForm.value]) [beta.value, gamma.value] = pidForms[pidForm.value];
});
const feedforward = document.querySelector("#feedforward_enabled");
const outputSlew = document.querySelector("#output_slew_enabled");
const separateFf = document.querySelector("#separate_ff_model");

function updateSlewControls() {
  const enabled = outputSlew.checked;
  document.querySelector("#slew-settings").hidden = !enabled;
  document.querySelector("#slew-sample").hidden = !enabled;
  for (const key of ["rise_rate", "fall_rate"]) {
    const { number, slider } = controls.get(key);
    number.disabled = slider.disabled = !enabled;
  }
  if (!enabled) plots.delete(document.querySelector("#slew-plot"));
}

function updateFeedforwardControls() {
  const equation = document.querySelector("#ff-equation");
  const enabled = feedforward.checked;
  const separate = enabled && separateFf.checked;
  const profiled = referenceMode.value === "profile";
  const secondOrder = plantModel.value === "second-order";
  equation.hidden = !enabled;
  equation.textContent = (profiled
    ? secondOrder ? "uFF = (r + (2ζ̂/ω̂ₙ)ṙ + r̈/ω̂ₙ²) / Ĝ" : "uFF = (r + τ̂ṙ) / Ĝ"
    : "uFF = r / Ĝ (static term only)") + (separate ? " · separate model" : " · matched model");
  document.querySelector("#ff-model-toggle").hidden = !enabled;
  separateFf.disabled = !enabled;
  document.querySelector("#ff-model-settings").hidden = !separate;
  for (const [key, active] of [
    ["ff_gain", separate], ["ff_tau", separate && profiled && !secondOrder],
    ["ff_omega", separate && profiled && secondOrder], ["ff_damping", separate && profiled && secondOrder],
  ]) {
    const { number, slider, container } = controls.get(key);
    container.hidden = !active;
    number.disabled = slider.disabled = !active;
  }
  document.querySelector("#ff-legend").hidden = !feedforward.checked;
  document.querySelector("#ff-sample").hidden = !feedforward.checked;
}

function updatePlantControls() {
  const secondOrder = plantModel.value === "second-order";
  for (const [key, active] of [
    ["plant_tau", !secondOrder], ["plant_omega", secondOrder], ["plant_damping", secondOrder],
  ]) {
    const { number, slider, container } = controls.get(key);
    container.hidden = !active;
    number.disabled = slider.disabled = !active;
  }
  document.querySelector("#model-equation").textContent = secondOrder
    ? "ÿ + 2ζωₙẏ + ωₙ²y = ωₙ²G(u + d)"
    : "τẏ + y = G(u + d)";
}

function updateProfileControls() {
  const enabled = referenceMode.value === "profile";
  for (const key of ["max_velocity", "max_acceleration"]) {
    const { number, slider, container } = controls.get(key);
    container.hidden = !enabled;
    number.disabled = slider.disabled = !enabled;
  }
  document.querySelector("#goal-legend").hidden = !enabled;
  document.querySelector("#response-title").textContent = enabled ? "Profile tracking" : referenceMode.value === "return" ? "Step and return" : "Step response";
  for (const item of document.querySelectorAll(".profile-sample")) item.hidden = !enabled;
  if (!enabled) {
    plots.delete(document.querySelector("#velocity-plot"));
    plots.delete(document.querySelector("#acceleration-plot"));
  }
}

function defaults() {
  const settings = new Settings();
  try {
    for (const [key, { number, slider }] of controls) number.value = slider.value = settings[key];
    antiWindup.value = settings.anti_windup ? "partial" : "none";
    beta.value = settings.beta;
    gamma.value = settings.gamma;
    pidForm.value = pidFormKey(settings.beta, settings.gamma);
    feedforward.checked = settings.feedforward_enabled;
    separateFf.checked = settings.separate_ff_model;
    outputSlew.checked = settings.output_slew_enabled;
    plantModel.value = settings.plant_model === PlantModel.SecondOrder ? "second-order" : "first-order";
    referenceMode.value = settings.profile_enabled ? "profile" : settings.return_to_zero ? "return" : "step";
    updatePlantControls();
    updateProfileControls();
    updateFeedforwardControls();
    updateSlewControls();
  } finally { settings.free(); }
}

const NS = "http://www.w3.org/2000/svg";
function svgElement(tag, attrs, text) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function updatePresets() {
  const gains = ["kp", "ki", "kd"].map(key => controls.get(key).number.valueAsNumber);
  for (const button of presetButtons) {
    button.setAttribute("aria-pressed", String(presets[button.dataset.preset].every((value, i) => value === gains[i])));
  }
}

function tickSpacing(span, intervals = 4) {
  const raw = span / intervals;
  const base = 10 ** Math.floor(Math.log10(raw));
  const fraction = raw / base;
  return (fraction <= 1 ? 1 : fraction <= 2 ? 2 : fraction <= 5 ? 5 : 10) * base;
}

function commandRate(data, index) {
  // The final row repeats the last held command, not a new interval.
  const i = Math.min(index, data.length / ROW_SIZE - 2);
  const previous = i === 0 ? 0 : data[(i - 1) * ROW_SIZE + 3];
  const dt = data[ROW_SIZE] - data[0];
  return (data[i * ROW_SIZE + 3] - previous) / dt;
}

function seriesValue(data, index, series) {
  data = series.data ?? data;
  if (series.rate) return commandRate(data, index);
  return series.col === undefined ? series.value : data[index * ROW_SIZE + series.col];
}

function limitValues(bounds) {
  return bounds === null ? [] : Array.isArray(bounds) ? bounds : [-bounds, bounds];
}

function domain(data, series, bounds) {
  let lo = 0, hi = 0;
  for (const value of limitValues(bounds)) {
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  for (let i = 0; i < data.length / ROW_SIZE; i++) for (const s of series) {
    const value = seriesValue(data, i, s);
    lo = Math.min(lo, value);
    hi = Math.max(hi, value);
  }
  return [lo, hi];
}

function draw(svg, data, series, bounds, disturbance, height = 210, sharedDomain = null) {
  const width = Math.max(240, Math.round(svg.getBoundingClientRect().width));
  const narrow = width < 360;
  const left = narrow ? 43 : 50, right = 18;
  if (desktopLayout.matches && svg.getBoundingClientRect().height > 0) {
    height = Math.max(90, Math.round(svg.getBoundingClientRect().height));
  } else if (narrow && height > 190) height = 180;
  const compact = height < 150;
  const top = compact ? 16 : 19, bottom = compact ? 23 : 29;
  const count = data.length / ROW_SIZE;
  let [lo, hi] = sharedDomain ?? domain(data, series, bounds);
  if (hi === lo) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08;
  const tick = tickSpacing(hi - lo + 2 * pad, sharedDomain ? 3 : compact ? 2 : 4);
  lo = Math.floor((lo - pad) / tick) * tick;
  hi = Math.ceil((hi + pad) / tick) * tick;
  const maxT = data[data.length - ROW_SIZE];
  const px = t => left + t / maxT * (width - left - right);
  const py = v => top + (hi - v) / (hi - lo) * (height - top - bottom);
  const line = (x1, y1, x2, y2, cls) => svgElement("line", { x1, y1, x2, y2, class: cls });
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();
  const precision = Math.max(0, Math.ceil(-Math.log10(tick)));
  for (let j = 0; j <= Math.round((hi - lo) / tick); j++) {
    const v = hi - tick * j;
    const y = py(v);
    const zero = Math.abs(v) < tick * 1e-6;
    svg.append(line(left, y, width - right, y, zero ? "gridline zero-line" : "gridline"),
      svgElement("text", { x: left - 8, y: y + 4, class: "axis-label", "text-anchor": "end" }, (zero ? 0 : v).toFixed(precision)));
  }
  for (let t = 0; t <= maxT; t += narrow ? 5 : 2) {
    const x = px(t);
    svg.append(line(x, top, x, height - bottom, "gridline"),
      svgElement("text", { x, y: height - (compact ? 5 : 9), class: "axis-label", "text-anchor": "middle" }, `${t} s`));
  }
  if (disturbance !== 0) {
    svg.append(line(px(5), top, px(5), height - bottom, "disturbance"),
      svgElement("text", { x: px(5) + 4, y: top - 3, class: "axis-label" }, "Disturbance"));
  }
  for (const value of limitValues(bounds)) svg.append(line(left, py(value), width - right, py(value), "series-bound"));
  for (const s of series) {
    const coords = [];
    for (let i = 0; i < count; i++) {
      const x = px(data[i * ROW_SIZE]), y = py(seriesValue(data, i, s));
      if (i && s.step) {
        const previous = py(seriesValue(data, i - 1, s));
        coords.push(`L${x.toFixed(2)},${previous.toFixed(2)}`);
      }
      coords.push(`${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`);
    }
    svg.append(svgElement("path", { d: coords.join(" "), class: s.cls }));
  }
  const cursor = line(left, top, left, height - bottom, "cursor-line");
  svg.append(cursor);
  const points = series.map(s => svgElement("circle", { r: 3.5, class: "cursor-point " + s.cls.replace("series-", "point-") }));
  svg.append(...points);
  plots.set(svg, { data, width, left, right, px, py, cursor, points, series, maxT });
}

function updateRangeFill(slider) {
  const min = Number(slider.min), max = Number(slider.max);
  const progress = max > min ? (slider.valueAsNumber - min) / (max - min) * 100 : 0;
  slider.style.setProperty("--range-progress", Math.max(0, Math.min(100, progress)) + "%");
}

function inspectSample(index) {
  if (!currentData) return;
  const count = currentData.length / ROW_SIZE;
  index = Math.max(0, Math.min(count - 1, index));
  sampleTime.value = index;
  updateRangeFill(sampleTime);
  const [time, reference, output, command, velocity, acceleration, ff, p, iTerm, d, unclamped] =
    currentData.subarray(index * ROW_SIZE, (index + 1) * ROW_SIZE);
  document.querySelector("#sample-label").textContent = time.toFixed(2) + " s";
  document.querySelector("#sample-reference").textContent = reference.toFixed(3);
  document.querySelector("#sample-output").textContent = output.toFixed(3);
  document.querySelector("#sample-command").textContent = command.toFixed(3);
  document.querySelector("#sample-velocity").textContent = velocity.toFixed(3);
  document.querySelector("#sample-acceleration").textContent = acceleration.toFixed(3);
  document.querySelector("#sample-ff").textContent = ff.toFixed(3);
  for (const [name, value] of [["p", p], ["i", iTerm], ["d", d], ["unclamped", unclamped]]) {
    document.querySelector("#sample-" + name).textContent = value.toFixed(3);
  }
  document.querySelector("#sample-slew").textContent = commandRate(currentData, index).toFixed(3);
  if (pinnedRun) {
    document.querySelector("#sample-pinned-output").textContent = pinnedRun.data[index * ROW_SIZE + 2].toFixed(3);
    document.querySelector("#sample-pinned-command").textContent = pinnedRun.data[index * ROW_SIZE + 3].toFixed(3);
  }
  sampleTime.setAttribute("aria-valuetext", time.toFixed(2) + " seconds");
  for (const { data, px, py, cursor, points, series } of plots.values()) {
    const x = px(time);
    cursor.setAttribute("x1", x);
    cursor.setAttribute("x2", x);
    for (let i = 0; i < points.length; i++) {
      points[i].setAttribute("cx", x);
      points[i].setAttribute("cy", py(seriesValue(data, index, series[i])));
    }
  }
}

for (const svg of document.querySelectorAll(".plot svg")) {
  const move = event => {
    if (!currentData || !plots.has(svg)) return;
    const { width, left, right } = plots.get(svg);
    const box = svg.getBoundingClientRect();
    if (!box.width) return;
    const x = (event.clientX - box.left) * width / box.width;
    const fraction = (x - left) / (width - left - right);
    inspectSample(Math.round(fraction * (currentData.length / ROW_SIZE - 1)));
  };
  svg.addEventListener("pointermove", event => { if (event.pointerType === "mouse" || event.buttons) move(event); });
  svg.addEventListener("pointerdown", move);
}
sampleTime.addEventListener("input", () => inspectSample(sampleTime.valueAsNumber));

function snapshot(settings) {
  return {
    ...Object.fromEntries(fields.map(([key]) => [key, settings[key]])),
    beta: settings.beta, gamma: settings.gamma, anti_windup: settings.anti_windup,
    feedforward_enabled: settings.feedforward_enabled, separate_ff_model: settings.separate_ff_model,
    output_slew_enabled: settings.output_slew_enabled,
    plant: settings.plant_model === PlantModel.SecondOrder ? "second-order" : "first-order",
    reference: settings.profile_enabled ? "profile" : settings.return_to_zero ? "return" : "step",
  };
}

function simulateConfig(config) {
  const settings = new Settings();
  try {
    for (const [key] of fields) settings[key] = config[key];
    for (const key of ["beta", "gamma", "anti_windup", "feedforward_enabled", "separate_ff_model", "output_slew_enabled"]) {
      settings[key] = config[key];
    }
    settings.plant_model = config.plant === "second-order" ? PlantModel.SecondOrder : PlantModel.FirstOrder;
    settings.profile_enabled = config.reference === "profile";
    settings.return_to_zero = config.reference === "return";
    return runDetails(settings, simulate(settings));
  } finally { settings.free(); }
}

function applyConfig(config) {
  for (const [key, { number, slider }] of controls) number.value = slider.value = config[key];
  beta.value = config.beta;
  gamma.value = config.gamma;
  antiWindup.value = config.anti_windup ? "partial" : "none";
  feedforward.checked = config.feedforward_enabled;
  separateFf.checked = config.separate_ff_model;
  outputSlew.checked = config.output_slew_enabled;
  plantModel.value = config.plant;
  referenceMode.value = config.reference;
}

function restoreExperiment() {
  linkError.hidden = true;
  if (!location.hash.startsWith("#experiment=") && !location.hash.startsWith("#demo=")) return;
  try {
    const experiment = location.hash.startsWith("#demo=") ? lessonExperiment(location.hash) : decodeExperiment(location.hash);
    // Validate and simulate both configurations before changing any UI state.
    simulateConfig(experiment.current);
    const pinned = experiment.pinned ? simulateConfig(experiment.pinned) : null;
    applyConfig(experiment.current);
    pinnedRun = pinned;
    splitComparison = experiment.split;
    showTerms.checked = experiment.terms;
    sampleTime.value = experiment.sample;
    render();
  } catch {
    linkError.textContent = "Could not open this experiment link. Current settings are unchanged.";
    linkError.hidden = false;
  }
}

async function copyExperimentLink() {
  if (!currentRun || share.disabled) return;
  const experiment = {
    v: 1, current: currentRun.config, pinned: pinnedRun?.config ?? null,
    split: splitComparison, terms: showTerms.checked, sample: sampleTime.valueAsNumber,
  };
  const url = new URL(location.href);
  url.hash = encodeExperiment(experiment);
  try {
    await navigator.clipboard.writeText(url.href);
    share.textContent = "Copied!";
    setTimeout(() => { share.textContent = "Copy link"; }, 1500);
  } catch {
    // Clipboard access may be unavailable on an insecure or restricted origin.
    window.prompt("Copy experiment link:", url.href);
  }
}

function runDetails(settings, data) {
  const target = settings.target;
  const limit = settings.output_limit;
  const reference = settings.profile_enabled
    ? ["profile", target, settings.max_velocity, settings.max_acceleration]
    : [settings.return_to_zero ? "return" : "step", target];
  const plant = settings.plant_model === PlantModel.SecondOrder
    ? ["second order", settings.plant_gain, settings.plant_omega, settings.plant_damping]
    : ["first order", settings.plant_gain, settings.plant_tau];
  const nominal = !settings.feedforward_enabled ? "off" : !settings.separate_ff_model ? "matched"
    : !settings.profile_enabled ? `separate (G=${settings.ff_gain})`
    : settings.plant_model === PlantModel.SecondOrder
      ? `separate (G=${settings.ff_gain}, ω=${settings.ff_omega}, ζ=${settings.ff_damping})`
      : `separate (G=${settings.ff_gain}, τ=${settings.ff_tau})`;
  const plantText = plant[0] === "second order"
    ? `${plant[0]}, G=${plant[1]}, ω=${plant[2]}, ζ=${plant[3]}`
    : `${plant[0]}, G=${plant[1]}, τ=${plant[2]}`;
  const referenceText = settings.profile_enabled
    ? `profile, goal=${target}, vmax=${settings.max_velocity}, amax=${settings.max_acceleration}`
    : settings.return_to_zero ? `step and return, goal=${target} → 0 at 5 s` : `step, goal=${target}`;
  const summary = [
    `Kp=${settings.kp}, Ki=${settings.ki}, Kd=${settings.kd}, τd=${settings.tau_d}`,
    `${pidFormLabel(settings.beta, settings.gamma)} (β=${settings.beta}, γ=${settings.gamma}), anti-windup ${settings.anti_windup ? "partial integration" : "off"}`,
    `FF ${nominal}`,
    `Output ±${limit}, slew ${settings.output_slew_enabled ? `+${settings.rise_rate} / −${settings.fall_rate}` : "off"}`,
    plantText, referenceText, `Disturbance=${settings.disturbance}`,
  ].join(" · ");
  const final = data[data.length - ROW_SIZE + 2];
  let peak = 0, saturated = 0, squaredError = 0;
  for (let i = 0; i < data.length; i += ROW_SIZE) {
    peak = Math.max(peak, Math.sign(target) * data[i + 2]);
    if (i < data.length - ROW_SIZE) {
      if (Math.abs(data[i + 3]) >= limit - 1e-9) saturated++;
      squaredError += (data[i + 1] - data[i + 2]) ** 2;
    }
  }
  const steps = data.length / ROW_SIZE - 1;
  return {
    data, config: snapshot(settings), summary, target, limit, disturbance: settings.disturbance,
    profile: settings.profile_enabled, feedforward: settings.feedforward_enabled,
    stepReturn: settings.return_to_zero, referenceKey: JSON.stringify(reference),
    scenarioKey: JSON.stringify([reference, plant, settings.disturbance]),
    antiWindup: settings.anti_windup,
    pidForm: pidFormLabel(settings.beta, settings.gamma),
    beta: settings.beta, gamma: settings.gamma,
    finalError: (settings.return_to_zero ? 0 : target) - final, rmse: Math.sqrt(squaredError / steps),
    overshoot: settings.return_to_zero || target === 0 ? null : Math.max(0, (peak / Math.abs(target) - 1) * 100),
    saturation: 100 * saturated / steps,
  };
}

function updateComparison() {
  const active = pinnedRun !== null;
  const differentReference = active && pinnedRun.referenceKey !== currentRun.referenceKey;
  const split = active && splitComparison;
  document.querySelector(".results").classList.toggle("split-comparison", split);
  splitRun.hidden = !active;
  splitRun.disabled = !active;
  splitRun.setAttribute("aria-pressed", String(split));
  for (const item of document.querySelectorAll(".pinned-run, .current-run .run-label, .current-only")) item.hidden = !split;
  if (split) {
    for (const label of document.querySelectorAll(".pinned-run .run-label")) label.textContent = `Pinned · ${pinnedRun.pidForm}`;
    for (const label of document.querySelectorAll(".current-run .run-label")) label.textContent = `Current · ${currentRun.pidForm}`;
  }
  if (!split) {
    plots.delete(document.querySelector("#pinned-response-plot"));
    plots.delete(document.querySelector("#pinned-command-plot"));
  }
  document.querySelector("#pinned-details").hidden = !active;
  document.querySelector("#comparison-help").hidden = active;
  document.querySelector("#pinned-output-legend").hidden = !active || split;
  document.querySelector("#pinned-reference-legend").hidden = !differentReference || split;
  document.querySelector("#pinned-command-legend").hidden = !active || split;
  if (split) {
    document.querySelector("#response-title").textContent = "Response";
    document.querySelector("#goal-legend").hidden = !currentRun.profile && !pinnedRun.profile;
    document.querySelector("#ff-legend").hidden = !currentRun.feedforward && !pinnedRun.feedforward;
  }
  for (const item of document.querySelectorAll(".pinned-sample")) item.hidden = !active;
  pinRun.disabled = share.disabled = false;
  pinRun.textContent = active ? "Re-pin" : "Pin current run";
  pinRun.title = active ? "Replace the pinned run with the current run" : "Pin the current valid run";
  clearRun.disabled = !active;
  if (active) {
    document.querySelector("#pinned-settings").textContent = pinnedRun.summary;
    const delta = currentRun.rmse - pinnedRun.rmse;
    const differentScenario = pinnedRun.scenarioKey !== currentRun.scenarioKey;
    document.querySelector("#comparison-warning").hidden = !differentScenario;
    document.querySelector("#pinned-metrics").textContent =
      `Pinned RMSE ${pinnedRun.rmse.toFixed(3)} · Final error ${pinnedRun.finalError.toFixed(3)}` +
      (differentScenario ? "" : ` · RMSE Δ (current − pinned) ${delta >= 0 ? "+" : ""}${delta.toFixed(3)}`) +
      (pinnedRun.beta === currentRun.beta && pinnedRun.gamma === currentRun.gamma ? ""
        : ` · Form: ${pinnedRun.pidForm} → ${currentRun.pidForm}`) +
      (pinnedRun.antiWindup === currentRun.antiWindup ? ""
        : ` · AW: ${pinnedRun.antiWindup ? "partial integration" : "off"} → ${currentRun.antiWindup ? "partial integration" : "off"}`);
  }
  return differentReference;
}

function responseSeries(run) {
  const series = [{ col: 1, cls: "series-reference", step: run.stepReturn }, { col: 2, cls: "series-response" }];
  if (run.profile) series.unshift({ value: run.target, cls: "series-goal" });
  return series;
}

function commandSeries(run) {
  const series = [{ col: 3, cls: "series-command", step: true }];
  if (showTerms.checked) {
    series.unshift(...[[7, "proportional"], [8, "integral"], [9, "derivative"], [10, "unclamped"]].map(([col, name]) => ({ col, cls: "series-" + name, step: true })));
  }
  if (run.feedforward) series.unshift({ col: 6, cls: "series-feedforward", step: true });
  return series;
}

function drawPair(name, makeSeries, getBounds) {
  const current = makeSeries(currentRun), pinned = makeSeries(pinnedRun);
  const currentBounds = getBounds(currentRun), pinnedBounds = getBounds(pinnedRun);
  const a = domain(currentRun.data, current, currentBounds);
  const b = domain(pinnedRun.data, pinned, pinnedBounds);
  const shared = [Math.min(a[0], b[0]), Math.max(a[1], b[1])];
  draw(document.querySelector("#pinned-" + name + "-plot"), pinnedRun.data, pinned,
    pinnedBounds, pinnedRun.disturbance, 210, shared);
  draw(document.querySelector("#" + name + "-plot"), currentRun.data, current,
    currentBounds, currentRun.disturbance, 210, shared);
}

function render() {
  for (const { slider } of controls.values()) updateRangeFill(slider);
  updatePresets();
  updatePlantControls();
  updateProfileControls();
  updateFeedforwardControls();
  updateSlewControls();
  syncChartViews();
  for (const element of document.querySelectorAll(".terms-legend, .term-sample")) element.hidden = !showTerms.checked;
  pidForm.value = pidFormKey(beta.valueAsNumber, gamma.valueAsNumber);
  if (!form.checkValidity()) {
    pinRun.disabled = clearRun.disabled = splitRun.disabled = share.disabled = true;
    error.textContent = "Enter values within the displayed ranges.";
    error.hidden = false;
    return;
  }
  const settings = new Settings();
  try {
    for (const [key, { number }] of controls) {
      if (!number.disabled) settings[key] = number.valueAsNumber;
    }
    settings.profile_enabled = referenceMode.value === "profile";
    settings.return_to_zero = referenceMode.value === "return";
    settings.feedforward_enabled = feedforward.checked;
    settings.separate_ff_model = feedforward.checked && separateFf.checked;
    settings.output_slew_enabled = outputSlew.checked;
    settings.plant_model = plantModel.value === "second-order" ? PlantModel.SecondOrder : PlantModel.FirstOrder;
    settings.anti_windup = antiWindup.value === "partial";
    settings.beta = beta.valueAsNumber;
    settings.gamma = gamma.valueAsNumber;
    const data = simulate(settings);
    currentData = data;
    currentRun = runDetails(settings, data);
    const differentReference = updateComparison();
    sampleTime.max = data.length / ROW_SIZE - 1;
    const disturbance = settings.disturbance;
    if (pinnedRun && splitComparison) {
      drawPair("response", responseSeries, () => null);
      drawPair("command", commandSeries, run => run.limit);
    } else {
      const response = responseSeries(currentRun);
      if (pinnedRun) response.push({ col: 2, cls: "series-pinned", data: pinnedRun.data });
      if (differentReference) response.push({ col: 1, cls: "series-pinned-reference", step: pinnedRun.stepReturn, data: pinnedRun.data });
      draw(document.querySelector("#response-plot"), data, response, null, disturbance);
      const command = commandSeries(currentRun);
      if (pinnedRun) command.push({ col: 3, cls: "series-pinned", step: true, data: pinnedRun.data });
      draw(document.querySelector("#command-plot"), data, command, currentRun.limit, disturbance);
    }
    if (settings.output_slew_enabled) {
      draw(document.querySelector("#slew-plot"), data, [
        { rate: true, cls: "series-command", step: true }
      ], [-settings.fall_rate, settings.rise_rate], disturbance, 174);
    }
    if (settings.profile_enabled) {
      draw(document.querySelector("#velocity-plot"), data, [
        { col: 4, cls: "series-velocity" }
      ], settings.max_velocity, 0, 174);
      draw(document.querySelector("#acceleration-plot"), data, [
        { col: 5, cls: "series-acceleration", step: true }
      ], settings.max_acceleration, 0, 174);
    }
    inspectSample(sampleTime.valueAsNumber);
    document.querySelector("#final-error").textContent = currentRun.finalError.toFixed(3);
    document.querySelector("#tracking-rmse").textContent = currentRun.rmse.toFixed(3);
    document.querySelector("#overshoot").textContent = currentRun.overshoot === null ? "—" : `${currentRun.overshoot.toFixed(1)}%`;
    document.querySelector("#overshoot").nextElementSibling.textContent = settings.return_to_zero
      ? "Single target only" : "Peak beyond target";
    document.querySelector("#saturation").textContent = `${currentRun.saturation.toFixed(1)}%`;
    error.hidden = true;
  } catch (exception) {
    pinRun.disabled = clearRun.disabled = splitRun.disabled = share.disabled = true;
    error.textContent = String(exception);
    error.hidden = false;
  } finally { settings.free(); }
}

form.addEventListener("submit", event => event.preventDefault());
try {
  await init();
  defaults();
  render();
  restoreExperiment();
  share.addEventListener("click", copyExperimentLink);
  window.addEventListener("hashchange", restoreExperiment);
  form.addEventListener("input", render);
  showTerms.addEventListener("change", render);
  window.addEventListener("resize", render);
  pinRun.addEventListener("click", () => {
    if (currentRun && !pinRun.disabled) {
      pinnedRun = { ...currentRun, data: currentRun.data.slice() };
      render();
    }
  });
  splitRun.addEventListener("click", () => { splitComparison = !splitComparison; render(); });
  clearRun.addEventListener("click", () => { pinnedRun = null; splitComparison = false; render(); });
  windupDemo.addEventListener("click", () => {
    // Replace the experiment with identical PI tunings and reference/plant
    // settings; only anti-windup differs between the two runs.
    pinnedRun = null;
    splitComparison = false;
    defaults();
    for (const [key, value] of Object.entries({ kp: 1, ki: 1, kd: 0, target: 2, output_limit: 1 })) {
      const { number, slider } = controls.get(key);
      number.value = slider.value = value;
    }
    referenceMode.value = "return";
    antiWindup.value = "none";
    sampleTime.value = 250;
    render();
    if (!pinRun.disabled && currentRun) {
      pinnedRun = { ...currentRun, data: currentRun.data.slice() };
      antiWindup.value = "partial";
      render();
    }
  });
  windupDemo.disabled = false;
  reset.addEventListener("click", () => { pinnedRun = null; splitComparison = false; defaults(); sampleTime.value = 0; render(); });
  for (const button of presetButtons) {
    button.addEventListener("click", () => {
      for (const [i, key] of ["kp", "ki", "kd"].entries()) {
        const { number, slider } = controls.get(key);
        number.value = slider.value = presets[button.dataset.preset][i];
      }
      render();
    });
    button.disabled = false;
  }
  sampleTime.disabled = reset.disabled = false;
  status.dataset.ready = "true";
  status.closest(".runtime").hidden = true;
} catch (exception) {
  status.textContent = "WebAssembly could not load";
  error.textContent = String(exception);
  error.hidden = false;
}
