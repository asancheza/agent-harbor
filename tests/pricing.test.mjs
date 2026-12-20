import test from "node:test";
import assert from "node:assert/strict";
import { estimate } from "../static-site/pricing.mjs";

test("comparison retains disk for the whole month and includes idle per session", () => {
  const result = estimate({ hoursPerDay: 1, sessionsPerDay: 1, instances: 100 });
  assert.ok(Math.abs(result.runningHours - 65 / 60 * 730 / 24) < 1e-10);
  assert.ok(Math.abs(result.alwaysOn - 473.04) < 1e-8);
  assert.ok(Math.abs(result.onDemand - 52.02263888888889) < 1e-8);
  assert.equal(result.references.harbor, result.references.agent37);
  assert.ok(result.savingsPercent > 89 && result.savingsPercent < 89.1);
});

test("zero activity still bills retained storage, while always-active workloads do not claim savings", () => {
  const idle = estimate({ hoursPerDay: 0, sessionsPerDay: 1, instances: 1 });
  assert.equal(idle.runningHours, 0);
  assert.ok(Math.abs(idle.onDemand - .3212) < 1e-10);
  const busy = estimate({ hoursPerDay: 24, sessionsPerDay: 24, instances: 1 });
  assert.equal(busy.runningHours, 730);
  assert.equal(busy.saved, 0);
  assert.equal(busy.savingsPercent, 0);
});

test("fragmented sessions increase billable time without claiming less CPU per task", () => {
  const one = estimate({ hoursPerDay: 1, sessionsPerDay: 1, instances: 1 });
  const many = estimate({ hoursPerDay: 1, sessionsPerDay: 12, instances: 1 });
  assert.ok(many.runningHours > one.runningHours);
  assert.equal(many.provisionedCpuHours, many.runningHours * 2);
  assert.equal(one.alwaysOnCpuHours, 1460);
});

test("invalid inputs fail instead of producing success-shaped estimates", () => {
  for (const hoursPerDay of [-1, 25, NaN, Infinity]) assert.throws(() => estimate({ hoursPerDay, sessionsPerDay: 1, instances: 1 }), RangeError);
  assert.throws(() => estimate({ hoursPerDay: 1, sessionsPerDay: 0, instances: 1 }), RangeError);
  assert.throws(() => estimate({ hoursPerDay: 1, sessionsPerDay: 1, instances: 1.5 }), RangeError);
});
