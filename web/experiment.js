export const fields = [
  ["kp", "Proportional gain (Kp)", 0, 20, 0.1, "gains"],
  ["ki", "Integral gain (Ki)", 0, 20, 0.1, "gains"],
  ["kd", "Derivative gain (Kd)", 0, 5, 0.05, "gains"],
  ["tau_d", "Derivative filter τd (s)", 0, 1, 0.01, "gains"],
  ["target", "Goal position", -5, 5, 0.1, "reference-settings"],
  ["max_velocity", "Max velocity (units/s)", 0.1, 5, 0.1, "reference-settings"],
  ["max_acceleration", "Max acceleration (units/s²)", 0.1, 10, 0.1, "reference-settings"],
  ["output_limit", "Output limit ±", 0.05, 20, 0.05, "limits"],
  ["plant_gain", "Plant static gain G", 0.25, 4, 0.05, "plant"],
  ["plant_tau", "Plant time constant τ (s)", 0.05, 5, 0.05, "plant"],
  ["plant_omega", "Natural frequency ωₙ (rad/s)", 0.25, 12, 0.25, "plant"],
  ["plant_damping", "Damping ratio ζ", 0, 2, 0.05, "plant"],
  ["disturbance", "Plant input disturbance", -5, 5, 0.1, "plant"],
  ["ff_gain", "Nominal gain Ĝ", 0.25, 4, 0.05, "ff-model-settings"],
  ["ff_tau", "Nominal time constant τ̂ (s)", 0.05, 5, 0.05, "ff-model-settings"],
  ["ff_omega", "Nominal frequency ω̂ₙ (rad/s)", 0.25, 12, 0.25, "ff-model-settings"],
  ["ff_damping", "Nominal damping ζ̂", 0, 2, 0.05, "ff-model-settings"],
  ["rise_rate", "Max rise rate (units/s)", 0, 20, 0.1, "slew-settings"],
  ["fall_rate", "Max fall rate (units/s)", 0, 20, 0.1, "slew-settings"],
];

// Version 1 stores the complete effective simulation inputs, including both runs.
// Keep the v1 field names and ranges stable when adding future schema versions.
const numberRanges = new Map(fields.map(([key, , min, max, step]) => [key, [min, max, step]]));
numberRanges.set("beta", [0, 1, null]);
numberRanges.set("gamma", [0, 1, null]);
const flags = ["anti_windup", "feedforward_enabled", "separate_ff_model", "output_slew_enabled"];
const keys = [...numberRanges.keys(), ...flags, "plant", "reference"];
const exactKeys = (value, expected) => value !== null && typeof value === "object" &&
  !Array.isArray(value) && Object.keys(value).length === expected.length &&
  expected.every(key => Object.hasOwn(value, key));

function validConfig(config) {
  return exactKeys(config, keys) &&
    [...numberRanges].every(([key, [min, max, step]]) => {
      const value = config[key];
      if (!Number.isFinite(value) || value < min || value > max) return false;
      const ticks = (value - min) / step;
      return step === null || Math.abs(ticks - Math.round(ticks)) < 1e-8;
    }) &&
    flags.every(key => typeof config[key] === "boolean") &&
    ["first-order", "second-order"].includes(config.plant) &&
    ["step", "return", "profile"].includes(config.reference) &&
    (!config.separate_ff_model || config.feedforward_enabled);
}

export function encodeExperiment(experiment) {
  if (!validExperiment(experiment)) throw new Error("Invalid experiment settings.");
  return "#experiment=" + encodeURIComponent(JSON.stringify(experiment));
}

function validExperiment(value) {
  return exactKeys(value, ["v", "current", "pinned", "split", "terms", "sample"]) &&
    value.v === 1 && validConfig(value.current) &&
    (value.pinned === null || validConfig(value.pinned)) &&
    typeof value.split === "boolean" && (!value.split || value.pinned !== null) &&
    typeof value.terms === "boolean" &&
    Number.isInteger(value.sample) && value.sample >= 0 && value.sample <= 500;
}

export function decodeExperiment(hash) {
  if (!hash.startsWith("#experiment=") || hash.length > 8192) throw new Error("Invalid experiment link.");
  try {
    const experiment = JSON.parse(decodeURIComponent(hash.slice("#experiment=".length)));
    if (validExperiment(experiment)) return experiment;
  } catch { /* Invalid URL encoding or JSON. */ }
  throw new Error("Invalid or unsupported experiment link.");
}

// Named lessons deliberately specify all v1 inputs instead of relying on
// whatever defaults a future Playground version may choose.
const lessonBase = {
  kp: 2, ki: 1, kd: 0.1, tau_d: 0.05, target: 1,
  max_velocity: 1, max_acceleration: 2, output_limit: 2,
  plant_gain: 1, plant_tau: 1, plant_omega: 2, plant_damping: 0.3,
  disturbance: 0, ff_gain: 1, ff_tau: 1, ff_omega: 2, ff_damping: 0.3,
  rise_rate: 1, fall_rate: 2, beta: 1, gamma: 0,
  anti_windup: true, feedforward_enabled: false, separate_ff_model: false,
  output_slew_enabled: false, plant: "first-order", reference: "step",
};

export function lessonExperiment(hash) {
  let current, pinned, sample;
  switch (hash) {
    case "#demo=windup":
      current = { ...lessonBase, kp: 1, ki: 1, kd: 0, target: 2, output_limit: 1, reference: "return" };
      pinned = { ...current, anti_windup: false };
      sample = 250;
      break;
    case "#demo=setpoint-weights":
      current = { ...lessonBase, output_limit: 4 };
      pinned = { ...current, gamma: 1 };
      sample = 0;
      break;
    default: throw new Error("Unknown experiment demo.");
  }
  return { v: 1, current, pinned, split: true, terms: true, sample };
}
