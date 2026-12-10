import test from "node:test";
import assert from "node:assert/strict";
import { latencyGrade } from "./latency.ts";

test("latencyGrade uses one shared scale with inclusive upper bounds", () => {
  const cases: Array<[number | null | undefined, string]> = [
    [null, "unknown"],
    [undefined, "unknown"],
    [Number.NaN, "unknown"],
    [0, "bad"],
    [-1, "bad"],
    [120, "good"],
    [238, "good"],
    [250, "good"],
    [251, "fair"],
    [400, "fair"],
    [405, "slow"],
    [500, "slow"],
    [501, "bad"],
    [1200, "bad"],
  ];
  for (const [ms, grade] of cases) assert.equal(latencyGrade(ms), grade, `${ms}`);
});
