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
  const [activeSingleBatch, setActiveSingleBatch] = useState<TaskBatchResponse | null>(null);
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

  const openBatch = useCallback(async (batchId: string) => {
    const version = ++navigation.current;
    setErrorMessage(null);
    const response = await readBatch(batchId);
    if (version !== navigation.current) return;
    setActiveBatch(response);
    setIsWorkspaceOpen(true);
    const url = new URL(window.location.href);
    url.searchParams.set("batch", batchId);
    window.history.replaceState(null, "", url);
  }, [readBatch]);

  useEffect(() => {
    let cancelled = false;
    let timer: number | undefined;
    const batchId = new URL(window.location.href).searchParams.get("batch");
    let initial = navigation.current;
    const restore = async (remaining: number) => {
      try {
        await refreshList();
        if (cancelled || initial !== navigation.current || !batchId) return;
        const request = openBatch(batchId);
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
  }, [openBatch, refreshList]);

  useBatchPolling({
    batch: activeBatch, single: activeSingleBatch, activeCount: activeTaskCount,
    setBatch: setActiveBatch, setSingle: setActiveSingleBatch,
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
      setActiveSingleBatch(response);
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

  const runItemAction = async (kind: "cancel" | "retry", taskId: string) => {
    if (!activeBatch) return;
    if (busyTaskIds.has(taskId)) return;
    setBusyTaskIds((current) => new Set(current).add(taskId));
    setErrorMessage(null);
    try {
      if (kind === "cancel") await apiClient.cancelTask(taskId, activeBatch.batch_id);
      else await apiClient.retryTask(taskId, activeBatch.batch_id);
      const id = activeBatch.batch_id;
      await inFlight.current.get(id)?.catch(() => undefined);
      const [updated] = await Promise.all([readBatch(id), refreshList(true)]);
      setActiveBatch((last) => last?.batch_id === id ? updated : last);
      setActiveSingleBatch((last) => last?.batch_id === id ? updated : last);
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
    activeBatch, activeSingleBatch, activeTaskCount, activeVideoIds, activeRecordKeys, busyTaskIds, errorMessage, isDialogOpen, isSubmitting,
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
    clearActiveSingleBatch: () => setActiveSingleBatch(null),
    cancelTask: (taskId: string) => runItemAction("cancel", taskId),
    retryTask: (taskId: string) => runItemAction("retry", taskId)
  };
}
