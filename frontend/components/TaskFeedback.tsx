import { ArrowUpRight, CheckCircle2, CircleAlert, Clock3, Loader2, RotateCcw } from "lucide-react";
import { batchProgress, isWaiting, taskLabel, visibleUrl } from "@/lib/task-display";
import type { TaskBatchResponse } from "@/lib/types";
import styles from "./TaskFeedback.module.css";

export interface TaskFeedbackProps {
  batch: TaskBatchResponse | null;
  activeCount: number;
  busyTaskIds: ReadonlySet<string>;
  reconnecting: boolean;
  onOpenBatch: (batchId: string) => void;
  onOpenResult: (videoId: string, recordKey?: string | null) => void;
  onRetry: (taskId: string, batchId: string) => void;
}

export function TaskFeedback({
  batch, activeCount, busyTaskIds, reconnecting, onOpenBatch, onOpenResult, onRetry
}: TaskFeedbackProps) {
  if (!batch?.items.length) return null;
  const { batch_id, items, stats } = batch;
  const task = stats.total === 1 ? items[0] : null;
  const active = stats.active > 0;
  const waiting = active && items.every((item) => item.status !== "running" || isWaiting(item));
  const needsAttention = stats.failed > 0 || !!task?.warning;
  const stale = active && reconnecting;
  const spinning = active && !waiting && !stale;
  const Icon = spinning ? Loader2 : stale || needsAttention ? CircleAlert
    : waiting || stats.cancelled ? Clock3 : CheckCircle2;
  const status = stale ? "正在重新连接" : task ? taskLabel(task)
    : active ? `已接收 ${stats.total} 条` : `本批 ${stats.total} 条已结束`;
  const title = task ? task.title || visibleUrl(task.source_url) : batchProgress(batch);
  const otherCount = activeCount - stats.active;
  const canRead = task?.result_available && task.video_id && !stats.failed && !stats.cancelled;
  const action = !task ? "查看本批任务" : canRead ? active ? "查看详情" : "阅读知识稿" : "查看任务";
  const open = () => {
    if (canRead && task?.video_id) onOpenResult(task.video_id, task.record_key);
    else onOpenBatch(batch_id);
  };
  const message = stale ? "暂时无法获取最新进度，连接恢复后会自动更新。" :
    task?.error_message || task?.warning;

  return (
    <section
      aria-label="任务进度"
      className={styles.feedback}
      data-state={active ? "active" : needsAttention ? "warning" : "finished"}
      key={batch_id}
    >
      <div className={styles.info} role="status" aria-atomic="true">
        <strong className={styles.status}>
          <Icon aria-hidden="true" className={spinning ? "animate-spin" : ""} size={17} />
          {status}
        </strong>
        <span className={task ? styles.title : styles.counts} title={title}>{title}</span>
        {otherCount > 0 ? <span className={styles.other}>另有 {otherCount} 条进行中</span> : null}
      </div>
      <div className={styles.actions}>
        {task?.status === "failed" ? (
          <button
            disabled={busyTaskIds.has(task.task_id)}
            onClick={() => onRetry(task.task_id, batch_id)}
            type="button"
          >
            <RotateCcw size={14} aria-hidden="true" />
            {busyTaskIds.has(task.task_id) ? "重试中" : "重试"}
          </button>
        ) : null}
        <button onClick={open} type="button">
          {action}<ArrowUpRight size={15} aria-hidden="true" />
        </button>
      </div>
      {message ? <p className={styles.message}>{message}</p> : null}
    </section>
  );
}
