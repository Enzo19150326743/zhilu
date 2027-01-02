"use client";

import { useEffect, type Dispatch, type SetStateAction } from "react";
import type { TaskBatchResponse } from "@/lib/types";

export const TASK_POLL_INTERVAL_MS = 2000;
type SetBatch = Dispatch<SetStateAction<TaskBatchResponse | null>>;

interface BatchPollingOptions {
  batch: TaskBatchResponse | null;
  submitted: TaskBatchResponse | null;
  activeCount: number;
  setBatch: SetBatch;
  setSubmitted: SetBatch;
  refreshList: () => Promise<void>;
  readBatch: (id: string) => Promise<TaskBatchResponse>;
  setErrorMessage: Dispatch<SetStateAction<string | null>>;
}

export const TASK_POLL_ERROR = "任务状态刷新失败，正在等待重连。";

export function useBatchPolling({
  batch, submitted, activeCount, setBatch, setSubmitted, readBatch, refreshList, setErrorMessage
}: BatchPollingOptions) {
  const batchId = batch?.stats.active ? batch.batch_id : null;
  const submittedId = submitted?.stats.active ? submitted.batch_id : null;
  // 列表可能先于详情返回。只要还在跟踪具体批次，计数归零不能取消同轮终态。
  const active = !batchId && !submittedId && activeCount > 0;
  useEffect(() => {
    const ids = new Set([batchId, submittedId].filter((id): id is string => !!id));
    let cancelled = false;
    let timer: number | undefined;
    let running = false;
    const poll = async () => {
      if (cancelled || running) return;
      running = true;
      const jobs = [refreshList()];
      for (const id of ids) {
        jobs.push(readBatch(id).then((next) => {
          if (cancelled) return;
          const apply = (current: TaskBatchResponse | null) =>
            current?.batch_id === id && JSON.stringify(current) !== JSON.stringify(next)
              ? next : current;
          setBatch(apply);
          setSubmitted(apply);
        }));
      }
      const settled = await Promise.allSettled(jobs);
      running = false;
      if (cancelled) return;
      const failed = settled.some((job) => job.status === "rejected");
      setErrorMessage((last) => failed ? TASK_POLL_ERROR : last === TASK_POLL_ERROR ? null : last);
      if (failed || active || ids.size) timer = window.setTimeout(poll, TASK_POLL_INTERVAL_MS);
    };
    const resume = () => {
      if (document.visibilityState !== "visible") return;
      if (timer) window.clearTimeout(timer);
      void poll();
    };
    if (active || ids.size) timer = window.setTimeout(poll, TASK_POLL_INTERVAL_MS);
    document.addEventListener("visibilitychange", resume);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", resume);
    };
  }, [batchId, submittedId, active, setBatch, setSubmitted, readBatch, refreshList, setErrorMessage]);
}
