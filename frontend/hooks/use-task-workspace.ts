"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiClient } from "@/lib/api";
import type { TaskBatchResponse, TaskBatchSummary, TranscribeContextSettings } from "@/lib/types";

import { useBatchPolling } from "@/hooks/use-batch-polling";

function createRequestId(): string {
  return globalThis.crypto?.randomUUID?.() ?? `batch-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

export function useTaskWorkspace() {
  const [isDialogOpen, setIsDialogOpen] = useState(false);
  const [isWorkspaceOpen, setIsWorkspaceOpen] = useState(false);
  const [activeBatch, setActiveBatch] = useState<TaskBatchResponse | null>(null);
  // 最近提交的内容与任务页正在浏览的批次可以不同。
  const [submittedBatch, setSubmittedBatch] = useState<TaskBatchResponse | null>(null);
  const [recentBatches, setRecentBatches] = useState<TaskBatchSummary[]>([]);
  const [activeTaskCount, setActiveTaskCount] = useState(0);
  const [activeVideoIds, setActiveVideoIds] = useState<string[]>([]);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [busyTaskIds, setBusyTaskIds] = useState<Set<string>>(() => new Set());
  const [activeRecordKeys, setActiveRecordKeys] = useState<string[]>([]);
  const inFlight = useRef(new Map<string, Promise<TaskBatchResponse>>());
  const listFlight = useRef<Promise<void> | null>(null);
  const navigation = useRef(0);
  const requestIdRef = useRef(createRequestId());
  const listRequestVersionRef = useRef(0);
  const latestActiveId = useRef<string | undefined>(undefined);

  const readBatch = useCallback((id: string) => {
    const existing = inFlight.current.get(id);
    if (existing) return existing;
    const request = apiClient.getTaskBatch(id).finally(() => {
      if (inFlight.current.get(id) === request) inFlight.current.delete(id);
    });
    inFlight.current.set(id, request);
    return request;
  }, []);

  const refreshList = useCallback((fresh = false) => {
    if (!fresh && listFlight.current) return listFlight.current;
    const version = ++listRequestVersionRef.current;
    const request = apiClient.getTaskBatches().then((response) => {
      if (version !== listRequestVersionRef.current) return;
      const batches = response.batches ?? [];
      latestActiveId.current = batches.find((batch) => batch.stats.active > 0)?.batch_id;
      setRecentBatches((last) => JSON.stringify(last) === JSON.stringify(batches) ? last : batches);
      setActiveTaskCount(response.active_task_count ?? 0);
      setActiveVideoIds(response.active_video_ids ?? []);
      setActiveRecordKeys(response.active_record_keys ?? []);
    }).finally(() => {
      if (version === listRequestVersionRef.current) listFlight.current = null;
    });
    listFlight.current = request;
    return request;
  }, []);

  const showBatch = useCallback(async (batchId: string) => {
    const version = ++navigation.current;
    setErrorMessage(null);
    const response = await readBatch(batchId);
    if (version !== navigation.current) return;
    setActiveBatch(response);
    setSubmittedBatch((last) => last?.batch_id === batchId || (!last && response.stats.active) ? response : last);
    setIsWorkspaceOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.set("batch", batchId);
    window.history.replaceState(null, "", url);
  }, [readBatch]);

  const openBatch = async (batchId: string) => {
    try {
      await showBatch(batchId);
    } catch {
      setErrorMessage("暂时无法打开任务，请稍后再试。");
    }
  };

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const batchId = new URL(window.location.href).searchParams.get("batch");
    let initial = navigation.current;
    const restore = async (remaining: number) => {
      try {
        await refreshList();
        if (cancelled || initial !== navigation.current) return;
        if (!batchId) {
          // 刷新首页只恢复仍在运行的任务，不切走用户当前的页面。
          if (latestActiveId.current) {
            const latest = await readBatch(latestActiveId.current);
            if (!cancelled && initial === navigation.current) setSubmittedBatch(latest);
          }
          return;
        }
        const request = showBatch(batchId);
        initial = navigation.current;
        await request;
      } catch {
        if (cancelled || initial !== navigation.current) return;
        if (remaining > 0) {
          timer = window.setTimeout(() => void restore(remaining - 1), 2000);
        } else {
          setErrorMessage("暂时无法恢复任务，请检查连接后刷新。");
        }
      }
    };
    void restore(2);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [showBatch, readBatch, refreshList]);

  useBatchPolling({
    batch: activeBatch, submitted: submittedBatch, activeCount: activeTaskCount,
    setBatch: setActiveBatch, setSubmitted: setSubmittedBatch,
    refreshList, readBatch, setErrorMessage
  });

  const submitBatch = async (
    urls: string[],
    contextSettings: TranscribeContextSettings | null = null
  ) => {
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await apiClient.createTaskBatch({
        client_request_id: requestIdRef.current,
        urls,
        context_settings: contextSettings
      });
      navigation.current++;
      setActiveBatch(response);
      setSubmittedBatch(response);
      setIsDialogOpen(false);
      setIsWorkspaceOpen(true);
      const url = new URL(window.location.href);
      url.searchParams.set("batch", response.batch_id);
      window.history.replaceState(null, "", url);
      requestIdRef.current = createRequestId();
      void refreshList(true).catch(() => undefined);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "批次提交失败，请稍后重试。");
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  };

  const submitSingle = async (
    sourceUrl: string
  ): Promise<TaskBatchResponse> => {
    setIsSubmitting(true);
    setErrorMessage(null);
    try {
      const response = await apiClient.createTaskBatch({
        client_request_id: createRequestId(),
        urls: [sourceUrl],
        context_settings: null
      });
      navigation.current++;
      setSubmittedBatch(response);
      setIsWorkspaceOpen(false);
      void refreshList(true).catch(() => undefined);
      return response;
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "提炼任务提交失败，请稍后重试。"
      );
      throw error;
    } finally {
      setIsSubmitting(false);
    }
  };

  const runItemAction = async (kind: "cancel" | "retry", taskId: string, id = activeBatch?.batch_id) => {
    if (!id) return;
    if (busyTaskIds.has(taskId)) return;
    setBusyTaskIds((current) => new Set(current).add(taskId));
    setErrorMessage(null);
    try {
      if (kind === "cancel") await apiClient.cancelTask(taskId, id);
      else await apiClient.retryTask(taskId, id);
      await inFlight.current.get(id)?.catch(() => undefined);
      void refreshList(true).catch(() => undefined);
      const updated = await readBatch(id);
      setActiveBatch((last) => last?.batch_id === id ? updated : last);
      setSubmittedBatch((last) => last?.batch_id === id ? updated : last);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "任务操作失败，请稍后重试。");
    } finally {
      setBusyTaskIds((current) => {
        const next = new Set(current);
        next.delete(taskId);
        return next;
      });
    }
  };

  return {
    activeBatch, submittedBatch, activeTaskCount, activeVideoIds, activeRecordKeys, busyTaskIds, errorMessage, isDialogOpen, isSubmitting,
    isWorkspaceOpen, recentBatches,
    closeDialog: () => !isSubmitting && setIsDialogOpen(false),
    closeWorkspace: () => {
      navigation.current++;
      setIsWorkspaceOpen(false);
      const url = new URL(window.location.href);
      url.searchParams.delete("batch");
      window.history.replaceState(null, "", url);
    },
    openBatch,
    openDialog: () => { setErrorMessage(null); setIsDialogOpen(true); },
    refreshList,
    submitSingle,
    submitBatch,
    cancelTask: (taskId: string) => runItemAction("cancel", taskId),
    retryTask: (taskId: string, batchId?: string) => runItemAction("retry", taskId, batchId)
  };
}
