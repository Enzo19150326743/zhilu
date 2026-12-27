import { expect, test, type Locator, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { installApiMocks, json, summarizedDetail, summarizedItem, watchBrowserErrors } from "./support";

const markdown = [
  "# 社团会议",
  "## 问题与证据",
  "### 用户反馈",
  "- **反馈表**",
  "  - 录入入口",
  "### 次要需求",
  "## 验证计划",
  "### 每周回顾"
].join("\n");

const tab = (page: Page, name: string) => page.getByRole("tab", { name, exact: true });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function openMap(page: Page, content = markdown) {
  const errors = watchBrowserErrors(page);
  await installApiMocks(page);
  await page.route(`**/api/library/${summarizedItem.video_id}`, route =>
    json(route, { ...summarizedDetail, mindmap_markdown: content })
  );
  await page.goto("/");
  await button(page, summarizedItem.title).click();
  await tab(page, "思维导图").click();
  const panel = page.getByRole("tabpanel", { name: "思维导图内容" });
  const map = panel.getByLabel("智能树状导图", { exact: true });
  const node = (label: string) => map.getByText(label, { exact: true });
  if (content.trim()) {
    await expect(button(page, "重置导图视图")).toBeEnabled({ timeout: 15_000 });
    await expect(map).toBeVisible();
    await map.scrollIntoViewIfNeeded();
  }
  return { errors, panel, map, node };
}

async function box(locator: Locator) {
  const bounds = await locator.boundingBox();
  if (!bounds) throw new Error("导图元素不可见");
  return bounds;
}

async function toggle(map: Locator, label: string) {
  const branch = map.getByRole("button", { name: new RegExp(`^(展开|收起) ${label}$`) });
  await expect(branch).toBeVisible();
  const wasOpen = await branch.getAttribute("aria-expanded");
  await branch.click();
  await expect(branch).toHaveAttribute("aria-expanded", wasOpen === "true" ? "false" : "true");
}

test("标题与列表形成树，单独折叠、重开和整棵树收起不混淆层级", async ({ page }) => {
  const { errors, map, node } = await openMap(page);
  const labels = ["社团会议", "问题与证据", "用户反馈", "次要需求", "验证计划", "每周回顾"];
  for (const label of labels) await expect(node(label)).toBeVisible();
  await expect(node("反馈表")).toBeHidden();
  await toggle(map, "用户反馈");
  await expect(node("反馈表")).toBeVisible();
  await expect(node("录入入口")).toBeHidden();
  await map.getByRole("button", { name: "展开 反馈表" }).press("Enter");
  await expect(node("录入入口")).toBeVisible();
  await map.getByRole("button", { name: "收起 反馈表" }).press("Space");
  await expect(node("录入入口")).toBeHidden();
  await expect(map).not.toContainText("**反馈表**");
  await expect(map).not.toContainText("## 问题与证据");
  await toggle(map, "问题与证据");
  for (const label of ["用户反馈", "次要需求", "反馈表"]) await expect(node(label)).toBeHidden();
  for (const label of ["问题与证据", "验证计划", "每周回顾"]) await expect(node(label)).toBeVisible();
  await toggle(map, "问题与证据");
  await expect(node("用户反馈")).toBeVisible();
  await expect(node("次要需求")).toBeVisible();
  await toggle(map, "社团会议");
  for (const label of labels.slice(1)) await expect(node(label)).toBeHidden();
  await expect(node("社团会议")).toBeVisible();
  await toggle(map, "社团会议");
  for (const label of labels) await expect(node(label)).toBeVisible();
  expect(errors).toEqual([]);
});

test("滚轮缩放与手动适配作用于内容，全屏可用 Esc 和按钮分别退出", async ({ page }) => {
  const { errors, map, node } = await openMap(page);
  const root = node("社团会议");
  await root.hover();
  const original = await box(root);
  const viewport = await box(map);
  // On macOS a plain wheel can pan. Use the trackpad pinch equivalent.
  const mac = await page.evaluate(() => navigator.userAgent.includes("Macintosh"));
  if (mac) await page.keyboard.down("Control");
  try {
    await page.mouse.wheel(0, mac ? -56 : -220);
  } finally {
    if (mac) await page.keyboard.up("Control");
  }
  await expect.poll(async () => (await box(root)).width).toBeGreaterThan(original.width * 1.08);
  await toggle(map, "问题与证据");
  await expect(node("次要需求")).toBeHidden();
  expect((await box(root)).width).toBeGreaterThan(original.width * 1.08);
  await toggle(map, "问题与证据");
  await expect(node("次要需求")).toBeVisible();
  await button(page, "重置导图视图").click();
  await expect.poll(async () => Math.abs((await box(root)).width - original.width)).toBeLessThan(2);
  const scrollBefore = await page.locator("body").evaluate(body => body.style.overflow);
  await button(page, "全屏查看导图").click();
  await expect(button(page, "退出全屏导图")).toBeVisible();
  await expect.poll(async () => (await box(map)).height).toBeGreaterThan(viewport.height);
  await expect(node("每周回顾")).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(button(page, "全屏查看导图")).toBeVisible();
  await expect.poll(async () => (await box(map)).height).toBe(viewport.height);
  await button(page, "全屏查看导图").click();
  await button(page, "退出全屏导图").click();
  await expect(button(page, "全屏查看导图")).toBeVisible();
  expect(await page.locator("body").evaluate(body => body.style.overflow)).toBe(scrollBefore);
  expect(errors).toEqual([]);
});

test("切页后只恢复一份导图，导出当前档案的 Markdown 保留原始文件内容", async ({ page }) => {
  const { errors, map, node } = await openMap(page);
  const note = "# 社团会议\n\n## 观点与论据\n\n- **用户反馈** 和验证计划\n";
  const requests: unknown[] = [];
  await page.route("**/api/exports/obsidian-note", route => {
    requests.push([route.request().method(), route.request().postDataJSON()]);
    return json(route, {
      file_path: null, filename: "社团会议.md", markdown: note, message: "已生成 Markdown。",
      success: true, written_to_vault: false
    });
  });
  await tab(page, "内容文本").click();
  await expect(map).toBeHidden();
  await expect(page.getByPlaceholder("输入关键词，定位原文")).toBeVisible();
  await tab(page, "总结").click();
  await expect(page.getByRole("region", { name: "一句话结论" })).toContainText(summarizedDetail.summary.tldr);
  await tab(page, "思维导图").click();
  await expect(button(page, "重置导图视图")).toBeEnabled();
  await expect(node("社团会议")).toHaveCount(1);
  await expect(node("每周回顾")).toBeVisible();
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button(page, "导出知识稿").click()
  ]);
  expect(requests).toEqual([["POST", { source_url: summarizedItem.source_url }]]);
  expect(download.suggestedFilename()).toBe("社团会议.md");
  expect(await readFile(await download.path(), "utf8")).toBe(note);
  await expect(node("每周回顾")).toBeVisible();
  expect(errors).toEqual([]);
});

