import { strict as assert } from "node:assert";
import { test } from "node:test";
import { getLatestTaskForDetail } from "./workbench-detail";
import type { ParseResponse, ProcessingTaskItem } from "./types";

const article = { source_url: "https://example.org/video?p=2", record_key: "part2" } as ParseResponse;
const finished = {
  record_key: "part2", status: "succeeded", source_url: article.source_url,
  video_id: "same", updated_at: "2026-01-01T00:00:01Z"
} as ProcessingTaskItem;

test("后台同步按档案键匹配，旧任务只能按相同来源匹配", () => {
  const other = { ...finished, record_key: "part1" };
  const old = { ...finished, record_key: null };
  assert.equal(getLatestTaskForDetail(article, [other, null]), null);
  assert.equal(getLatestTaskForDetail(article, [{ ...old, source_url: "https://example.org/video" }]), null);
  assert.equal(getLatestTaskForDetail(article, [old, other]), old);
});

test("同一时刻的活跃重试优先，过期响应不覆盖新任务", () => {
  const retry = { ...finished, status: "running" as const };
  const late = { ...retry, updated_at: "2026-01-01T00:00:00Z" };
  assert.equal(getLatestTaskForDetail(article, [finished, retry]), retry);
  assert.equal(getLatestTaskForDetail(article, [late, finished]), finished);
});
