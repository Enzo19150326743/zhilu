import { expect, test } from "@playwright/test";
import { installApiMocks, json, summarizedItem, watchBrowserErrors } from "./support";

test("提交后原地显示等待、识别、失败和重试，完成后可主动阅读", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await installApiMocks(page);
  let submitted = false;
  let stage = "parse";
  let status = "queued";
  let retriedBatch = "";
  const snapshot = () => {
    const failed = status === "failed";
    const done = status === "succeeded";
    const ready = stage !== "parse";
    return {
      success: true, batch_id: "new", client_request_id: "test",
      created_at: "2026-10-08T08:00:00Z",
      stats: { total: 1, active: Number(!failed && !done), succeeded: Number(done), failed: Number(failed), cancelled: 0 },
      items: [{
        task_id: "latest", input_index: 0, cancelled: false, status, stage,
        source_url: summarizedItem.source_url + "?token=omit", result_available: ready,
        video_id: ready ? summarizedItem.video_id : null, title: ready ? summarizedItem.title : null,
        error_message: failed ? "音频暂不可用" : null, updated_at: "2026-10-08T08:00:00Z"
      }]
    };
  };
  await page.route("**/api/task-batches**", (route) => {
    if (route.request().method() === "POST") submitted = true;
    if (route.request().method() === "GET" && new URL(route.request().url()).pathname === "/api/task-batches") {
      return json(route, { success: true, batches: submitted ? [snapshot()] : [],
        active_task_count: submitted ? snapshot().stats.active : 0 });
    }
    return json(route, snapshot());
  });
  await page.route("**/api/tasks/latest/retry", (route) => {
    retriedBatch = route.request().postDataJSON().batch_id;
    status = "running";
    stage = "correct";
    return json(route, { success: true, task: snapshot().items[0] });
  });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "公开媒体链接" });
  const progress = page.getByRole("region", { name: "任务进度" });
  await expect(progress).toHaveCount(0);
  await input.fill(summarizedItem.source_url);
  await input.press("Enter");
  await expect(progress).toContainText("已加入队列");
  await expect(progress).not.toContainText("token=");
  await expect(input).toHaveValue("");
  await input.fill("下一条链接");
  status = "running";
  stage = "waiting_recognition";
  await expect(progress).toContainText("等待转写");
  await expect(progress).not.toContainText("正在转写");
  await expect(progress).toContainText(summarizedItem.title);
  stage = "recognize";
  await expect(progress).toContainText("正在转写");
  await expect(input).toBeFocused();
  await expect(input).toHaveValue("下一条链接");
  status = "failed";
  await expect(progress).toContainText("转写失败");
  await expect(progress).toContainText("音频暂不可用");
  await progress.getByRole("button", { name: "重试", exact: true }).click();
  await expect(progress).toContainText("正在校对转写稿");
  expect(retriedBatch).toBe("new");
  status = "succeeded";
  stage = "done";
  await expect(progress).toContainText("知识稿已生成");
  await expect(input).toHaveValue("下一条链接");
  await progress.getByRole("button", { name: "阅读知识稿" }).click();
  await expect(page.getByRole("heading", { name: summarizedItem.title, exact: true })).toBeVisible();
  expect(errors).toEqual([]);
});

test("批量提炼返回首页后保留整批统计，刷新可恢复并回到同一批", async ({ page }) => {
  const errors = watchBrowserErrors(page);
  await installApiMocks(page);
  await page.setViewportSize({ width: 320, height: 800 });
  let submitted = false;
  const batch = {
    success: true, batch_id: "multiple", client_request_id: "multi", created_at: "2026-10-08T08:00:00Z",
    stats: { total: 4, active: 3, succeeded: 1, failed: 0, cancelled: 0 },
    items: ["done", "recognize", "waiting_recognition", "parse"].map((stage, i) => ({
      input_index: i, stage, task_id: "task-" + i, source_url: "https://example.com/" + i,
      status: i === 0 ? "succeeded" : i === 3 ? "queued" : "running", cancelled: false
    }))
  };
  await page.route("**/api/task-batches**", (route) => {
    if (route.request().method() === "POST") submitted = true;
    if (route.request().method() === "GET" && new URL(route.request().url()).pathname === "/api/task-batches") {
      return json(route, { success: true, batches: submitted ? [batch] : [], active_task_count: submitted ? 3 : 0 });
    }
    return json(route, batch);
  });
  await page.goto("/");
  const input = page.getByRole("textbox", { name: "公开媒体链接" });
  await input.fill(batch.items.map((item) => item.source_url).join(" "));
  await input.press("Enter");
  await page.getByRole("button", { name: "开始处理 4 条" }).click();
  await expect(page.getByRole("heading", { name: "批量任务" })).toBeVisible();
  await page.getByRole("button", { name: "返回首页" }).last().click();
  const progress = page.getByRole("region", { name: "任务进度" });
  await expect(progress).toContainText("已接收 4 条");
  await expect(progress).toContainText("已完成 1 条 · 执行中 1 条 · 等待中 2 条");
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.reload();
  await progress.getByRole("button", { name: "查看本批任务" }).click();
  await expect(page).toHaveURL(/batch=multiple/);
  expect(errors).toEqual([]);
});
