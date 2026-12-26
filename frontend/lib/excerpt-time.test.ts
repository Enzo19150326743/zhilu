import assert from "node:assert/strict";
import test from "node:test";
import { excerptRange, manualExcerptRange } from "./excerpt-time";

test("片段时间保留零起点、小时和毫秒", () => {
  assert.equal(excerptRange(0, 1.25), "00:00–00:01.25");
  assert.equal(excerptRange(3599.9999, 3600.4), "01:00:00–01:00:00.4");
});

test("无时间、倒序、非手动来源和节目简介均不伪造原片时间", () => {
  for (const [start, end] of [[-1, 2], [0, 0], [12, 8], [NaN, 1], [1, Infinity]]) {
    assert.equal(excerptRange(start, end), null);
  }
  const note = { id: "saved", tags: [], text: "测试", start: 0, end: 10, source: "manual" };
  assert.equal(manualExcerptRange(note), "00:00–00:10");
  assert.equal(manualExcerptRange({ ...note, source_type: "shownotes" }), null);
  assert.equal(manualExcerptRange({ ...note, source: "ai" }), null);
  assert.equal(manualExcerptRange({ ...note, end: undefined }), null);
});