test("已总结档案没有导图内容时显示空态，不显示无效画布", async ({ page }) => {
  const { errors, map, panel } = await openMap(page, "   \n");
  await expect(panel.getByText("暂无导图内容。", { exact: true })).toBeVisible();
  await expect(map).toHaveCount(0);
  await expect(button(page, "重置导图视图")).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("拖拽只移动画面，重置恢复位置，Mac 触控板普通滚动保持比例", async ({ page }) => {
  const { errors, map, node } = await openMap(page);
  // The workbench may finish resizing after the SVG first becomes visible.
  // Wait for the node itself to settle before measuring the drag distance.
  await node("社团会议").hover({ trial: true });
  const initial = await box(node("社团会议"));
  const frame = await box(map);
  await page.mouse.move(frame.x + 45, frame.y + 75);
  await page.mouse.down();
  await page.mouse.move(frame.x + 125, frame.y + 115, { steps: 6 });
  await page.mouse.up();
  const moved = await box(node("社团会议"));
  expect(moved.x - initial.x).toBeCloseTo(80, 0);
  expect(moved.y - initial.y).toBeCloseTo(40, 0);
  if (await page.evaluate(() => navigator.userAgent.includes("Macintosh"))) {
    await page.mouse.wheel(0, 50);
    await expect.poll(async () => (await box(node("社团会议"))).y).toBeCloseTo(moved.y - 50, 0);
    expect((await box(node("社团会议"))).width).toBeCloseTo(initial.width, 0);
  }
  await button(page, "重置导图视图").click();
  await expect.poll(async () => (await box(node("社团会议"))).x).toBeCloseTo(initial.x, 0);
  await expect.poll(async () => (await box(node("社团会议"))).y).toBeCloseTo(initial.y, 0);
  expect(errors).toEqual([]);
});

test("旧导图的外部图片显示图注，查看时不请求外站", async ({ page }) => {
  const requests: string[] = [];
  await page.route("https://example.invalid/**", (route) => {
    requests.push(route.request().url());
    return route.abort();
  });
  const { errors, map, node } = await openMap(page,
    "# 材料清单\n## ![纸盒示意](https://example.invalid/photo.png)\n## [手册](https://example.invalid/guide)"
  );
  await expect(node("纸盒示意")).toBeVisible();
  await expect(map.locator("image")).toHaveCount(0);
  await expect(map.locator('a[href="https://example.invalid/guide"]')).toBeAttached();
  expect(requests).toEqual([]);
  expect(errors).toEqual([]);
});

test("全屏查看旧稿的段落备注时，Esc 逐层退出", async ({ page }) => {
  const { errors, map } = await openMap(page, "# 项目记录\n\n现场记录的详细说明。\n\n## 后续安排");
  await button(page, "全屏查看导图").click();
  await expect(button(page, "退出全屏导图")).toBeVisible();
  await map.locator('[data-action="notes"]').click();
  const notes = page.getByRole("dialog", { name: "Notes" });
  await expect(notes).toContainText("现场记录的详细说明。");
  await page.keyboard.press("Escape");
  await expect(notes).toBeHidden();
  await expect(button(page, "退出全屏导图")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(button(page, "全屏查看导图")).toBeVisible();
  expect(errors).toEqual([]);
});
