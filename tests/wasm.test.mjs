import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import init, { PlantModel, Settings, simulate } from "../dist/pkg/pidstack_playground.js";

const ROW_SIZE = 13;

await init({ module_or_path: await readFile(new URL("../dist/pkg/pidstack_playground_bg.wasm", import.meta.url)) });

test("published pidstack controller executes through the actual Wasm bridge", () => {
  const settings = new Settings();
  try {
    const defaults = simulate(settings);
    assert.ok(defaults instanceof Float64Array);
    assert.equal(defaults.length, 501 * ROW_SIZE);
    assert.equal(defaults[0], 0);
    assert.equal(defaults[defaults.length - ROW_SIZE], 10);
    assert.ok(defaults.every(Number.isFinite));
    assert.ok(defaults[defaults.length - ROW_SIZE + 2] > 0.9);
    settings.kp = settings.ki = settings.kd = 0;
    const zero = simulate(settings);
    assert.equal(zero[zero.length - ROW_SIZE + 2], 0);
    settings.kp = 20;
    settings.output_limit = 0.1;
    const saturated = simulate(settings);
    for (let i = 3; i < saturated.length; i += ROW_SIZE) assert.ok(Math.abs(saturated[i]) <= 0.1);
    settings.plant_tau = 0;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});

test("the second-order plant is selectable through the Wasm bridge", () => {
  const settings = new Settings();
  try {
    const first = simulate(settings);
    settings.plant_model = PlantModel.SecondOrder;
    const second = simulate(settings);
    assert.equal(second.length, first.length);
    assert.ok(second.every(Number.isFinite));
    assert.notDeepEqual(second, first);
    for (let i = 3; i < second.length; i += ROW_SIZE) assert.ok(Math.abs(second[i]) <= settings.output_limit);
    settings.plant_damping = 1;
    assert.notDeepEqual(simulate(settings), second);
    settings.plant_damping = -0.1;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});

test("the actual Wasm controller wraps the profiled reference and limits", () => {
  const settings = new Settings();
  try {
    settings.profile_enabled = true;
    settings.target = -3;
    settings.max_velocity = 0.8;
    settings.max_acceleration = 1.5;
    const data = simulate(settings);
    assert.equal(data.length, 501 * ROW_SIZE);
    assert.ok(data.every(Number.isFinite));
    assert.ok(data[1] < 0 && data[1] > settings.target);
    for (let i = 0; i < data.length; i += ROW_SIZE) {
      assert.ok(Math.abs(data[i + 4]) <= settings.max_velocity + 1e-12);
      assert.ok(Math.abs(data[i + 5]) <= settings.max_acceleration + 1e-12);
      assert.ok(Math.abs(data[i + 3]) <= settings.output_limit);
    }
    assert.equal(data[data.length - ROW_SIZE + 1], settings.target);
    settings.max_velocity = 0;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});

test("model feedforward is exposed through Wasm and clipped with total feedback", () => {
  const settings = new Settings();
  try {
    settings.profile_enabled = true;
    settings.feedforward_enabled = true;
    settings.kp = settings.ki = settings.kd = 0;
    settings.output_limit = 0.4;
    for (const plant of [PlantModel.FirstOrder, PlantModel.SecondOrder]) {
      settings.plant_model = plant;
      const data = simulate(settings);
      let clipped = false;
      for (let i = 0; i < data.length; i += ROW_SIZE) {
        const r = data[i + 1], v = data[i + 4], a = data[i + 5];
        const expected = plant === PlantModel.FirstOrder
          ? r + settings.plant_tau * v
          : r + 2 * settings.plant_damping / settings.plant_omega * v + a / settings.plant_omega ** 2;
        assert.ok(Math.abs(data[i + 6] - expected) < 1e-12);
        assert.ok(Math.abs(data[i + 3] - Math.max(-0.4, Math.min(0.4, expected))) < 1e-12);
        clipped ||= Math.abs(expected) > 0.4;
      }
      assert.ok(clipped);
    }
    settings.feedforward_enabled = false;
    const disabled = simulate(settings);
    for (let i = 6; i < disabled.length; i += ROW_SIZE) assert.equal(disabled[i], 0);
  } finally {
    settings.free();
  }
});

test("the actual Wasm controller applies asymmetric output slew with and without profiling", () => {
  const settings = new Settings();
  try {
    settings.feedforward_enabled = true;
    settings.kp = settings.ki = settings.kd = 0;
    settings.rise_rate = 0.5;
    settings.fall_rate = 1.5;
    settings.output_limit = 1.2;
    settings.output_slew_enabled = true;
    for (const target of [-2, 2]) {
      settings.target = target;
      const data = simulate(settings);
      const rate = target > 0 ? settings.rise_rate : settings.fall_rate;
      for (let i = 0; i < 500; i++) {
        const expected = Math.sign(target) * Math.min(settings.output_limit, rate * (i + 1) * 0.02);
        assert.ok(Math.abs(data[i * ROW_SIZE + 3] - expected) < 1e-12);
        assert.equal(data[i * ROW_SIZE + 6], target);
      }
    }
    settings.profile_enabled = true;
    settings.plant_model = PlantModel.SecondOrder;
    const data = simulate(settings);
    let previous = 0;
    for (let i = 0; i < 500; i++) {
      const command = data[i * ROW_SIZE + 3];
      const rate = (command - previous) / 0.02;
      assert.ok(rate <= settings.rise_rate + 1e-10 && rate >= -settings.fall_rate - 1e-10);
      previous = command;
    }
    settings.fall_rate = -1;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});

test("separate nominal gain gives a tracking offset through the actual Wasm", () => {
  const settings = new Settings();
  try {
    settings.kp = settings.ki = settings.kd = 0;
    settings.feedforward_enabled = true;
    settings.plant_gain = 0.5;
    const matched = simulate(settings);
    assert.equal(matched[6], 2);
    assert.ok(Math.abs(1 - matched[matched.length - ROW_SIZE + 2]) < 0.001);
    settings.separate_ff_model = true;
    const mismatched = simulate(settings);
    assert.equal(mismatched[6], 1);
    assert.ok(Math.abs(0.5 - mismatched[mismatched.length - ROW_SIZE + 2]) < 0.001);
    settings.kp = 2;
    settings.ki = 1;
    const compensated = simulate(settings);
    assert.ok(Math.abs(1 - compensated[compensated.length - ROW_SIZE + 2]) < 0.1);
    settings.profile_enabled = true;
    settings.plant_model = PlantModel.SecondOrder;
    settings.ff_gain = 2;
    settings.ff_omega = 1.5;
    settings.ff_damping = 0.2;
    const profiled = simulate(settings);
    for (let i = 0; i < profiled.length; i += ROW_SIZE) {
      const expected = (profiled[i + 1] + 0.4 / 1.5 * profiled[i + 4] + profiled[i + 5] / 2.25) / 2;
      assert.ok(Math.abs(profiled[i + 6] - expected) < 1e-12);
    }
    settings.ff_gain = 0;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});


test("step and return illustrates integral windup through the actual Wasm bridge", () => {
  const settings = new Settings();
  try {
    settings.kp = settings.ki = 1;
    settings.kd = 0;
    settings.target = 2;
    settings.output_limit = 1;
    settings.return_to_zero = true;
    settings.anti_windup = false;
    const without = simulate(settings);
    settings.anti_windup = true;
    const withAw = simulate(settings);
    for (const data of [without, withAw]) {
      assert.equal(data[249 * ROW_SIZE + 1], 2);
      assert.equal(data[250 * ROW_SIZE + 1], 0);
      assert.equal(data[500 * ROW_SIZE + 1], 0);
      assert.equal(data[249 * ROW_SIZE + 3], 1);
    }
    assert.equal(without[250 * ROW_SIZE + 3], 1);
    assert.ok(without[250 * ROW_SIZE + 8] > withAw[250 * ROW_SIZE + 8] + 1);
    for (const data of [without, withAw]) {
      for (let offset = 0; offset < data.length; offset += ROW_SIZE) {
        const row = data.subarray(offset, offset + ROW_SIZE);
        assert.ok(Math.abs(row[6] + row[7] + row[8] + row[9] - row[10]) < 1e-12);
        assert.equal(row[3], Math.max(row[11], Math.min(row[12], row[10])));
      }
    }
    assert.ok(withAw[250 * ROW_SIZE + 3] < 0);
    assert.ok(Math.abs(without[500 * ROW_SIZE + 2]) > 0.2);
    assert.ok(Math.abs(withAw[500 * ROW_SIZE + 2]) < 0.05);
  } finally {
    settings.free();
  }
});


test("two-degree-of-freedom forms expose actual weighted P, I and D through Wasm", () => {
  const settings = new Settings();
  try {
    assert.equal(settings.beta, 1);
    assert.equal(settings.gamma, 0);
    settings.output_limit = 20;
    settings.anti_windup = false;
    for (const [beta, gamma] of [[1, 1], [1, 0], [0, 0], [0, 1], [0.4, 0.6]]) {
      settings.beta = beta;
      settings.gamma = gamma;
      const data = simulate(settings);
      assert.ok(data.every(Number.isFinite));
      assert.ok(Math.abs(data[7] - settings.kp * beta * settings.target) < 1e-12);
      assert.ok(Math.abs(data[8] - settings.ki * settings.target * 0.02) < 1e-12);
      assert.ok(Math.abs(data[9] - settings.kd * gamma * settings.target / (settings.tau_d + 0.02)) < 1e-12);
    }
    settings.beta = -0.1;
    assert.throws(() => simulate(settings));
    settings.beta = 1;
    settings.gamma = NaN;
    assert.throws(() => simulate(settings));
  } finally {
    settings.free();
  }
});
