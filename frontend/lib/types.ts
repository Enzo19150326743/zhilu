export interface HealthResponse {
  status: "ok" | "degraded";
  scheduler?: string | null;
  mode: string;
  version: string;
}

export interface AsrStatusResponse {
  success: true;
  sensevoice_available: boolean;
  sensevoice_model: string;
  sensevoice_message?: string | null;
  correction_available: boolean;
  correction_message?: string | null;
}

export interface RateLimitItem {
  action: "parse" | "summarize" | "qa" | "transcribe" | string;
  limit: number;
  used: number;
  remaining: number;
  reset_at: string;
}

export interface RateLimitStatusResponse {
  success: true;
  items: RateLimitItem[];
}

export interface ApiError {
  success: false;
  error_code: string;
  message: string;
}

export interface VideoFormat {
  format_id: string;
  ext: string;
  resolution: string;
  vcodec: string;
  acodec: string;
  filesize: number | null;
  label: string;
}

export interface FormatDiagnostics {
  raw_format_count: number;
  max_height?: number | null;
  has_cookie_config: boolean;
  is_bilibili: boolean;
}

export interface VideoInfo {
  video_id: string;
  platform: string;
  url: string;
  title: string;
  author: string;
  duration: number;
  thumbnail: string;
  has_transcript: boolean;
  media_type?: string | null;
  text_source_type?: string | null;
}

export interface TranscriptSegment {
  start: number;
  end: number;
  text: string;
  speaker?: string | null;
}

export interface TranscribeSpeakerProfile {
  name?: string | null;
  role?: string | null;
  description?: string | null;
}

export interface TranscribeContextSettings {
  program_structure: "auto" | "solo" | "interview" | "roundtable" | string;
  content_tags: string[];
  speakers: TranscribeSpeakerProfile[];
  correction_terms: string[];
}

export interface CorrectionTermFolder {
  id: number;
  name: string;
  created_at: string;
  updated_at: string;
}

export interface CorrectionTermItem {
  id: number;
  text: string;
  folder_id?: number | null;
  usage_count: number;
  last_used_at?: string | null;
  created_at: string;
  updated_at: string;
}

export interface CorrectionTermLibraryResponse {
  success: true;
  folders: CorrectionTermFolder[];
  terms: CorrectionTermItem[];
}

export interface TranscriptAsrMeta {
  engine: string;
  model: string;
  device: string;
  compute_type: string;
  language?: string | null;
  correction_status: "corrected" | "skipped" | "failed" | string;
  correction_covered?: number | null;
  correction_reason?: string | null;
  correction_model?: string | null;
  glossary_term_count: number;
  correction_term_count?: number;
  correction_terms?: string[];
  program_structure?: string | null;
  content_tags?: string[];
  speaker_profiles?: TranscribeSpeakerProfile[];
  speaker_label_status?: "disabled" | "inferred" | "partial" | "failed" | string | null;
  provider?: string | null;
  chunk_count?: number | null;
  timestamp_source?: string | null;
  audio_download_seconds?: number | null;
  transcription_seconds?: number | null;
  correction_seconds?: number | null;
  total_seconds?: number | null;
}

export interface TranscriptPayload {
  segments: TranscriptSegment[];
  plain_text: string;
  fingerprint?: string | null;
  raw_segments?: TranscriptSegment[] | null;
  raw_plain_text?: string | null;
  asr_meta?: TranscriptAsrMeta | null;
}

export interface TimelineItem {
  time: string;
  content: string;
}

export interface SummaryHighlight {
  id: string;
  text: string;
  start?: number | null;
  end?: number | null;
  reason?: string | null;
  tags: string[];
  source: string;
  source_type?: string | null;
  created_at?: string | null;
}

export interface NoteDraft {
  highlights: SummaryHighlight[];
  updated_at?: string | null;
}

export interface SummaryDetailSection {
  title: string;
  markdown: string;
}

export interface SummaryEvidence {
  point_index: number;
  segment_ids: string[];
  excerpt: string;
  transcript_fingerprint: string;
  start?: number | null;
  end?: number | null;
  speaker?: string | null;
}

