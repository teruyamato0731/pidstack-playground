import init, { Settings, simulate } from "./pkg/pidstack_playground.js";

const fields = [
  ["kp", "Proportional gain (Kp)", 0, 20, 0.1, "gains"],
  ["ki", "Integral gain (Ki)", 0, 20, 0.1, "gains"],
  ["kd", "Derivative gain (Kd)", 0, 5, 0.05, "gains"],
  ["tau_d", "Derivative filter τd (s)", 0, 1, 0.01, "gains"],
  ["target", "Reference step", -5, 5, 0.1, "plant"],
  ["output_limit", "Output limit ±", 0.05, 20, 0.05, "plant"],
  ["plant_tau", "Plant time constant τ (s)", 0.05, 5, 0.05, "plant"],
  ["disturbance", "Plant input disturbance", -5, 5, 0.1, "plant"],
];
const form = document.querySelector("#settings");
const error = document.querySelector("#error");
const status = document.querySelector("#status");
const reset = document.querySelector("#reset");
const controls = new Map();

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
  controls.set(key, { number, slider });
}
const antiWindup = document.querySelector("#anti_windup");
const derivative = document.querySelector("#derivative_on_measurement");

function defaults() {
  const settings = new Settings();
  try {
    for (const [key, { number, slider }] of controls) number.value = slider.value = settings[key];
    antiWindup.value = settings.anti_windup ? "partial" : "none";
    derivative.checked = settings.derivative_on_measurement;
  } finally { settings.free(); }
}

const NS = "http://www.w3.org/2000/svg";
function svgElement(tag, attrs, text) {
  const element = document.createElementNS(NS, tag);
  for (const [key, value] of Object.entries(attrs)) element.setAttribute(key, value);
  if (text !== undefined) element.textContent = text;
  return element;
}

function draw(svg, data, series, bounds, disturbance) {
  const width = Math.max(300, Math.min(840, Math.round(svg.getBoundingClientRect().width)));
  const height = 265;
  const left = 54, right = 20, top = 15, bottom = 30;
  const count = data.length / 4;
  const values = [0];
  for (let i = 0; i < count; i++) for (const s of series) values.push(data[i * 4 + s.col]);
  if (bounds !== null) values.push(-bounds, bounds);
  let lo = Math.min(...values), hi = Math.max(...values);
  if (hi === lo) { lo -= 1; hi += 1; }
  const pad = (hi - lo) * 0.08;
  lo -= pad; hi += pad;
  const maxT = data[data.length - 4];
  const px = t => left + t / maxT * (width - left - right);
  const py = v => top + (hi - v) / (hi - lo) * (height - top - bottom);
  const line = (x1, y1, x2, y2, cls) => svgElement("line", { x1, y1, x2, y2, class: cls });
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.replaceChildren();
  for (let j = 0; j <= 4; j++) {
    const v = hi - (hi - lo) * j / 4;
    const y = py(v);
    svg.append(line(left, y, width - right, y, "gridline"),
      svgElement("text", { x: left - 9, y: y + 4, class: "axis-label", "text-anchor": "end" }, v.toFixed(2)));
  }
  for (let t = 0; t <= maxT; t += 2) {
    const x = px(t);
    svg.append(line(x, top, x, height - bottom, "gridline"),
      svgElement("text", { x, y: height - 9, class: "axis-label", "text-anchor": "middle" }, `${t} s`));
  }
  if (disturbance !== 0) svg.append(line(px(5), top, px(5), height - bottom, "disturbance"));
  if (bounds !== null) {
    for (const value of [-bounds, bounds]) svg.append(line(left, py(value), width - right, py(value), "series-bound"));
  }
  for (const s of series) {
    const coords = [];
    for (let i = 0; i < count; i++) {
      const x = px(data[i * 4]), y = py(data[i * 4 + s.col]);
      if (i && s.step) {
        const previous = py(data[(i - 1) * 4 + s.col]);
        coords.push(`L${x.toFixed(2)},${previous.toFixed(2)}`);
      }
      coords.push(`${i ? "L" : "M"}${x.toFixed(2)},${y.toFixed(2)}`);
    }
    svg.append(svgElement("path", { d: coords.join(" "), class: s.cls }));
  }
}

function render() {
  if (!form.checkValidity()) {
    error.textContent = "Enter values within the displayed ranges.";
    error.hidden = false;
    return;
  }
  const settings = new Settings();
  try {
    for (const [key, { number }] of controls) settings[key] = number.valueAsNumber;
    settings.anti_windup = antiWindup.value === "partial";
    settings.derivative_on_measurement = derivative.checked;
    const data = simulate(settings);
    const target = settings.target;
    const limit = settings.output_limit;
    const disturbance = settings.disturbance;
    draw(document.querySelector("#response-plot"), data, [
      { col: 1, cls: "series-reference" }, { col: 2, cls: "series-response" }
    ], null, disturbance);
    draw(document.querySelector("#command-plot"), data, [
      { col: 3, cls: "series-command", step: true }
    ], limit, disturbance);
    const final = data[data.length - 2];
    let peak = 0, saturated = 0;
    for (let i = 0; i < data.length; i += 4) {
      peak = Math.max(peak, Math.sign(target) * data[i + 2]);
      if (i < data.length - 4 && Math.abs(data[i + 3]) >= limit - 1e-9) saturated++;
    }
    document.querySelector("#final-error").textContent = (target - final).toFixed(3);
    document.querySelector("#overshoot").textContent = target === 0 ? "—" : `${Math.max(0, (peak / Math.abs(target) - 1) * 100).toFixed(1)}%`;
    document.querySelector("#saturation").textContent = `${(100 * saturated / (data.length / 4 - 1)).toFixed(1)}%`;
    error.hidden = true;
  } catch (exception) {
    error.textContent = String(exception);
    error.hidden = false;
  } finally { settings.free(); }
}

form.addEventListener("submit", event => event.preventDefault());
try {
  await init();
  defaults();
  render();
  form.addEventListener("input", render);
  window.addEventListener("resize", render);
  reset.addEventListener("click", () => { defaults(); render(); });
  reset.disabled = false;
  status.textContent = "Rust / WebAssembly ready";
  status.dataset.ready = "true";
} catch (exception) {
  status.textContent = "WebAssembly could not load";
  error.textContent = String(exception);
  error.hidden = false;
}
