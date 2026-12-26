import { expect, test, type Page } from "@playwright/test";
import { installApiMocks, json, summarizedDetail, summarizedItem, watchBrowserErrors } from "./support";
import type { SummaryHighlight } from "../lib/types";

const candidate: SummaryHighlight = { id: "candidate-1", source: "ai", text: "同一个候选", tags: [] };
const lines = [
  { start: 0, end: 2, text: "开场" },
  { start: 0, end: 5, text: "第二段" },
  { start: 5, end: 8, text: "第三段" },
  { start: 5, end: 8, text: "同样的时间范围" }
];
const manual: SummaryHighlight = {
  id: "manual", source: "manual", source_type: "asr_transcript", start: 0, end: 5, text: "第二段", tags: []
};

async function setup(page: Page, highlights: SummaryHighlight[]) {
  await installApiMocks(page);
  await page.route("**/api/library/summarized-item", route => json(route, {
    ...summarizedDetail,
    summary: { ...summarizedDetail.summary, highlights: [candidate] },
    transcript: { plain_text: lines.map(line => line.text).join("\n"), segments: lines },
    note_draft: { highlights }
  }));
  const saves: SummaryHighlight[][] = [];
  await page.route("**/api/library/note-draft", route => {
    const current = route.request().postDataJSON().highlights;
    saves.push(current);
    return json(route, { success: true, note_draft: { highlights: current } });
  });
  await page.goto("/");
  return saves;
}

async function openText(page: Page) {
  await page.getByRole("button", { name: summarizedItem.title, exact: true }).click();
  await page.getByRole("tab", { name: "内容文本" }).click();
}

test("改写 AI 候选后可独立重加，删除其中一条保留另一条", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const saves = await setup(page, []);
  await openText(page);
  const add = page.getByRole("button", { name: "加入我的整理", exact: true });
  const saved = page.getByRole("button", { name: "已加入我的整理", exact: true });
  await add.click();
  await expect(saved).toBeDisabled();
  await page.getByRole("button", { name: "编辑摘录", exact: true }).click();
  const input = page.getByRole("textbox", { name: "编辑摘录文字" });
  await input.fill("我改写的内容");
  await input.blur();
  await expect.poll(() => saves.at(-1)?.[0]?.text).toBe("我改写的内容");
  await add.click();
  await expect.poll(() => saves.at(-1)?.length).toBe(2);
  const pair = saves.at(-1)!;
  expect(new Set(pair.map(row => row.id)).size).toBe(2);
  expect(pair.map(row => row.text)).toEqual(["我改写的内容", candidate.text]);
  expect(pair.map(row => row.id)).not.toContain(candidate.id);
  await expect(saved).toBeDisabled();
  await page.getByRole("button", { name: "移出我的整理" }).last().click();
  await expect.poll(() => saves.at(-1)?.map(row => row.text)).toEqual(["我改写的内容"]);
  expect(errors).toEqual([]);
});

test("旧档案中重复标识的整理点开第二条只标记对应位置", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  const saves = await setup(page, [candidate, { ...candidate, text: "同一个候选，改写后的句子" }]);
  await page.route("**/api/library/search", route => json(route, {
    success: true, has_more: false, items: [{
      item: summarizedItem, match_count: 2,
      matches: ["", "，改写后的句子"].map((after, index) => ({
        kind: "note", note_id: candidate.id, index, before: "", match: candidate.text, after, start: null, end: null
      }))
    }]
  }));
  const input = page.getByLabel("搜索全部本地档案");
  await input.fill(candidate.text);
  await input.press("Enter");
  await page.getByRole("button", { name: /改写后的句子/ }).click();
  const found = page.locator("mark[data-library-match]");
  await expect(found).toHaveCount(1);
  await expect(found.locator("..")).toHaveText("同一个候选，改写后的句子");
  await page.getByRole("button", { name: "移出我的整理" }).last().click();
  await expect.poll(() => saves.at(-1)?.map(row => row.text)).toEqual([candidate.text]);
  expect(errors).toEqual([]);
});

test("重叠片段按完整区间回跳，重复区间只显示时间", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await setup(page, [manual, { ...manual, id: "other", start: 5, end: 8, text: "旧笔记" }]);
  await openText(page);
  await page.getByRole("button", { name: "原片段 00:00–00:05" }).click();
  await expect(page.locator('[data-segment-index="1"]')).toBeFocused();
  await expect(page.getByRole("button", { name: "原片段 00:05–00:08" })).toHaveCount(0);
  await expect(page.getByText("原片段 00:05–00:08")).toBeVisible();
  expect(errors).toEqual([]);
});

for (const failure of ["请求失败", "返回旧稿"] as const) {
  test(`移出后立刻导出，${failure}时不下载旧稿，也没有未捕获的拒绝`, async ({ page }) => {
    const errors = watchBrowserErrors(page);
    await setup(page, [manual]);
    let release!: () => void;
    const wait = new Promise<void>(done => { release = done; });
    let exports = 0;
    await page.route("**/api/library/note-draft", async route => {
      await wait;
      if (failure === "返回旧稿") {
        await json(route, { success: true, note_draft: { highlights: [manual] } });
        return;
      }
      await route.fulfill({
        status: 503, headers: { "access-control-allow-origin": "http://127.0.0.1:3000" },
        json: { message: "整理保存失败" }
      });
    });
    await page.route("**/api/exports/obsidian-note", route => {
      exports++;
      return json(route, { success: true, written_to_vault: true, message: "不应导出" });
    });
    await openText(page);
    const request = page.waitForRequest("**/api/library/note-draft");
    await page.getByRole("button", { name: "移出我的整理" }).click();
    await request;
    await page.getByRole("button", { name: "导出知识稿" }).click();
    release();
    await expect(page.getByRole("button", { name: "导出知识稿" })).toBeEnabled();
    await expect(page.getByRole("button", { name: "移出我的整理" })).toBeVisible();
    expect(exports).toBe(0);
    await expect(page.getByText(/本次未导出/).first()).toBeVisible();
    expect(errors.filter(line => !/Failed to load resource.*503/.test(line))).toEqual([]);
  });
}
