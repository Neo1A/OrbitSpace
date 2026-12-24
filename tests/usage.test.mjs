import test from "node:test";
import assert from "node:assert/strict";
import { allocationShare, fmt, shareLabel, usageSlices } from "../src/usage.ts";

const rows = (...sizes) => sizes.map((allocated, id) => ({ allocated, id }));

test("empty directories and no search hits produce no slices", () => {
  assert.equal(usageSlices(rows(0, 0), 0).parts.length, 0);
  assert.equal(usageSlices([], 730).parts.length, 0);
  assert.equal(allocationShare(0, 0), 0);
});

test("an almost-full directory stays distinct from the only allocation", () => {
  const dominant = 212 * 1024 ** 3;
  const { parts, remainder } = usageSlices(
    rows(dominant, 954 * 1024, 12288, 4096, 0, 0),
    dominant + 954 * 1024 + 12288 + 4096,
  );
  assert.deepEqual(
    parts.map((part) => shareLabel(part.share)),
    [">99.9%", "<0.1%", "<0.1%", "<0.1%", "0%", "0%"],
  );
  assert.equal(remainder, 0);
  assert.equal(shareLabel(allocationShare(dominant, dominant)), "100%");
  assert.equal(fmt(parts[1].row.allocated), "954.0 KB");
  assert.equal(fmt(parts[5].row.allocated), "0 B");
});

test("labels preserve the boundaries of the smallest and largest ranges", () => {
  assert.equal(shareLabel(0.001), "0.1%");
  assert.equal(shareLabel(0.999), "99.9%");
  assert.equal(shareLabel(0.375), "37.5%");
  assert.equal(shareLabel(Number.EPSILON), "<0.1%");
  assert.equal(shareLabel(1 - Number.EPSILON), ">99.9%");
});

test("the first six rows follow table order even when sorted by name", () => {
  const page = rows(5, 20, 0, 12, 3, 1, 50, 9);
  const { parts, largest, remainder } = usageSlices(page, 100);
  assert.deepEqual(
    parts.map(({ row }) => row.id),
    [0, 1, 2, 3, 4, 5],
  );
  assert.deepEqual(
    parts.map(({ offset }) => offset),
    [0, 0.05, 0.25, 0.25, 0.37, 0.4],
  );
  assert.equal(largest, 1);
  assert.equal(remainder, 59);
  assert.equal(page.length, 8);
});

test("a filter or a later page keeps the original directory denominator", () => {
  const { parts, remainder } = usageSlices(rows(125, 250), 1000);
  assert.equal(parts[0].share, 0.125);
  assert.equal(parts[1].share, 0.25);
  assert.equal(remainder, 625);
  assert.equal(usageSlices(rows(0, 0), 1000).remainder, 1000);
});

test("a single hidden byte survives rounding of a multi-terabyte result", () => {
  const volume = 4 * 1024 ** 4;
  const { parts, remainder } = usageSlices(rows(volume - 1), volume);
  assert.equal(remainder, 1);
  assert.equal(shareLabel(parts[0].share), ">99.9%");
  assert.equal(shareLabel(remainder / volume), "<0.1%");
});
