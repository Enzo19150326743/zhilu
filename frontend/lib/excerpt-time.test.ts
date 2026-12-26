import assert from "node:assert/strict";
import test from "node:test";
import { excerptPositions, excerptRange, manualExcerptRange } from "./excerpt-time";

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

test("同起点优先唯一完整区间；其余仅允许无歧义的跨段回跳", () => {
  const segments = [
    { start: 0, end: 2 }, { start: 0, end: 5 }, { start: 5, end: 8 },
    { start: 8, end: 10 }, { start: 8, end: 10 }, { start: 10, end: 14 }
  ];
  const manual = (id: string, start: number, end: number) =>
    ({ id, text: "测试", tags: [], source: "manual", source_type: "subtitle", start, end });
  const notes = [manual("first", 0, 2), manual("second", 0, 5), manual("ambiguous", 8, 10),
    manual("multi", 5, 14), manual("shared-start", 0, 14), manual("shared-end", 5, 10),
    manual("invalid", 10, 8), manual("missing", 20, 22)];
  assert.deepEqual([...excerptPositions(segments, notes, "subtitle")],
    [["first", 0], ["second", 1], ["multi", 2]]);
  assert.equal(excerptPositions(segments, notes, "asr_transcript").size, 0);
  assert.equal(excerptPositions(segments, notes, "shownotes").size, 0);
});
