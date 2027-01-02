import type { TranscriptionStatus } from "@/lib/task-display";
import {
  BrainCircuit,
  Check,
  FileDown,
  FileText,
  GitFork,
  Loader2,
  MessageSquareText,
  ScrollText
} from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { repairDraftIds, resolveDraftMatch } from "@/lib/draft-identity";
import { useTranscriptNoteWorkflow } from "@/hooks/use-transcript-note-workflow";
import { downloadTextFile, getTextSourceSlug, sanitizeFilename } from "@/lib/transcript-workbench";
import type {
  LibraryMatch,
  MindmapMeta,
  NoteDraft,
  SummaryDisplayState,
  SummaryGenerationMeta,
  TranscriptPayload,
  VideoSummary
} from "@/lib/types";
import { MindmapTab } from "./MindmapTab";
import { QaTab } from "./QaTab";
import { SummaryTab } from "./SummaryTab";
import { TranscriptTab } from "./TranscriptTab";

type TabKey = "summary" | "mindmap" | "qa" | "transcript";

interface AiTabsProps {
  activeTab: TabKey;
  searchHit?: LibraryMatch;
  onBackToSearch: () => void;
  canSummarize: boolean;
  canTranscribe: boolean;
  hasTranscript: boolean;
  isSummarizing: boolean;
  transcriptionStatus: TranscriptionStatus;
  mediaType?: string | null;
  mindmapMarkdown: string | null;
  mindmapMeta?: MindmapMeta | null;
  noteDraft?: NoteDraft | null;
  summary: VideoSummary | null;
  summaryDisplayState: SummaryDisplayState;
  summaryErrorMessage: string | null;
  summaryGenerationMeta: SummaryGenerationMeta | null;
  transcribeErrorMessage: string | null;
  transcript: TranscriptPayload | null;
  textSourceType?: string | null;
  sourceUrl?: string | null;
  videoAuthor?: string | null;
  videoTitle?: string | null;
  onChangeTab: (tab: TabKey) => void;
  onQaComplete?: () => void;
  onSaveNoteDraft: (sourceUrl: string, noteDraft: NoteDraft) => Promise<NoteDraft>;
  onSummarize: () => void;
  onTranscribe: () => void;
}

const tabs: Array<{
  key: TabKey;
  label: string;
  icon: typeof BrainCircuit;
}> = [
  { key: "summary", label: "总结", icon: BrainCircuit },
  { key: "mindmap", label: "思维导图", icon: GitFork },
  { key: "qa", label: "内容问答", icon: MessageSquareText },
  { key: "transcript", label: "内容文本", icon: ScrollText }
];

const exportButton = "ink-block inline-flex h-10 min-w-0 items-center justify-center gap-1 whitespace-nowrap rounded-[2px] bg-[var(--accent)] px-1 text-xs font-bold text-white hover:bg-[var(--accent-deep)] disabled:cursor-not-allowed disabled:bg-[var(--paper-deep)] disabled:text-[var(--muted-strong)] sm:gap-1.5 sm:px-2 sm:text-[13px] [&>svg]:shrink-0";

function TextExport({ transcript, textSourceType, videoTitle }: Pick<AiTabsProps, "transcript" | "textSourceType" | "videoTitle">) {
  const [downloaded, setDownloaded] = useState(false);
  useEffect(() => {
    if (!downloaded) return;
    const timer = window.setTimeout(() => setDownloaded(false), 1800);
    return () => window.clearTimeout(timer);
  }, [downloaded]);

  const text = transcript?.plain_text;
  const label = !text ? "导出转写全文"
    : textSourceType === "shownotes" ? "导出公开笔记"
    : textSourceType === "curated_excerpt" ? "导出精选摘录"
    : textSourceType === "subtitle" ? "导出字幕全文"
    : "导出转写全文";
  const onDownload = () => {
    if (!text) return;
    const base = sanitizeFilename(videoTitle ?? "zhilu-content-text");
    downloadTextFile(`${base}-${getTextSourceSlug(textSourceType)}.txt`, text, "text/plain;charset=utf-8");
    setDownloaded(true);
  };
  const Icon = downloaded ? Check : FileText;

  return (
    <button
      className={exportButton}
      disabled={!text}
      title={text ? `${label} (.txt)` : "全文生成后即可导出"}
      type="button"
      onClick={onDownload}
    >
      <Icon className="hidden h-4 w-4 min-[400px]:block" aria-hidden="true" />
      <span aria-live="polite">{downloaded ? "已发起下载" : label}</span>
      <span className="mono text-[11px] font-medium">.txt</span>
    </button>
  );
}

