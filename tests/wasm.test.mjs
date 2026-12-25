import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import init, { Settings, simulate } from "../dist/pkg/pidstack_playground.js";

await init({ module_or_path: await readFile(new URL("../dist/pkg/pidstack_playground_bg.wasm", import.meta.url)) });

test("published pidstack controller executes through the actual Wasm bridge", () => {
  const settings = new Settings();
  try {
    const defaults = simulate(settings);
    assert.ok(defaults instanceof Float64Array);
    assert.equal(defaults.length, 501 * 4);
    assert.equal(defaults[0], 0);
    assert.equal(defaults[defaults.length - 4], 10);
    assert.ok(defaults.every(Number.isFinite));
    assert.ok(defaults[defaults.length - 2] > 0.9);
    settings.kp = settings.ki = settings.kd = 0;
    const zero = simulate(settings);
    assert.equal(zero[zero.length - 2], 0);
    settings.kp = 20;
    settings.output_limit = 0.1;
    const saturated = simulate(settings);
    for (let i = 3; i < saturated.length; i += 4) assert.ok(Math.abs(saturated[i]) <= 0.1);
    settings.plant_tau = 0;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});
