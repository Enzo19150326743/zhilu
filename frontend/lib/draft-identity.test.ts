import assert from "node:assert/strict";
import test from "node:test";
import { getHighlightIdentity, buildDraftTextMap } from "./transcript-workbench";
import { newDraftEntry, repairDraftIds, resolveDraftMatch } from "./draft-identity";
import type { LibraryMatch, SummaryHighlight } from "./types";

const source: SummaryHighlight = { id: "candidate", text: "同一个观点", source: "ai", tags: [] };
const match: LibraryMatch = {
  kind: "note", index: 1, note_id: source.id, before: "", match: source.text, after: "", start: null, end: null
};

test("新草稿有独立标识，仍按内容识别重复候选", () => {
  const first = newDraftEntry(source, []);
  const second = newDraftEntry(source, [first]);
  assert.notEqual(first.id, source.id);
  assert.notEqual(second.id, first.id);
  assert.equal(getHighlightIdentity(first), getHighlightIdentity(second));
  const edited = { ...first, text: "我的新想法" };
  assert.notEqual(getHighlightIdentity(edited), getHighlightIdentity(second));
  assert.deepEqual(Object.values(buildDraftTextMap([edited, second])), [edited.text, source.text]);
});

test("旧记录重复标识保留全部文字和原有唯一标识，搜索按原索引找第二条", () => {
  const draft = { highlights: [
    { ...source, text: "改写" }, source, { ...source, id: "recovered-1" }, source
  ] };
  const repaired = repairDraftIds(draft)!;
  assert.equal(new Set(repaired.highlights.map(h => h.id)).size, 4);
  assert.equal(repaired.highlights[0].id, source.id);
  assert.equal(repaired.highlights[2].id, "recovered-1");
  assert.deepEqual(repaired.highlights.map(h => h.text), draft.highlights.map(h => h.text));
  assert.equal(draft.highlights[1].id, source.id);
  assert.equal(resolveDraftMatch(match, draft, repaired)?.note_id, repaired.highlights[1].id);
  assert.equal(resolveDraftMatch({ ...match, index: 2 }, draft, repaired)?.note_id, null);
  assert.equal(repairDraftIds(repaired), repaired);
  assert.deepEqual(repairDraftIds(draft), repaired);
});
