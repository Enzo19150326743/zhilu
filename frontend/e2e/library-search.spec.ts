import { expect, test, type Page } from "@playwright/test";
import { installApiMocks, json, summarizedDetail, summarizedItem, watchBrowserErrors } from "./support";

const item = {
  ...summarizedItem, record_key: "episode-a",
  platform: "xiaoyuzhou", media_type: "podcast",
  author: "留白电台", title: "第 18 期 · 人为什么喜欢逛旧书店"
};
const lines = [
  { start: 0, end: 7.25, text: "一个人走进书店，会先看最熟悉的书架。" },
  { start: 7.25, end: 20, text: "你从前读书时，习惯在页边留下些什么？" },
  { start: 42, end: 48, text: "二手书店卖的不只是旧书，还有前一个读者的批注。" }
];
const note = { id: "mine", source: "manual", start: 42, end: 48, text: "找一家书店，看看陌生人的批注。", tags: [] };
const hits = [
  { kind: "note", index: 0, start: 42, end: 48, note_id: "mine", before: "找一家", match: "书店", after: "，看看陌生人的批注。" },
  { kind: "transcript", index: 0, start: 0, end: 7.25, note_id: null, before: "一个人走进", match: "书店", after: "，会先看最熟悉的书架。" },
  { kind: "transcript", index: 2, start: 42, end: 48, note_id: null, before: "二手", match: "书店", after: "卖的不只是旧书，还有前一个读者的批注。" }
];

async function prepare(page: Page) {
  await installApiMocks(page);
  await page.route("**/api/library/search", async (route) => {
    const { query, scope } = route.request().postDataJSON();
    const matches = hits.filter((hit) => scope === "all" || (scope === "notes" ? hit.kind === "note" : hit.kind === scope));
    return json(route, {
      success: true, has_more: false,
      items: query === "书店" && matches.length ? [{ item, matches, match_count: matches.length }] : []
    });
  });
  await page.route("**/api/library/summarized-item?record_key=episode-a", (route) =>
    json(route, {
      ...summarizedDetail, ...item, video: { ...summarizedDetail.video, ...item, thumbnail: "" },
      transcript: { plain_text: lines.map(line => line.text).join("\n"), segments: lines },
      note_draft: { highlights: [note] }
    })
  );
  await page.goto("/");
  const input = page.getByLabel("搜索全部本地档案");
  await input.fill("书店");
  await input.press("Enter");
  await expect(page.getByRole("heading", { name: item.title })).toBeVisible();
  return input;
}

test("跨档案搜索区分同文位置，返回时保留搜索，再打开已保存整理", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const input = await prepare(page);
  const results = page.getByRole("region", { name: "本地搜索结果" });
  await expect(results.locator("mark")).toHaveCount(3);
  await results.getByRole("button", { name: /二手/ }).click();
  const found = page.locator("mark[data-library-match]");
  await expect(found).toBeFocused();
  await expect(found.locator("..")).toHaveText(lines[2].text);
  await expect(page.getByText(lines[1].text)).toBeVisible();
  await page.getByRole("button", { name: "返回搜索结果" }).click();
  await expect(input).toHaveValue("书店");
  await page.getByRole("group", { name: "搜索范围" }).getByText("我的整理").click();
  await expect(results.locator("mark")).toHaveCount(1);
  await results.getByRole("button", { name: /陌生人/ }).click();
  await expect(found).toBeFocused();
  await expect(found.locator("..")).toHaveText(note.text);
  await page.getByLabel("搜索并定位原文").fill("别的词");
  await page.getByRole("button", { name: "原片段 00:42–00:48" }).click();
  await expect(page.locator('[data-segment-index="2"]')).toBeFocused();
  await expect(page.getByLabel("搜索并定位原文")).toHaveValue("");
  await page.getByRole("button", { name: "返回搜索结果" }).click();
  await expect(results.locator("mark")).toHaveCount(1);
  await input.press("Escape");
  await expect(page.getByRole("heading", { name: "最近档案" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("窄屏搜索无横向溢出，搜索为空也能恢复最近档案", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await page.setViewportSize({ width: 375, height: 812 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  const input = await prepare(page);
  expect(await page.getByRole("region", { name: "本地搜索结果" }).evaluate(
    node => node.scrollWidth <= node.clientWidth
  )).toBe(true);
  await input.fill("一段没有记录的词");
  await input.press("Enter");
  await expect(page.getByText("没有找到「一段没有记录的词」")).toBeVisible();
  await page.getByRole("button", { name: "返回最近档案" }).click();
  await expect(page.getByRole("button", { name: summarizedItem.title, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("清除关键词后，过期响应不会恢复旧列表", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const input = await prepare(page);
  let resolve!: () => void;
  const request = new Promise<void>(done => { resolve = done; });
  await page.route("**/api/library/search", async route => {
    await request;
    await json(route, { success: true, items: [], has_more: false });
  });
  const started = page.waitForRequest("**/api/library/search");
  await input.fill("另一个词");
  await input.press("Enter");
  await started;
  await input.press("Escape");
  resolve();
  await expect(page.getByRole("heading", { name: "最近档案" })).toBeVisible();
  await expect(page.getByRole("region", { name: "本地搜索结果" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("加载下一页不丢原记录，内容发生变化时不标错段落", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const input = await prepare(page);
  const results = page.getByRole("region", { name: "本地搜索结果" });
  await page.route("**/api/library/search", async route => {
    const { offset } = route.request().postDataJSON();
    const next = { ...item, title: "第二份测试档案", record_key: "episode-b" };
    return json(route, {
      success: true, has_more: !offset,
      items: [{
        item: offset ? next : item,
        matches: [{ ...hits[2], after: "旧版本已经更新" }],
        match_count: 1
      }]
    });
  });
  await input.press("Enter");
  await results.getByRole("button", { name: "加载更多匹配档案" }).click();
  await expect(results.getByRole("heading")).toHaveCount(2);
  await results.getByRole("button", { name: /旧版本/ }).first().click();
  await expect(page.getByText("档案内容有变化，请重新搜索。")).toBeVisible();
  await expect(page.locator("mark[data-library-match]")).toHaveCount(0);
  expect(errors).toEqual([]);
});
