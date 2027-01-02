import assert from "node:assert/strict";
import test from "node:test";
import { decodeExperiment, encodeExperiment, lessonExperiment } from "../web/experiment.js";

test("named lessons freeze inputs and comparison view", () => {
  const windup = lessonExperiment("#demo=windup");
  assert.equal(windup.sample, 250);
  assert.equal(windup.current.reference, "return");
  assert.equal(windup.current.target, 2);
  assert.equal(windup.current.output_limit, 1);
  assert.deepEqual(windup.pinned, { ...windup.current, anti_windup: false });
  const weights = lessonExperiment("#demo=setpoint-weights");
  assert.equal(weights.sample, 0);
  assert.equal(weights.current.output_limit, 4);
  assert.deepEqual(weights.pinned, { ...weights.current, gamma: 1 });
  for (const value of [windup, weights]) {
    assert.ok(value.terms && value.split);
    assert.deepEqual(decodeExperiment(encodeExperiment(value)), value);
    assert.ok(encodeExperiment(value).length < 2000);
  }
  assert.throws(() => lessonExperiment("#demo=unknown"));
});

test("snapshot round-trips distinct plants, custom weights and presentation", () => {
  const value = lessonExperiment("#demo=windup");
  Object.assign(value.current, {
    plant: "second-order", reference: "profile", kp: 3.5, beta: 0.42, gamma: 0.77,
    target: -3.2, plant_omega: 6.25, plant_damping: 0.8, max_velocity: 2.5,
    feedforward_enabled: true, separate_ff_model: true, ff_omega: 7,
    output_slew_enabled: true, rise_rate: 2.2, fall_rate: 1.4, disturbance: -0.3,
  });
  value.sample = 500;
  assert.deepEqual(decodeExperiment(encodeExperiment(value)), value);
  value.pinned = null;
  value.split = false;
  assert.deepEqual(decodeExperiment(encodeExperiment(value)), value);
});

test("reject malformed, unsupported, partial and out-of-range snapshots", () => {
  const raw = value => "#experiment=" + encodeURIComponent(JSON.stringify(value));
  const baseline = lessonExperiment("#demo=windup");
  for (const mutate of [
    x => x.v = 2, x => delete x.current.kp, x => x.current.kp = 21,
    x => x.current.ki = "1", x => x.current.kd = 0.012, x => x.current.beta = -0.1,
    x => x.current.plant = "unknown", x => x.current.reference = "invalid",
    x => x.current.separate_ff_model = true, x => x.current.anti_windup = 1,
    x => x.pinned.output_limit = 0, x => x.pinned = null, x => x.sample = 501,
    x => x.sample = 0.5, x => x.terms = "true", x => x.extra = 1,
  ]) {
    const value = structuredClone(baseline);
    mutate(value);
    assert.throws(() => decodeExperiment(raw(value)));
    assert.throws(() => encodeExperiment(value));
  }
  for (const hash of ["#experiment=%", "#experiment=null", "#experiment=%7B", "#experiment=" + "a".repeat(8192)]) {
    assert.throws(() => decodeExperiment(hash));
  }
});