export function AiTabs({
  activeTab,
  searchHit,
  onBackToSearch,
  canSummarize,
  canTranscribe,
  hasTranscript,
  isSummarizing,
  transcriptionStatus,
  mediaType,
  mindmapMarkdown,
  mindmapMeta,
  noteDraft,
  summary,
  summaryDisplayState,
  summaryErrorMessage,
  summaryGenerationMeta,
  transcribeErrorMessage,
  transcript,
  textSourceType,
  sourceUrl,
  videoAuthor,
  videoTitle,
  onChangeTab,
  onQaComplete,
  onSaveNoteDraft,
  onSummarize,
  onTranscribe
}: AiTabsProps) {
  const visibleSummary = summaryDisplayState === "empty" ? null : summary;
  const [pointQuestion, setPointQuestion] = useState<string | null>(null);
  const repairedDraft = useMemo(() => repairDraftIds(noteDraft), [noteDraft]);
  const locatedHit = useMemo(
    () => resolveDraftMatch(searchHit, noteDraft, repairedDraft),
    [searchHit, noteDraft, repairedDraft]
  );
  const noteWorkflow = useTranscriptNoteWorkflow({
    noteDraft: repairedDraft,
    sourceUrl,
    summary,
    textSourceType,
    onSaveNoteDraft
  });

  const handleAskPoint = (point: string) => {
    setPointQuestion(
      `关于这条观点：“${point}”\n依据是什么？适用于什么情况？请区分作者表达与 AI 推导。`
    );
    onChangeTab("qa");
  };

  return (
    <section className="min-w-0 rounded-[2px] border-2 border-[var(--line-ink)] bg-[var(--paper-raised)] p-4 sm:p-7">
      <div className="sticky top-[4.75rem] z-20 -mx-4 -mt-4 flex flex-col gap-2 border-b-2 border-[var(--line-ink)] bg-[var(--paper)] px-3 pb-3 pt-3 sm:-mx-7 sm:-mt-7 sm:px-7 sm:pt-5 lg:flex-row lg:items-center lg:justify-between">
        <div
          aria-label="知识稿内容视图"
          className="flex min-w-0 justify-between gap-0.5 sm:justify-start sm:gap-2"
          role="tablist"
        >
        {tabs.map((tab, tabIndex) => {
          const Icon = tab.icon;
          const isActive = activeTab === tab.key;

          return (
            <button
              aria-selected={isActive}
              className={`group inline-flex min-h-10 shrink-0 items-center justify-center whitespace-nowrap border-2 px-1 py-2 text-xs transition-colors duration-150 min-[375px]:text-sm sm:px-3 ${
                isActive
                  ? "border-[var(--ink)] bg-[var(--ink)] font-bold text-[var(--paper-raised)]"
                  : "border-transparent font-medium text-[var(--muted-strong)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]"
              }`}
              key={tab.key}
              role="tab"
              tabIndex={isActive ? 0 : -1}
              type="button"
              onClick={() => onChangeTab(tab.key)}
              onKeyDown={(event) => {
                if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") {
                  return;
                }

                event.preventDefault();
                const direction = event.key === "ArrowRight" ? 1 : -1;
                const nextIndex = (tabIndex + direction + tabs.length) % tabs.length;
                onChangeTab(tabs[nextIndex].key);
                const tabButtons = event.currentTarget.parentElement?.querySelectorAll<HTMLButtonElement>(
                  '[role="tab"]'
                );
                tabButtons?.[nextIndex]?.focus();
              }}
            >
              <span className="inline-flex items-center gap-2">
                <Icon className="hidden h-4 w-4 sm:block" aria-hidden="true" />
                {tab.label}
              </span>
            </button>
          );
        })}
        </div>
        <div
          aria-label="导出内容"
          className="grid grid-cols-2 gap-2 sm:w-[22rem] sm:gap-3 sm:self-start lg:shrink-0 lg:self-center"
          role="group"
        >
          <TextExport
            transcript={hasTranscript ? transcript : null}
            textSourceType={textSourceType}
            videoTitle={videoTitle}
          />
          <button
            className={exportButton}
            aria-label={noteWorkflow.isExportingNote ? "导出中" : "导出知识稿"}
            disabled={!sourceUrl || noteWorkflow.isExportingNote}
            type="button"
            onClick={() => void noteWorkflow.handleExportObsidianNote()}
          >
            {noteWorkflow.isExportingNote ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : (
              <FileDown className="hidden h-4 w-4 min-[400px]:block" aria-hidden="true" />
            )}
            {noteWorkflow.isExportingNote ? "导出中" : "导出知识稿"}
            <span className="mono text-[11px] font-medium" aria-hidden="true">.md</span>
          </button>
        </div>
      </div>

      {noteWorkflow.draftMessage || noteWorkflow.draftErrorMessage ? (
        <div
          className={`mt-4 rounded-md px-3 py-2 text-sm ${
            noteWorkflow.draftErrorMessage
              ? "bg-[#f7ead9] text-[#7a4a1f]"
              : "bg-[#e9f2ea] text-[#2f5d3a]"
          }`}
        >
          {noteWorkflow.draftErrorMessage ?? noteWorkflow.draftMessage}
        </div>
      ) : null}

      <div
        aria-label={`${tabs.find((tab) => tab.key === activeTab)?.label ?? "知识稿"}内容`}
        className="mt-5 min-w-0"
        role="tabpanel"
      >
        {activeTab === "summary" ? (
          <SummaryTab
            canSummarize={canSummarize}
            canTranscribe={canTranscribe}
            hasTranscript={hasTranscript}
            isSummarizing={isSummarizing}
            transcriptionStatus={transcriptionStatus}
            mediaType={mediaType}
            summary={summary}
            summaryDisplayState={summaryDisplayState}
            summaryErrorMessage={summaryErrorMessage}
            summaryGenerationMeta={summaryGenerationMeta}
            transcribeErrorMessage={transcribeErrorMessage}
            textSourceType={textSourceType}
            transcript={transcript}
            onAskPoint={handleAskPoint}
            onSummarize={onSummarize}
            onTranscribe={onTranscribe}
          />
        ) : null}
        {activeTab === "mindmap" ? (
          <MindmapTab
            canTranscribe={canTranscribe}
            hasTranscript={hasTranscript}
            transcriptionStatus={transcriptionStatus}
            mindmapMarkdown={mindmapMarkdown}
            mindmapMeta={mindmapMeta}
            summaryDisplayState={summaryDisplayState}
            textSourceType={textSourceType}
            transcribeErrorMessage={transcribeErrorMessage}
            onTranscribe={onTranscribe}
          />
        ) : null}
        {activeTab === "qa" ? (
          <QaTab
            canTranscribe={canTranscribe}
            hasTranscript={hasTranscript}
            transcriptionStatus={transcriptionStatus}
            mediaType={mediaType}
            sourceUrl={sourceUrl}
            summary={visibleSummary}
            transcribeErrorMessage={transcribeErrorMessage}
            textSourceType={textSourceType}
            transcript={transcript}
            videoAuthor={videoAuthor}
            videoTitle={videoTitle}
            contextualQuestion={pointQuestion}
            onQaComplete={onQaComplete}
            onTranscribe={onTranscribe}
          />
        ) : null}
        {activeTab === "transcript" ? (
          <TranscriptTab
            searchHit={locatedHit}
            onBackToSearch={onBackToSearch}
            canTranscribe={canTranscribe}
            hasTranscript={hasTranscript}
            transcriptionStatus={transcriptionStatus}
            mediaType={mediaType}
            noteWorkflow={noteWorkflow}
            sourceUrl={sourceUrl}
            transcribeErrorMessage={transcribeErrorMessage}
            textSourceType={textSourceType}
            transcript={transcript}
            onTranscribe={onTranscribe}
          />
        ) : null}
      </div>
    </section>
  );
}
