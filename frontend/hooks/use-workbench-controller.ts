"use client";

import { useEffect, useRef, useState } from "react";
import { useDemoLibrary } from "@/hooks/use-demo-library";
import { useLibraryProcessingWorkflows } from "@/hooks/use-library-processing-workflows";
import { useLibrarySearch } from "@/hooks/use-library-search";
import { useLibraryWorkspace } from "@/hooks/use-library-workspace";
import { useSummaryWorkflow } from "@/hooks/use-summary-workflow";
import { useTaskWorkspace } from "@/hooks/use-task-workspace";
import { TASK_POLL_ERROR } from "@/hooks/use-batch-polling";
import { useTranscribeWorkflow } from "@/hooks/use-transcribe-workflow";
import { apiClient } from "@/lib/api";
import { getMediaType, getTextSourceType } from "@/lib/media";
import { parseBatchInput } from "@/lib/batch-input";
import { isWaiting, taskLabel } from "@/lib/task-display";
import { getLatestTaskForDetail, getSummaryMetaFromDetail, isParseResponse } from "@/lib/workbench-detail";
import type {
  AppStatus,
  DemoDetail,
  LibraryItem,
  LibraryMatch,
  NoteDraft,
  ParseResponse,
  SummaryDisplayState
} from "@/lib/types";

import { useProcessingRecovery } from "@/hooks/use-processing-recovery";
import { useTaskResultSync } from "@/hooks/use-task-result-sync";

type TabKey = "summary" | "mindmap" | "qa" | "transcript";

