import test from "node:test";
import assert from "node:assert/strict";
import { dragOffset, shouldDismiss, spring, scrubBox } from "../src/physics.ts";

const width = 434;
const closeTo = (a, b) => assert.ok(Math.abs(a - b) < 1e-7, a + " vs " + b);

test("drawer tracks the pointer to the right and resists overscroll", () => {
  assert.equal(dragOffset(120, width), 120);
  assert.equal(dragOffset(590, width), width);
  assert.equal(dragOffset(0, width), 0);
  assert.ok(dragOffset(-50, width) < 0);
  assert.ok(dragOffset(-1e6, width) > -12);
});

test("release considers distance and direction, while ignoring click jitter", () => {
  assert.equal(shouldDismiss(8, 5000, width), false);
  assert.equal(shouldDismiss(0.39 * width, 0, width), false);
  assert.equal(shouldDismiss(0.41 * width, 0, width), true);
  assert.equal(shouldDismiss(80, 900, width), true);
  assert.equal(shouldDismiss(220, -900, width), false);
});

test("the same elapsed time produces the same position at different frame rates", () => {
  const from = { x: 310, velocity: -350 };
  const expected = spring(from.x, from.velocity, 0, 0.2);
  for (const rate of [30, 60, 75, 120, 240]) {
    let p = from;
    for (let i = 0; i < rate / 5; i++) p = spring(p.x, p.velocity, 0, 1 / rate);
    closeTo(p.x, expected.x);
    closeTo(p.velocity, expected.velocity);
  }
});

test("changing destination keeps the panel's live position and velocity", () => {
  const opening = spring(width, 0, 0, 0.085);
  const reversing = spring(opening.x, opening.velocity, width, 0);
  closeTo(opening.x, reversing.x);
  closeTo(opening.velocity, reversing.velocity);
  const done = spring(reversing.x, reversing.velocity, width, 1);
  assert.ok(Math.abs(done.x - width) < 0.01);
  assert.ok(Math.abs(done.velocity) < 0.01);
});

test("a suspended window resumes at rest without overshoot", () => {
  let p = { x: width, velocity: 0 };
  for (const dt of [0.008, 0.03, 0.013, 0.124, 3600]) {
    const next = spring(p.x, p.velocity, 0, dt);
    assert.ok(next.x >= 0 && next.x <= p.x);
    p = next;
  }
  closeTo(p.x, 0);
  closeTo(p.velocity, 0);
});

const track = [
  { left: 3, right: 33 },
  { left: 33, right: 109 },
  { left: 109, right: 157 },
];
test("dragging stays inside the track and lands on unequal labels", () => {
  assert.deepEqual(scrubBox(track, -10), track[0]);
  assert.deepEqual(scrubBox(track, 200), track[2]);
  for (const box of track) {
    const pos = scrubBox(track, (box.left + box.right) / 2);
    closeTo(pos.left, box.left);
    closeTo(pos.right, box.right);
  }
});
test("crossing a label boundary does not jump or change direction", () => {
  let previous = track[0];
  for (let x = 4; x <= 160; x += 0.5) {
    const pill = scrubBox(track, x);
    assert.ok(pill.left >= previous.left && pill.right >= previous.right);
    assert.ok(pill.left - previous.left < 1 && pill.right - previous.right < 1);
    previous = pill;
  }
});