export interface VideoSummary {
  draft_version?: string;
  content_type?: string | null;
  topics?: string[];
  tldr: string;
  key_points: string[];
  timeline: TimelineItem[];
  structured_analysis_markdown: string;
  takeaways: string[];
  highlights?: SummaryHighlight[];
  content_keywords?: string[];
  application_clues?: string[];
  content_boundaries?: string[];
  summary_profile?: string;
  key_points_title?: string;
  content_outline?: string[];
  method_title?: string | null;
  methods?: string[];
  deep_dive_sections?: SummaryDetailSection[];
  transcript_fingerprint?: string | null;
  point_explanations?: string[];
  reflection?: string | null;
  key_point_evidence?: SummaryEvidence[];
  // 旧个性化草稿字段仅用于兼容历史记录，新版通用总结不再生成。
  reason_for_saving?: string | null;
  personal_relevance?: string[];
  transformation_ideas?: string[];
  search_keywords?: string[];
  related_wikilinks?: string[];
  to_confirm?: string[];
}

export type SummaryDisplayState = "empty" | "demo" | "generated";

export interface MindmapMeta {
  layout: "tree" | string;
  content_category: string;
  template_id: string;
  media_type?: string | null;
  text_source_type?: string | null;
}

export interface DemoItem {
  demo_id: string;
  title: string;
  description: string;
  thumbnail: string;
}

export interface DemoListResponse {
  success: true;
  demos: DemoItem[];
}

export interface LibraryItem {
  record_key?: string | null;
  video_id: string;
  source_url: string;
  title: string;
  author: string;
  platform: string;
  thumbnail: string;
  duration: number;
  has_transcript: boolean;
  summary_status: "none" | "local_fallback" | "ai_generated" | string;
  summary_model: string | null;
  media_type?: string | null;
  text_source_type?: string | null;
  updated_at: string;
}

export interface LibraryListResponse {
  success: true;
  items: LibraryItem[];
}

export type LibrarySearchScope = "all" | "transcript" | "notes" | "metadata";

export interface LibraryMatch {
  kind: "title" | "author" | "transcript" | "shownotes" | "note";
  index: number;
  before: string;
  match: string;
  after: string;
  start: number | null;
  end: number | null;
  note_id: string | null;
}

export interface LibrarySearchResponse {
  success: true;
  items: Array<{ item: LibraryItem; matches: LibraryMatch[]; match_count: number }>;
  has_more: boolean;
}

export interface LibraryStatsResponse {
  success: true;
  total_items: number;
  with_transcript_count: number;
  no_transcript_count: number;
  summarized_count: number;
  ai_summary_count: number;
  fallback_summary_count: number;
  ready_count: number;
  needs_transcript_count: number;
}

export interface LibraryDeleteResponse {
  success: true;
  deleted_video_id: string;
}

export interface LibraryClearResponse {
  success: true;
  deleted_count: number;
}

export interface DemoDetail {
  success: true;
  video: VideoInfo;
  formats: VideoFormat[];
  format_diagnostics?: FormatDiagnostics | null;
  transcript: TranscriptPayload;
  transcript_variants?: Record<string, TranscriptPayload>;
  active_transcript_variant?: string | null;
  summary: VideoSummary;
  mindmap_markdown: string;
  mindmap_meta?: MindmapMeta | null;
  note_draft?: NoteDraft | null;
  transcription_source_url?: string | null;
}

export interface ParseResponse extends DemoDetail {
  record_key?: string | null;
  source_url: string;
  is_placeholder: boolean;
  is_from_cache?: boolean;
  library_summary_status?: string | null;
  library_summary_model?: string | null;
}

export interface SummarizeRequest {
  transcript_plain_text: string;
  transcript_segments?: TranscriptSegment[];
  source_url?: string;
  video_title?: string;
  video_author?: string;
  media_type?: string;
  text_source_type?: string;
}

export interface SummarizeResponse {
  success: true;
  summary: VideoSummary;
  mindmap_markdown: string;
  mindmap_meta?: MindmapMeta | null;
  is_ai_generated: boolean;
  model: string;
  fallback_reason?: string | null;
}