export function useWorkbenchController() {
  const taskWorkspace = useTaskWorkspace();
  const { demos, isReady: areDemosReady } = useDemoLibrary();
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const {
    beginProcessingWorkflow,
    markSummarizing,
    clearProcessingWorkflows,
    finishProcessingWorkflow,
    isHydrated: isProcessingWorkflowHydrated,
    processingVideoIds,
    restoredWorkflows
  } = useLibraryProcessingWorkflows();
  const {
    actionError: libraryActionError,
    canLoadMore: canLoadMoreLibraryItems,
    cancelPendingAction: cancelPendingLibraryAction,
    confirmPendingAction: confirmPendingLibraryAction,
    copiedVideoId: copiedLibraryVideoId,
    copySourceUrl: handleCopyLibrarySourceUrl,
    deletingVideoId: deletingLibraryVideoId,
    filter: libraryFilter,
    isClearing: isClearingLibrary,
    isLoading: isLibraryLoading,
    isRefreshing: isRefreshingLibrary,
    items: libraryItems,
    loadMore: handleLoadMoreLibraryItems,
    pendingAction: pendingLibraryAction,
    refresh: refreshLibraryItems,
    refreshManually: handleRefreshLibraryItems,
    requestClear: handleClearLibraryItems,
    requestDelete: handleDeleteLibraryItem,
    resetInteractionState: resetLibraryInteractionState,
    setFilter: setLibraryFilter,
    stats: libraryStats
  } = useLibraryWorkspace({ onError: setErrorMessage });
  const search = useLibrarySearch();
  const [origin, setOrigin] = useState<{ url: string; hit: LibraryMatch } | null>(null);
  const [activeDemoId, setActiveDemoId] = useState<string | null>(null);
  const [loadingDemoId, setLoadingDemoId] = useState<string | null>(null);
  const [loadingLibraryVideoId, setLoadingLibraryVideoId] = useState<string | null>(
    null
  );
  const [detail, setDetail] = useState<DemoDetail | ParseResponse | null>(null);
  const [url, setUrl] = useState("");
  const [status, setStatus] = useState<AppStatus>("idle");
  const [activeTab, setActiveTab] = useState<TabKey>("summary");
  const [hiddenTaskIds, setHiddenTaskIds] = useState<Set<string>>(
    () => new Set()
  );
  const navigationVersion = useRef(0);
  const activeSourceUrlRef = useRef<string | null>(null);
  const submissionInFlightRef = useRef(false);

  const activeDetail =
    detail && (status === "parsed" || status === "loading") ? detail : null;
  const activeLibraryVideoId =
    activeDetail && isParseResponse(activeDetail)
      ? activeDetail.record_key ?? activeDetail.video.video_id
      : null;
  const activeSourceUrl =
    activeDetail && isParseResponse(activeDetail) ? activeDetail.source_url : null;
  const { submittedBatch } = taskWorkspace;
  const activeSingleTask = submittedBatch?.stats.total === 1 ? submittedBatch.items[0] : null;
  const [workbenchSubmissionId, setWorkbenchSubmissionId] = useState<string | null>(null);
  const isSubmitting = taskWorkspace.isSubmitting;
  const activeVideoIdsKey = [
    ...taskWorkspace.activeVideoIds, ...taskWorkspace.activeRecordKeys,
    ...(submittedBatch?.items.map((task) => task.task_id + task.status) ?? []),
    ...(taskWorkspace.activeBatch?.items.map((task) => task.task_id + task.status) ?? [])
  ].join("|");
  const observedActiveVideoIdsRef = useRef(activeVideoIdsKey);
  useEffect(() => {
    if (observedActiveVideoIdsRef.current === activeVideoIdsKey) return;
    observedActiveVideoIdsRef.current = activeVideoIdsKey;
    void refreshLibraryItems();
  }, [activeVideoIdsKey, refreshLibraryItems]);
  useEffect(() => {
    activeSourceUrlRef.current = activeSourceUrl;
  }, [activeSourceUrl]);

  const isTaskSourceActive = (sourceUrl: string): boolean =>
    activeSourceUrlRef.current === sourceUrl;
  const {
    activeSummaryTask,
    runSummaryForDetail,
    setSummaryErrorMessage,
    setSummaryGenerationMeta,
    summaryErrorMessage,
    summaryGenerationMeta,
    summaryTasks
  } = useSummaryWorkflow({
    activeSourceUrl,
    isTaskSourceActive,
    markSummarizing,
    onProcessingFinished: finishProcessingWorkflow,
    refreshLibraryItems,
    setActiveTab,
    setDetail
  });
  const {
    activeTranscribeTask,
    handleConfirmTranscribeSettings,
    handleTranscribeRequest,
    setIsTranscribeSettingsOpen,
    setPendingTranscribeSettings,
    transcribeSettingsDialogState,
    transcribeTasks
  } = useTranscribeWorkflow({
    activeDetail,
    activeSourceUrl,
    beginProcessingWorkflow,
    finishProcessingWorkflow,
    isActiveSourceUrl: (sourceUrl) =>
      activeSourceUrlRef.current === sourceUrl,
    refreshLibraryItems,
    runSummaryForDetail,
    setActiveTab,
    setDetail,
    setErrorMessage,
    setSummaryErrorMessage,
    setSummaryGenerationMeta
  });
  useProcessingRecovery({
    isHydrated: isProcessingWorkflowHydrated,
    restoredWorkflows,
    finishProcessingWorkflow,
    refreshLibraryItems,
    runSummaryForDetail
  });
  const {
    asrStatus,
    isOpen: isTranscribeSettingsOpen,
    pendingTranscribeSettings
  } = transcribeSettingsDialogState;
  useEffect(() => {
    if (!activeSingleTask) return;
    if (activeSourceUrlRef.current !== activeSingleTask.source_url) return;
    if (activeSingleTask.status === "failed") {
      setErrorMessage(activeSingleTask.error_message ?? "这条内容提炼失败，可以在任务中重试。");
    } else if (activeSingleTask.status === "cancelled") {
      setErrorMessage("这条内容的提炼任务已取消，已完成的结果仍会保留。");
    }
  }, [activeSingleTask?.updated_at, activeSingleTask?.task_id, activeSingleTask?.status,
      activeSingleTask?.source_url, activeSingleTask?.error_message, refreshLibraryItems]);
  const activePersistentDetailTask = getLatestTaskForDetail(activeDetail, [
    ...(submittedBatch?.items ?? []),
    ...(taskWorkspace.activeBatch?.items ?? [])
  ]);
  useTaskResultSync({
    task: status === "parsed" ? activePersistentDetailTask : null,
    activeSourceUrl,
    setDetail,
    setSummaryGenerationMeta,
    setErrorMessage
  });
  const isPersistentDetailTaskActive = Boolean(
    activePersistentDetailTask &&
      ["queued", "running", "waiting_retry"].includes(activePersistentDetailTask.status)
  );
  const isCurrentDetailSummarizing = Boolean(
    activeSummaryTask?.status === "running" ||
      (isPersistentDetailTaskActive && activePersistentDetailTask?.stage === "summarize")
  );
  const transcriptionStatus = activeTranscribeTask?.status === "running"
    ? { label: "正在转写", waiting: false }
    : isPersistentDetailTaskActive && activePersistentDetailTask && !isCurrentDetailSummarizing
      ? { label: taskLabel(activePersistentDetailTask), waiting: isWaiting(activePersistentDetailTask) }
      : null;
  const activeSummaryErrorMessage =
    activeSummaryTask?.status === "error"
      ? (activeSummaryTask.errorMessage ?? null)
      : activePersistentDetailTask?.status === "failed" &&
          activePersistentDetailTask.stage === "summarize"
        ? (activePersistentDetailTask.error_message ?? "总结生成失败，可以在任务中重试。")
        : summaryErrorMessage;
  const activeTranscribeErrorMessage =
    activeTranscribeTask?.status === "error"
      ? (activeTranscribeTask.errorMessage ?? null)
      : activePersistentDetailTask?.status === "failed"
        ? (activePersistentDetailTask.error_message ?? null)
        : null;
  const hasUsableContentText = Boolean(
    activeDetail?.video.has_transcript &&
      activeDetail?.transcript?.plain_text.trim()
  );
  const activeTextSourceType = activeDetail?.video
    ? getTextSourceType(activeDetail.video)
    : null;
  const canUpgradeShownotesToTranscript = activeTextSourceType === "shownotes";
  const hasFullTranscript = hasUsableContentText && !canUpgradeShownotesToTranscript;
  const canSummarize = hasFullTranscript;
  const canTranscribe = Boolean(
    activeDetail &&
      isParseResponse(activeDetail) &&
      !activeDetail.is_placeholder &&
      !hasFullTranscript &&
      !isCurrentDetailSummarizing &&
      !transcriptionStatus
  );
  const summaryDisplayState: SummaryDisplayState = !activeDetail
    ? "empty"
    : activeDemoId !== null
      ? "demo"
      : isParseResponse(activeDetail)
        ? summaryGenerationMeta && hasFullTranscript
          ? "generated"
          : "empty"
        : "demo";

  const handleAnalyze = async () => {
    const trimmedUrl = url.trim();

    if (!trimmedUrl) {
      setStatus(detail ? "parsed" : "error");
      setErrorMessage("请输入有效的媒体链接，或直接打开一份推荐内容。");
      return;
    }

    if (parseBatchInput(trimmedUrl).urls.length > 1) {
      taskWorkspace.openDialog();
      return;
    }

    if (isSubmitting || submissionInFlightRef.current) {
      return;
    }

    submissionInFlightRef.current = true;
    setErrorMessage(null);

    try {
      const batch = await taskWorkspace.submitSingle(trimmedUrl);
      setWorkbenchSubmissionId(activeDetail ? batch.batch_id : null);
      // 只清空本次已提交的内容，保留请求期间用户填写的下一条链接。
      setUrl((currentUrl) => currentUrl.trim() === trimmedUrl ? "" : currentUrl);
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "提炼任务提交失败，请稍后重试。"
      );
    } finally {
      submissionInFlightRef.current = false;
    }
  };

  const handleLoadDemo = async (demoId: string) => {
    const version = ++navigationVersion.current;
    setStatus("loading");
    setErrorMessage(null);
    setSummaryErrorMessage(null);
    setSummaryGenerationMeta(null);
    setLoadingDemoId(demoId);
    setLoadingLibraryVideoId(null);

    try {
      const response = await apiClient.getDemoDetail(demoId);
      if (version !== navigationVersion.current) return;
      setDetail(response);
      setActiveDemoId(demoId);
    } catch (error) {
      if (version !== navigationVersion.current) return;
      setStatus(detail ? "parsed" : "error");
      setErrorMessage(
        error instanceof Error ? error.message : "展示内容打开失败，请稍后重试。"
      );
      return;
    } finally {
      if (version === navigationVersion.current) setLoadingDemoId(null);
    }

    setStatus("parsed");
    setActiveTab("summary");
    window.scrollTo({ behavior: "auto", left: 0, top: 0 });
  };

  const handleGoHome = () => {
    if (origin && search.search) search.submit();
    setOrigin(null);
    navigationVersion.current++;
    setWorkbenchSubmissionId(null);
    setDetail(null);
    setActiveDemoId(null);
    setLoadingDemoId(null);
    setLoadingLibraryVideoId(null);
    resetLibraryInteractionState();
    setUrl("");
    setErrorMessage(null);
    setSummaryErrorMessage(null);
    setSummaryGenerationMeta(null);
    setActiveTab("summary");
    setStatus("idle");
    window.scrollTo({ behavior: "auto", left: 0, top: 0 });
  };

  const openRecord = async (videoId: string, recordKey?: string | null, hit?: LibraryMatch) => {
    const version = ++navigationVersion.current;
    setStatus("loading");
    setErrorMessage(null);
    setSummaryErrorMessage(null);
    setLoadingDemoId(null);
    setLoadingLibraryVideoId(recordKey ?? videoId);
    try {
      const response = await apiClient.getLibraryDetail(videoId, recordKey);
      if (version !== navigationVersion.current) return;
      if (recordKey && recordKey !== response.record_key) throw new Error("档案标识不匹配，请刷新列表。");
      setDetail(response);
      setWorkbenchSubmissionId(null);
      setActiveDemoId(null);
      setUrl(response.source_url);
      setSummaryGenerationMeta(getSummaryMetaFromDetail(response));
      setOrigin(hit ? { url: response.source_url, hit } : null);
      setActiveTab(hit && hit.kind !== "title" && hit.kind !== "author" ? "transcript" : "summary");
      setStatus("parsed");
      window.scrollTo({ behavior: "auto", left: 0, top: 0 });
    } catch (error) {
      if (version !== navigationVersion.current) return;
      setStatus(detail ? "parsed" : "error");
      setErrorMessage(error instanceof Error ? error.message : "历史记录打开失败，请稍后重试。");
    } finally {
      if (version === navigationVersion.current) setLoadingLibraryVideoId(null);
    }
  };

  const handleOpenLibraryItem = (item: LibraryItem, hit?: LibraryMatch) =>
    openRecord(item.video_id, item.record_key, hit);

  const handleOpenTaskResult = (videoId: string, recordKey?: string | null) => {
    taskWorkspace.closeWorkspace();
    return openRecord(videoId, recordKey);
  };

  const handleConfirmLibraryAction = async () => {
    const confirmedAction = await confirmPendingLibraryAction();
    if (!confirmedAction) {
      return;
    }
    if (confirmedAction.kind === "clear") {
      clearProcessingWorkflows();
      if (activeLibraryVideoId !== null) {
        handleGoHome();
      }
      return;
    }

    finishProcessingWorkflow(confirmedAction.videoId);
    if (confirmedAction.videoId === activeLibraryVideoId) {
      handleGoHome();
    }
  };

  const handleSummarize = async () => {
    if (!activeDetail) {
      setSummaryErrorMessage("当前没有可用于总结的内容文本。");
      return;
    }

    await runSummaryForDetail(activeDetail);
  };

  const handleSaveNoteDraft = async (
    sourceUrl: string,
    noteDraft: NoteDraft
  ): Promise<NoteDraft> => {
    const response = await apiClient.updateNoteDraft({
      highlights: noteDraft.highlights,
      source_url: sourceUrl
    });
    const confirmed = response.note_draft?.highlights;
    if (!Array.isArray(confirmed) || confirmed.length !== noteDraft.highlights.length ||
        confirmed.some((entry, index) => entry.id !== noteDraft.highlights[index].id)) {
      throw new Error("服务返回的整理条目与本次保存不一致，请重试。");
    }

    setDetail((currentDetail) => {
      if (
        !currentDetail ||
        !isParseResponse(currentDetail) ||
        currentDetail.source_url !== sourceUrl
      ) {
        return currentDetail;
      }

      return {
        ...currentDetail,
        note_draft: response.note_draft
      };
    });
    void refreshLibraryItems();
    return response.note_draft;
  };

  const handleDismissWorkbenchTask = (taskId: string) => {
    setHiddenTaskIds((currentIds) => {
      const nextIds = new Set(currentIds);
      nextIds.add(taskId);
      return nextIds;
    });
  };

  const visibleTasks = [...summaryTasks, ...transcribeTasks]
    .filter((task) => !hiddenTaskIds.has(task.id))
    .sort((leftTask, rightTask) => rightTask.startedAt - leftTask.startedAt);
  const isLibraryActionBusy = Boolean(
    isClearingLibrary || deletingLibraryVideoId
  );
  const pendingLibraryActionTitle =
    pendingLibraryAction?.kind === "delete"
      ? "删除档案"
      : "清空全部档案";
  const pendingLibraryActionDescription =
    pendingLibraryAction?.kind === "delete"
      ? "删除这条档案？"
      : "清空全部档案？此操作无法撤销。";
  const libraryViewProps = {
    search,
    activeVideoId: activeLibraryVideoId,
    canLoadMore: canLoadMoreLibraryItems,
    copiedVideoId: copiedLibraryVideoId,
    deletingVideoId: deletingLibraryVideoId,
    disabled: loadingDemoId !== null,
    filter: libraryFilter,
    isClearing: isClearingLibrary,
    isLoading: isLibraryLoading,
    isRefreshing: isRefreshingLibrary,
    items: libraryItems,
    loadingVideoId: loadingLibraryVideoId,
    processingVideoIds: new Set([
      ...processingVideoIds, ...taskWorkspace.activeRecordKeys,
      ...libraryItems.filter((item) => !item.record_key && taskWorkspace.activeVideoIds.includes(item.video_id))
        .map((item) => item.video_id)
    ]),
    stats: libraryStats,
    onChangeFilter: setLibraryFilter,
    onClearAll: handleClearLibraryItems,
    onCopySourceUrl: handleCopyLibrarySourceUrl,
    onDeleteItem: handleDeleteLibraryItem,
    onLoadMore: handleLoadMoreLibraryItems,
    onOpenItem: handleOpenLibraryItem,
    onRefresh: handleRefreshLibraryItems
  };

  const feedback = {
    batch: submittedBatch,
    activeCount: taskWorkspace.activeTaskCount,
    busyTaskIds: taskWorkspace.busyTaskIds,
    reconnecting: taskWorkspace.errorMessage === TASK_POLL_ERROR,
    onOpenBatch: taskWorkspace.openBatch,
    onOpenResult: handleOpenTaskResult,
    onRetry: taskWorkspace.retryTask
  };
  const inputError = errorMessage ?? (feedback.reconnecting || taskWorkspace.isDialogOpen
    ? null : taskWorkspace.errorMessage);
  const homeWorkspaceProps = {
    heroProps: {
      demos,
      errorMessage: inputError,
      feedback,
      isSubmitting,
      loadingDemoId,
      url,
      onAnalyze: handleAnalyze,
      onBatchAdd: taskWorkspace.openDialog,
      onChangeUrl: setUrl,
      onLoadDemo: handleLoadDemo
    },
    libraryProps: libraryViewProps
  };
  const workbenchWorkspaceProps = activeDetail
    ? {
        aiTabsProps: {
          activeTab,
          searchHit: origin?.url === activeSourceUrl ? origin?.hit : undefined,
          onBackToSearch: handleGoHome,
          canSummarize,
          canTranscribe,
          hasTranscript: hasUsableContentText,
          isSummarizing: isCurrentDetailSummarizing,
          transcriptionStatus,
          mediaType: getMediaType(activeDetail.video),
          mindmapMarkdown: activeDetail.mindmap_markdown ?? null,
          mindmapMeta: activeDetail.mindmap_meta ?? null,
          noteDraft: activeDetail.note_draft ?? null,
          sourceUrl: isParseResponse(activeDetail)
            ? activeDetail.source_url
            : activeDetail.video.url,
          summary: activeDetail.summary ?? null,
          summaryDisplayState,
          summaryErrorMessage: activeSummaryErrorMessage,
          summaryGenerationMeta,
          textSourceType: getTextSourceType(activeDetail.video),
          transcribeErrorMessage: activeTranscribeErrorMessage,
          transcript: activeDetail.transcript ?? null,
          videoAuthor: activeDetail.video.author ?? null,
          videoTitle: activeDetail.video.title ?? null,
          onChangeTab: setActiveTab,
          onSaveNoteDraft: handleSaveNoteDraft,
          onSummarize: handleSummarize,
          onTranscribe: handleTranscribeRequest
        },
        detail: activeDetail,
        onBack: handleGoHome,
        urlInputProps: {
          errorMessage: inputError,
          feedback: { ...feedback, batch: submittedBatch?.batch_id === workbenchSubmissionId ? submittedBatch : null },
          isSubmitting,
          value: url,
          onAnalyze: handleAnalyze,
          onBatchAdd: taskWorkspace.openDialog,
          onChange: setUrl
        }
      }
    : null;

  return {
    activeDetail,
    confirmDialogProps: {
      confirmLabel:
        pendingLibraryAction?.kind === "delete" ? "删除" : "清空",
      description: pendingLibraryActionDescription,
      errorMessage: libraryActionError,
      isBusy: isLibraryActionBusy,
      isOpen: pendingLibraryAction !== null,
      title: pendingLibraryActionTitle,
      onClose: cancelPendingLibraryAction,
      onConfirm: handleConfirmLibraryAction
    },
    homeWorkspaceProps,
    taskWorkspaceProps: taskWorkspace.activeBatch
      ? {
          batch: taskWorkspace.activeBatch,
          busyTaskIds: taskWorkspace.busyTaskIds,
          errorMessage: taskWorkspace.errorMessage,
          recentBatches: taskWorkspace.recentBatches,
          onAdd: taskWorkspace.openDialog,
          onBack: taskWorkspace.closeWorkspace,
          onCancel: taskWorkspace.cancelTask,
          onOpenBatch: taskWorkspace.openBatch,
          onOpenResult: handleOpenTaskResult,
          onRetry: taskWorkspace.retryTask
        }
      : null,
    batchDialogProps: {
      errorMessage: taskWorkspace.errorMessage,
      initialValue: url,
      isOpen: taskWorkspace.isDialogOpen,
      isSubmitting: taskWorkspace.isSubmitting,
      correctionAvailable: asrStatus?.correction_available ?? false,
      onClose: taskWorkspace.closeDialog,
      onSubmit: async (...args: Parameters<typeof taskWorkspace.submitBatch>) => {
        await taskWorkspace.submitBatch(...args);
        setUrl("");
      }
    },
    activeTaskCount: taskWorkspace.activeTaskCount,
    isTaskWorkspaceOpen: taskWorkspace.isWorkspaceOpen,
    onTasksClick: () => {
      const firstBatchId = submittedBatch?.batch_id ?? taskWorkspace.recentBatches[0]?.batch_id ?? taskWorkspace.activeBatch?.batch_id;
      if (firstBatchId) void taskWorkspace.openBatch(firstBatchId);
      else taskWorkspace.openDialog();
    },
    isHomeWorkspaceReady: areDemosReady,
    onHomeClick: () => {
      taskWorkspace.closeWorkspace();
      handleGoHome();
    },
    transcribeSettingsDialogProps: {
      asrAvailable: asrStatus?.sensevoice_available ?? false,
      correctionAvailable: asrStatus?.correction_available ?? false,
      isOpen: isTranscribeSettingsOpen,
      isTranscribing: !!transcriptionStatus,
      settings: pendingTranscribeSettings,
      onChange: setPendingTranscribeSettings,
      onClose: () => setIsTranscribeSettingsOpen(false),
      onConfirm: handleConfirmTranscribeSettings
    },
    transcribeTaskToastsProps: {
      tasks: visibleTasks,
      onDismiss: handleDismissWorkbenchTask
    },
    workbenchWorkspaceProps
  };
}
