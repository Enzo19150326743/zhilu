"use client";

import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import { apiClient } from "@/lib/api";
import { getSummaryMetaFromDetail } from "@/lib/workbench-detail";
import type {
  DemoDetail, ParseResponse, ProcessingTaskItem, SummaryGenerationMeta
} from "@/lib/types";

interface TaskResultSyncOptions {
  task: ProcessingTaskItem | null;
  activeSourceUrl: string | null;
  setDetail: Dispatch<SetStateAction<DemoDetail | ParseResponse | null>>;
  setSummaryGenerationMeta: (value: SummaryGenerationMeta | null) => void;
  setErrorMessage: (message: string | null) => void;
}

export function useTaskResultSync({
  task, activeSourceUrl, setDetail, setSummaryGenerationMeta,
  setErrorMessage
}: TaskResultSyncOptions) {
  const activeSourceUrlRef = useRef(activeSourceUrl);
  useEffect(() => {
    activeSourceUrlRef.current = activeSourceUrl;
  }, [activeSourceUrl]);

  useEffect(() => {
    const videoId = task?.video_id;
    if (!videoId || !activeSourceUrl) return;
    let cancelled = false;
    const isRelevant = () => !cancelled && activeSourceUrlRef.current === activeSourceUrl;

    let timer: number | undefined;
    const load = async (remaining: number) => {
      try {
        const response = await apiClient.getLibraryDetail(videoId, task?.record_key);
        if (!isRelevant() || response.source_url !== activeSourceUrl) return;
        // 后台只更新仍在阅读的对象；详情导航始终由用户操作负责。
        setDetail((current) => {
          if (!current || !("source_url" in current) || current.source_url !== activeSourceUrl) return current;
          const previous = current.note_draft;
          return previous?.updated_at && previous.updated_at >= (response.note_draft?.updated_at ?? "")
            ? { ...response, note_draft: previous } : response;
        });
        setSummaryGenerationMeta(getSummaryMetaFromDetail(response));
        if (task?.status === "succeeded") {
          setErrorMessage(null);
        }
      } catch (error) {
        if (isRelevant() && task?.status === "succeeded") {
          if (remaining > 0) {
            timer = window.setTimeout(() => void load(remaining - 1), 2000);
            return;
          }
          setErrorMessage(error instanceof Error ? error.message : "任务已完成，但结果暂时无法打开。");
        }
      }
    };
    void load(2);
    return () => {
      cancelled = true;
      if (timer) window.clearTimeout(timer);
    };
  }, [
    task?.task_id, task?.video_id, task?.stage === "summarize", task?.status, task?.record_key,
    activeSourceUrl, setDetail, setSummaryGenerationMeta, setErrorMessage
  ]);
}