export type QaMode = "fast" | "thinking";

export interface QaRequest {
  question: string;
  transcript_plain_text: string;
  source_url?: string;
  video_title?: string;
  video_author?: string;
  media_type?: string | null;
  text_source_type?: string | null;
  mode?: QaMode;
  summary_tldr?: string;
  timeline?: TimelineItem[];
}

export interface QaReference {
  time: string | null;
  text: string;
}

export interface QaResponse {
  success: true;
  answer: string;
  references: QaReference[];
  is_ai_generated: boolean;
  model: string;
}

export interface TranscribeRequest {
  url: string;
  video_id?: string | null;
  context_settings?: TranscribeContextSettings | null;
}

export interface TranscribeResponse {
  success: true;
  source_url: string;
  video_id?: string | null;
  transcript: TranscriptPayload;
  transcript_variant_key: string;
  message: string;
}

export type TranscribeTaskStatus = "running" | "success" | "error";

export interface ParseTask {
  id: string;
  kind: "parse";
  sourceUrl: string;
  title: string;
  status: TranscribeTaskStatus;
  startedAt: number;
  finishedAt?: number;
  message?: string;
  errorMessage?: string;
}

export interface TranscribeTask {
  id: string;
  sourceUrl: string;
  videoId: string;
  title: string;
  status: TranscribeTaskStatus;
  startedAt: number;
  finishedAt?: number;
  message?: string;
  errorMessage?: string;
  contextSettings?: TranscribeContextSettings;
}

export interface SummaryTask {
  id: string;
  kind: "summary";
  sourceUrl: string;
  videoId: string;
  title: string;
  status: TranscribeTaskStatus;
  startedAt: number;
  finishedAt?: number;
  message?: string;
  errorMessage?: string;
}

export interface BrowserDownloadResponse {
  blob: Blob;
  filename: string;
}

export interface NoteDraftUpdateRequest {
  source_url: string;
  highlights: SummaryHighlight[];
}

export interface NoteDraftUpdateResponse {
  success: true;
  note_draft: NoteDraft;
}

export interface ObsidianNoteExportRequest {
  source_url: string;
  include_full_text?: boolean;
}

export interface ObsidianNoteExportResponse {
  success: true;
  filename: string;
  written_to_vault: boolean;
  file_path?: string | null;
  markdown: string;
  message: string;
}

export interface SummaryGenerationMeta {
  isAiGenerated: boolean;
  model: string;
}

export type LibraryFilter = "all" | "ready" | "summarized" | "noTranscript";

export type AppStatus = "idle" | "loading" | "parsed" | "error";

export interface ProcessingTaskItem {
  record_key?: string | null;
  task_id: string;
  input_index: number;
  source_url: string;
  status: "queued" | "running" | "waiting_retry" | "succeeded" | "failed" | "cancelled" | string;
  stage: "parse" | "download" | "waiting_recognition" | "recognize" | "correct" | "summarize" | "done" | string;
  title?: string | null;
  author?: string | null;
  platform?: string | null;
  thumbnail?: string | null;
  video_id?: string | null;
  error_code?: string | null;
  error_message?: string | null;
  warning?: string | null;
  cancelled: boolean;
  result_available: boolean;
  updated_at: string;
}

export interface TaskBatchStats {
  total: number;
  active: number;
  succeeded: number;
  failed: number;
  cancelled: number;
}

export interface TaskBatchResponse {
  success: true;
  batch_id: string;
  client_request_id: string;
  created_at: string;
  stats: TaskBatchStats;
  items: ProcessingTaskItem[];
}

export interface TaskBatchSummary {
  batch_id: string;
  created_at: string;
  stats: TaskBatchStats;
}

export interface TaskBatchListResponse {
  success: true;
  active_task_count: number;
  active_video_ids: string[];
  active_record_keys?: string[];
  batches: TaskBatchSummary[];
}

export interface TaskBatchCreateRequest {
  client_request_id: string;
  urls: string[];
  context_settings?: TranscribeContextSettings | null;
}

export interface TaskActionResponse {
  success: true;
  task: ProcessingTaskItem;
}
