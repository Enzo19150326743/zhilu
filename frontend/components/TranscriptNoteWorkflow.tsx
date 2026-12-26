"use client";

import {
  CheckCircle2,
  Pencil,
  Plus,
  Quote,
  Trash2
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconActionButton } from "./IconActionButton";
import {
  getHighlightIdentity,
  getHighlightSourceLabel,
  normalizeCandidateHighlight,
  type DraftEditStatus
} from "@/lib/transcript-workbench";
import { LocatedText } from "./LocatedText";
import { manualExcerptRange } from "@/lib/excerpt-time";
import type { LibraryMatch, SummaryHighlight } from "@/lib/types";

interface TranscriptNoteWorkflowProps {
  searchHit?: LibraryMatch;
  sourcePositions: ReadonlyMap<string, number>;
  onLocate: (index: number) => void;
  candidateHighlights: SummaryHighlight[];
  draftEditStatuses: Record<string, DraftEditStatus>;
  draftEditValues: Record<string, string>;
  draftErrorMessage: string | null;
  draftHighlights: SummaryHighlight[];
  draftMessage: string | null;
  isSavingDraft: boolean;
  recentlyAddedHighlightId: string | null;
  savedHighlightIdentities: Set<string>;
  textSourceType?: string | null;
  onAddCandidate: (highlight: SummaryHighlight) => void;
  onDraftTextBlur: (highlightId: string) => void;
  onDraftTextChange: (highlightId: string, text: string) => void;
  onRemoveHighlight: (highlightId: string) => void;
}

function resizeDraftTextarea(element: HTMLTextAreaElement | null) {
  if (!element) {
    return;
  }

  element.style.height = "auto";
  element.style.height = `${element.scrollHeight}px`;
}

