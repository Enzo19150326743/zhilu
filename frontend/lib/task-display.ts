import type { ProcessingTaskItem, TaskBatchResponse } from "./types";

export type TranscriptionStatus = { label: string; waiting: boolean } | null;

const stages: Record<string, [string, string]> = {
  parse: ["正在解析链接", "链接解析失败"],
  download: ["正在获取音频", "音频获取失败"],
  waiting_recognition: ["等待转写", "转写准备失败"],
  recognize: ["正在转写", "转写失败"],
  correct: ["正在校对转写稿", "校对失败"],
  summarize: ["正在生成总结", "总结生成失败"]
};

export function taskLabel(item: ProcessingTaskItem): string {
  if (item.cancelled || item.status === "cancelled") return "已取消";
  if (item.status === "failed") return stages[item.stage]?.[1] ?? "处理失败";
  if (item.status === "succeeded") return item.warning ? "已完成（有提示）" : "知识稿已生成";
  if (item.status === "waiting_retry") return "等待额度恢复";
  if (item.status === "queued") return "已加入队列";
  return stages[item.stage]?.[0] ?? "处理中";
}

export function isWaiting(item: ProcessingTaskItem) {
  return item.status === "queued" || item.status === "waiting_retry" ||
    (item.status === "running" && item.stage === "waiting_recognition");
}

export function batchProgress({ items, stats }: TaskBatchResponse) {
  const waiting = items.filter(isWaiting).length;
  const running = stats.active - waiting;
  return [
    `已完成 ${stats.succeeded} 条`,
    running > 0 && `执行中 ${running} 条`,
    waiting > 0 && `等待中 ${waiting} 条`,
    stats.failed > 0 && `失败 ${stats.failed} 条`,
    stats.cancelled > 0 && `已取消 ${stats.cancelled} 条`
  ].filter(Boolean).join(" · ");
}

export function visibleUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const part = parsed.searchParams.get("p");
    const suffix = part && /^\d+$/.test(part) ? `?p=${part}` : "";
    return `${parsed.hostname}${parsed.pathname}${suffix}`;
  } catch {
    return "已提交的链接";
  }
}
