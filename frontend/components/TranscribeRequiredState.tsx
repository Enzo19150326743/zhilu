import type { TranscriptionStatus } from "@/lib/task-display";
import { FileAudio } from "lucide-react";

interface TranscribeRequiredStateProps {
  canTranscribe: boolean;
  description: string;
  transcriptionStatus: TranscriptionStatus;
  title: string;
  onTranscribe: () => void;
}

export function TranscribeRequiredState({
  canTranscribe,
  description,
  transcriptionStatus,
  title,
  onTranscribe
}: TranscribeRequiredStateProps) {
  const canShowAction = canTranscribe && !transcriptionStatus;

  return (
    <section
      className="shadow-hard-md relative min-h-[300px] overflow-hidden rounded-[2px] border-2 border-[var(--line-ink)] bg-[var(--paper)] px-6 py-8 sm:px-8 sm:py-10"
      data-testid="transcribe-required-state"
    >
      <div className="relative flex min-h-[220px] flex-col justify-between">
        <div>
          <span className="shadow-hard-sm inline-flex min-h-8 items-center rounded-[2px] border-2 border-[var(--line-ink)] bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--paper-raised)]">
            {transcriptionStatus?.label ?? "需要内容文本"}
          </span>
          <h3 className="font-editorial mt-8 text-balance text-3xl font-bold tracking-normal text-[var(--ink)] sm:text-4xl">
            {transcriptionStatus?.waiting ? "等待处理" : transcriptionStatus ? "正在生成转写稿" : title}
          </h3>
          <p className="mt-4 max-w-xl text-pretty text-sm leading-7 text-[var(--ink-soft)] sm:text-base">
            {transcriptionStatus?.waiting
              ? "任务已收到，轮到这条内容时会自动开始，无需重复提交。"
              : transcriptionStatus
                ? "转写任务正在后台处理，完成后会自动更新当前内容。"
                : description}
          </p>
        </div>

        {canShowAction ? (
          <button
            className="ink-block mt-8 inline-flex min-h-11 w-fit items-center justify-center gap-2 rounded-[2px] bg-[var(--accent)] px-5 text-sm font-semibold text-[var(--paper-raised)] disabled:cursor-not-allowed disabled:opacity-65"
            type="button"
            onClick={onTranscribe}
          >
            <FileAudio className="h-4 w-4" aria-hidden="true" />
            生成转写稿
          </button>
        ) : null}
      </div>
    </section>
  );
}
