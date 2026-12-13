"use client";

import { useEffect, useRef } from "react";
import { apiClient } from "@/lib/api";
import {
  LIBRARY_PROCESSING_TIMEOUT_MS, type LibraryProcessingWorkflow
} from "@/lib/library-processing";
import { getTextSourceType } from "@/lib/media";
import { pollForRecoveredValue } from "@/lib/transcribe-recovery";
import type { ParseResponse } from "@/lib/types";

interface ProcessingRecoveryOptions {
  isHydrated: boolean;
  restoredWorkflows: LibraryProcessingWorkflow[];
  finishProcessingWorkflow: (videoId: string) => void;
  refreshLibraryItems: () => Promise<void>;
  runSummaryForDetail: (detail: ParseResponse) => Promise<void>;
}

function hasPersistedSummary(detail: ParseResponse): boolean {
  return Boolean(
    detail.video.has_transcript &&
    getTextSourceType(detail.video) !== "shownotes" &&
    (detail.library_summary_status === "ai_generated" ||
      detail.library_summary_status === "local_fallback")
  );
}

export function useProcessingRecovery({
  isHydrated, restoredWorkflows, finishProcessingWorkflow,
  refreshLibraryItems, runSummaryForDetail
}: ProcessingRecoveryOptions) {
  const mountedRef = useRef(true);
  const recoveredVideoIdsRef = useRef(new Set<string>());
  const runSummaryRef = useRef(runSummaryForDetail);
  useEffect(() => { runSummaryRef.current = runSummaryForDetail; }, [runSummaryForDetail]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  useEffect(() => {
    if (!isHydrated) return;
    for (const workflow of restoredWorkflows) {
      const identity = workflow.recordKey ?? workflow.videoId;
      if (recoveredVideoIdsRef.current.has(identity)) continue;
      recoveredVideoIdsRef.current.add(identity);
      const remainingTimeoutMs = Math.max(
        0, LIBRARY_PROCESSING_TIMEOUT_MS - (Date.now() - workflow.startedAt)
      );
      if (remainingTimeoutMs === 0) {
        finishProcessingWorkflow(identity);
        continue;
      }
      void (async () => {
        const recoveredDetail = await pollForRecoveredValue({
          fetchValue: () => apiClient.getLibraryDetail(workflow.videoId, workflow.recordKey),
          intervalMs: 5000,
          isRecovered: (detail) => hasPersistedSummary(detail) || Boolean(
            detail.video.has_transcript && getTextSourceType(detail.video) !== "shownotes" &&
            detail.transcript?.plain_text.trim()
          ),
          timeoutMs: remainingTimeoutMs
        });
        if (!mountedRef.current) return;
        if (!recoveredDetail) {
          finishProcessingWorkflow(identity);
          return;
        }
        if (workflow.phase !== "transcribing" || recoveredDetail.source_url !== workflow.sourceUrl ||
            hasPersistedSummary(recoveredDetail)) {
          await refreshLibraryItems();
          finishProcessingWorkflow(identity);
          return;
        }
        await runSummaryRef.current(recoveredDetail);
      })();
    }
  }, [isHydrated, restoredWorkflows, finishProcessingWorkflow, refreshLibraryItems]);
}