export function TranscriptNoteWorkflow({
  searchHit,
  sourcePositions,
  onLocate,
  candidateHighlights,
  draftEditStatuses,
  draftEditValues,
  draftErrorMessage,
  draftHighlights,
  draftMessage,
  isSavingDraft,
  recentlyAddedHighlightId,
  savedHighlightIdentities,
  textSourceType,
  onAddCandidate,
  onDraftTextBlur,
  onDraftTextChange,
  onRemoveHighlight
}: TranscriptNoteWorkflowProps) {
  const [editingHighlightId, setEditingHighlightId] = useState<string | null>(null);
  const [isCandidateQueueOpen, setIsCandidateQueueOpen] = useState(true);
  const draftCardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    if (!recentlyAddedHighlightId) {
      return;
    }

    draftCardRefs.current[recentlyAddedHighlightId]?.scrollIntoView({
      behavior: "smooth",
      block: "nearest"
    });
  }, [recentlyAddedHighlightId]);

  const finishEditingHighlight = (highlightId: string) => {
    onDraftTextBlur(highlightId);
    setEditingHighlightId(null);
  };

  return (
    <aside className="min-w-0 rounded-[2px] border border-[var(--line-strong)] border-t-2 border-t-[var(--line-ink)] bg-[var(--paper-raised)] lg:sticky lg:top-[9rem] lg:flex lg:max-h-[calc(100dvh-10rem)] lg:flex-col lg:overflow-hidden">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-[var(--line-strong)] bg-[var(--paper)] p-4">
        <div>
          <h3 className="text-base font-semibold text-[var(--ink)]">
            我的整理
          </h3>
          <p className="mt-1 text-[11px] leading-5 text-[var(--muted)]">
            已收集 {draftHighlights.length} 条，可继续编辑后随知识稿导出。
          </p>
        </div>
        {isSavingDraft ? (
          <span className="shrink-0 text-xs text-[var(--accent)]">保存中</span>
        ) : null}
      </header>

      <div className="min-h-0 divide-y divide-[var(--line-strong)] lg:flex-1 lg:overflow-y-auto">
        <section className="p-3">
          {draftMessage ? (
            <div className="mb-3 border-2 border-[var(--line-ink)] bg-[#e9f2ea] px-3 py-2 text-xs text-[#2f5d3a]">
              {draftMessage} 共 {draftHighlights.length} 条。
            </div>
          ) : null}
          {draftErrorMessage ? (
            <div className="mb-3 border-2 border-[var(--line-ink)] bg-[#f7ead9] px-3 py-2 text-xs text-[#7a4a1f]">
              {draftErrorMessage}
            </div>
          ) : null}

          {draftHighlights.length > 0 ? (
            <div className="grid gap-2">
              {draftHighlights.map((highlight, index) => {
                const range = manualExcerptRange(highlight);
                const position = sourcePositions.get(highlight.id);
                const isEditing = editingHighlightId === highlight.id;
                const editStatus = draftEditStatuses[highlight.id];
                const visibleText = draftEditValues[highlight.id] ?? highlight.text;
                const isRecentlyAdded = recentlyAddedHighlightId === highlight.id;

                return (
                  <div
                    className={`scroll-mt-4 border bg-[var(--paper)] px-3 py-3 transition-colors ${
                      isRecentlyAdded
                        ? "border-2 border-[var(--accent)] bg-[var(--accent-soft)]/30 shadow-[2px_2px_0_0_var(--accent)]"
                        : "border-[var(--line-strong)]"
                    }`}
                    key={highlight.id}
                    ref={(element) => {
                      draftCardRefs.current[highlight.id] = element;
                    }}
                  >
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-[var(--muted)]">
                        <Quote className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                        <span className="truncate">{getHighlightSourceLabel(highlight)}</span>
                        {isRecentlyAdded ? (
                          <span className="shrink-0 font-semibold text-[var(--accent)]">刚加入</span>
                        ) : null}
                        {editStatus === "saving" ? (
                          <span className="shrink-0 text-[var(--accent)]">保存中</span>
                        ) : null}
                        {editStatus === "saved" ? (
                          <span className="shrink-0 text-[#2f5d3a]">已保存</span>
                        ) : null}
                        {editStatus === "error" ? (
                          <span className="shrink-0 text-[#7a4a1f]">保存失败</span>
                        ) : null}
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <IconActionButton
                          disabled={isSavingDraft}
                          icon={Pencil}
                          label="编辑摘录"
                          pressed={isEditing}
                          onClick={() => setEditingHighlightId(highlight.id)}
                        />
                        <IconActionButton
                          disabled={isSavingDraft}
                          icon={Trash2}
                          label="移出我的整理"
                          tone="danger"
                          onClick={() => onRemoveHighlight(highlight.id)}
                        />
                      </div>
                    </div>

                    {range && (position == null ? (
                      <p className="mono mb-1 text-xs text-[var(--muted-strong)]">原片段 {range}</p>
                    ) : (
                      <button
                        type="button"
                        className="mono mb-1 inline-flex min-h-8 items-center gap-2 text-xs text-[var(--accent-deep)] underline decoration-dotted underline-offset-4 hover:decoration-solid"
                        onClick={() => onLocate(position)}
                      >
                        原片段 {range}<span aria-hidden="true">↗</span>
                      </button>
                    ))}
                    {isEditing ? (
                      <textarea
                        aria-label="编辑摘录文字"
                        autoFocus
                        className="block min-h-[72px] w-full resize-none overflow-hidden border-2 border-[var(--accent)] bg-[var(--paper-raised)] px-2 py-1.5 text-sm leading-6 text-[var(--ink-soft)] outline-none shadow-[2px_2px_0_0_var(--accent-soft)]"
                        ref={resizeDraftTextarea}
                        rows={2}
                        value={visibleText}
                        onBlur={() => finishEditingHighlight(highlight.id)}
                        onChange={(event) => {
                          resizeDraftTextarea(event.currentTarget);
                          onDraftTextChange(highlight.id, event.currentTarget.value);
                        }}
                        onKeyDown={(event) => {
                          if (event.key === "Escape") {
                            event.preventDefault();
                            finishEditingHighlight(highlight.id);
                          }
                        }}
                      />
                    ) : (
                      <p className="font-editorial text-sm leading-6 text-[var(--ink-soft)]">
                        <LocatedText
                          text={visibleText}
                          hit={searchHit?.note_id === highlight.id && searchHit.index === index ? searchHit : undefined}
                        />
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
          ) : (
            <div className="border border-dashed border-[var(--line-strong)] bg-[var(--paper)] px-3 py-3 text-xs leading-5 text-[var(--muted)]">
              在左侧原文中框选文字，再点击“加入整理”。
            </div>
          )}
        </section>

        <section>
          <button
            aria-expanded={isCandidateQueueOpen}
            className="flex w-full items-center justify-between gap-3 px-3 py-3 text-left transition-colors hover:bg-[var(--paper)]"
            type="button"
            onClick={() => setIsCandidateQueueOpen((current) => !current)}
          >
            <span>
              <span className="font-editorial text-base font-bold text-[var(--ink)]">AI 候选</span>
              <span className="ml-2 text-xs font-semibold tabular-nums text-[var(--accent)]">
                {candidateHighlights.length} 条
              </span>
            </span>
            <span className="text-xs font-medium text-[var(--muted)]">
              {isCandidateQueueOpen ? "收起" : "展开"}
            </span>
          </button>

          {isCandidateQueueOpen ? (
            <div className="grid gap-2 px-3 pb-3">
              {candidateHighlights.length > 0 ? (
                candidateHighlights.map((highlight) => {
                  const normalizedHighlight = normalizeCandidateHighlight(
                    highlight,
                    textSourceType
                  );
                  const isSaved = savedHighlightIdentities.has(
                    getHighlightIdentity(normalizedHighlight)
                  );

                  return (
                    <div
                      className="border border-[var(--line-strong)] bg-[var(--paper)] px-3 py-3"
                      key={`${highlight.id}-${highlight.text}`}
                    >
                      <div className="mb-2 flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
                        <span>{getHighlightSourceLabel(highlight)}</span>
                        <IconActionButton
                          disabled={isSavingDraft || isSaved}
                          icon={isSaved ? CheckCircle2 : Plus}
                          label={isSaved ? "已加入我的整理" : "加入我的整理"}
                          tone={isSaved ? "accent" : "default"}
                          onClick={() => onAddCandidate(highlight)}
                        />
                      </div>
                      <p className="font-editorial text-sm leading-6 text-[var(--ink-soft)]">
                        {highlight.text}
                      </p>
                    </div>
                  );
                })
              ) : (
                <div className="border border-dashed border-[var(--line-strong)] bg-[var(--paper)] px-3 py-3 text-xs leading-5 text-[var(--muted)]">
                  生成总结后，这里会显示候选摘录。
                </div>
              )}
            </div>
          ) : null}
        </section>
      </div>
    </aside>
  );
}
