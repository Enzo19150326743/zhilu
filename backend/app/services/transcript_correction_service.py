import hashlib
import json
import logging
import os
import re
from collections.abc import Callable
from dataclasses import asdict, dataclass
from typing import Any

from app.schemas import TranscribeContextSettings, TranscriptPayload, TranscriptSegment
from app.services.ai_settings import load_ai_settings
from app.services.deepseek_client import (
    AiResultUncertain,
    DeepSeekClientError,
    post_deepseek_chat_completion,
)
from app.services.processing_metrics import count
from app.services.text_normalization_service import to_simplified_chinese
from app.services.transcribe_context_service import (
    build_correction_context_lines,
    get_allowed_speaker_labels,
)

logger = logging.getLogger(__name__)

DEFAULT_DEEPSEEK_BASE_URL = "https://api.deepseek.com"
DEFAULT_ASR_CORRECTION_MODEL = "deepseek-v4-flash"
DEFAULT_ASR_CORRECTION_MAX_TOKENS = 8192
DEFAULT_ASR_CORRECTION_CHUNK_CHARS = 3500
DEFAULT_ASR_CORRECTION_TIMEOUT_SECONDS = 120
IndexedSegment = tuple[int, TranscriptSegment]
CorrectionRequester = Callable[
    [list[IndexedSegment], list[str], "TranscriptCorrectionContext"],
    str,
]
CORRECTION_FALLBACK_ERRORS = (
    DeepSeekClientError,
    TimeoutError,
    OSError,
    ValueError,
    KeyError,
    TypeError,
)


@dataclass(frozen=True)
class TranscriptCorrectionContext:
    """转写稿校对可使用的媒体上下文。"""

    title: str | None = None
    author: str | None = None
    platform: str | None = None
    media_type: str | None = None
    context_settings: TranscribeContextSettings | None = None


@dataclass(frozen=True)
class TranscriptCorrectionResult:
    """校对结果；失败时 transcript 保持原始稿。"""

    transcript: TranscriptPayload
    status: str
    model: str | None
    speaker_label_status: str | None = None
    covered: int = 0
    reason: str | None = None


@dataclass(frozen=True)
class CorrectedSegment:
    """DeepSeek 返回的单个片段校对结果。"""

    text: str
    speaker: str | None = None


class CorrectionPayloadTruncatedError(ValueError):
    """供应商明确报告输出长度不足。"""


class MalformedCorrectionError(ValueError):
    """未取得完整 JSON，不能无限假定是长度不足。"""


@dataclass
class CorrectionProgress:
    """每次外呼前和响应校验后分别持久化，回调失败立即停止。"""

    state: dict
    save: Callable[[bool], None]


def get_transcript_correction_status() -> tuple[bool, str]:
    """返回不包含密钥内容的 DeepSeek 校对能力状态。"""
    if not _is_correction_enabled():
        return False, "AI 校对已在后端配置中关闭，所选术语当前不会应用到终稿。"
    if not load_ai_settings().api_key:
        return False, "后端尚未配置 AI_API_KEY，所选术语当前不会应用到终稿。"
    return True, "所选术语会在语音识别完成后用于 DeepSeek 校对。"


def correct_transcript_payload(
    transcript: TranscriptPayload,
    *,
    glossary_terms: list[str],
    context: TranscriptCorrectionContext | None = None,
    requester: CorrectionRequester | None = None,
    progress: CorrectionProgress | None = None,
) -> TranscriptCorrectionResult:
    """
    按原稿片段校对。部分成功时保留成功段和其余原文，分别报告覆盖和中断原因。
    """
    if not _is_correction_enabled():
        return TranscriptCorrectionResult(
            transcript=transcript,
            status="skipped",
            model=None,
        )

    if not load_ai_settings().api_key and requester is None:
        return TranscriptCorrectionResult(
            transcript=transcript,
            status="skipped",
            model=None,
        )

    if not transcript.segments:
        return TranscriptCorrectionResult(
            transcript=transcript,
            status="skipped",
            model=_get_correction_model(),
        )

    correction_context = context or TranscriptCorrectionContext()
    active_requester = requester or _request_deepseek_correction
    chunks = _chunk_segments(
        transcript.segments,
        _get_env_int(
            "ASR_CORRECTION_CHUNK_CHARS",
            DEFAULT_ASR_CORRECTION_CHUNK_CHARS,
            min_value=2000,
            max_value=50000,
        ),
    )
    settings = load_ai_settings()
    signature = hashlib.sha256(json.dumps([
        "correction-v2", settings.provider, settings.base_url, _get_correction_model(),
        os.getenv("ASR_CORRECTION_MAX_TOKENS"), [len(chunk) for chunk in chunks],
        transcript.model_dump(mode="json"), glossary_terms, asdict(correction_context),
    ], default=str, sort_keys=True, ensure_ascii=False).encode()).hexdigest()
    state = progress.state if progress else {}
    if state.get("signature") != signature:
        state.clear()
        state.update(signature=signature, done={}, attempts=0, pending=[
            [chunk[0][0], chunk[-1][0] + 1, 0] for chunk in reversed(chunks)
        ])
    pending, done = state["pending"], state["done"]
    budget = _get_env_int("ASR_CORRECTION_MAX_REQUESTS", 96, min_value=1, max_value=512)
    depth_limit = _get_env_int("ASR_CORRECTION_MAX_DEPTH", 8, min_value=0, max_value=12)
    invalid = 0
    reason = None
    for attempt in range(budget):
        if not pending:
            break
        first, end, depth = pending[-1]
        items = [(i, transcript.segments[i]) for i in range(first, end)]
        state["attempts"] += 1
        if progress:
            progress.save(True)
        try:
            content = active_requester(items, glossary_terms, correction_context)
            result = _parse_corrected_segment_texts(content, expected_indexes=list(range(first, end)))
        except CORRECTION_FALLBACK_ERRORS as error:
            count("correct.failed_chunk")
            if isinstance(error, (AiResultUncertain, OSError)):
                reason = "uncertain"
            elif isinstance(error, (CorrectionPayloadTruncatedError, MalformedCorrectionError)):
                truncated = isinstance(error, CorrectionPayloadTruncatedError)
                invalid = 0 if truncated else invalid + 1
                if depth < depth_limit and end - first > 1:
                    middle = (first + end) // 2
                    pending[-1:] = [[middle, end, depth + 1], [first, middle, depth + 1]]
                    if invalid >= 5:
                        reason = "invalid_json"
                else:
                    reason = "length" if truncated else "invalid_json"
            else:
                reason = "rejected" if isinstance(error, DeepSeekClientError) else "invalid_segments"
        else:
            invalid = 0
            pending.pop()
            done.update({str(i): asdict(item) for i, item in result.items()})
            count("correct.confirmed_segments", len(result))
        if progress:
            progress.save(bool(reason) or (bool(pending) and attempt + 1 == budget))
        if reason:
            break

    if pending and not reason:
        reason = "budget"
    corrected = [segment.model_copy() for segment in transcript.segments]
    allowed = _get_allowed_speaker_labels(correction_context)
    for key, item in done.items():
        index = int(key)
        corrected[index] = corrected[index].model_copy(update={
            "text": _normalize_corrected_text(item["text"]),
            "speaker": _normalize_speaker_label(item["speaker"], allowed, correction_context.context_settings),
        })
    complete = not pending and len(done) == len(corrected)
    return TranscriptCorrectionResult(
        transcript=TranscriptPayload(segments=corrected, plain_text=_join_segment_text(corrected)) if done else transcript,
        status="corrected" if complete else ("partial" if done else "failed"),
        model=_get_correction_model(),
        covered=len(done),
        reason=reason,
    )


def _request_deepseek_correction(
    indexed_segments: list[IndexedSegment],
    glossary_terms: list[str],
    context: TranscriptCorrectionContext,
) -> str:
    ai_settings = load_ai_settings()
    if not ai_settings.api_key:
        raise ValueError("AI_API_KEY is not configured")

    model = _get_correction_model()
    payload = {
        "model": model,
        "messages": [
            {
                "role": "system",
                "content": (
                    "你是严谨的 ASR 转写稿校对助手。"
                    "只修正错别字、同音词、专有名词、英文缩写、标点和明显断句。"
                    "可以根据节目结构、说话人名称和身份返回 speaker，但这只是文本推断辅助。"
                    "不确定是谁说的，speaker 返回 null 或“未区分”，不要强行标注。"
                    "不要总结，不要扩写，不要删减事实，不要改变片段顺序。"
                    "必须保留用户提供的 index 对应关系，不要改时间戳。"
                    "必须返回合法 JSON，不要输出 JSON 之外的解释。"
                ),
            },
            {
                "role": "user",
                "content": _build_correction_prompt(
                    indexed_segments,
                    glossary_terms,
                    context,
                ),
            },
        ],
        "max_tokens": _get_env_int(
            "ASR_CORRECTION_MAX_TOKENS",
            DEFAULT_ASR_CORRECTION_MAX_TOKENS,
            min_value=1024,
            max_value=32768,
        ),
        "response_format": {"type": "json_object"},
        "stream": False,
        "temperature": 0.1,
    }
    if ai_settings.supports_deepseek_thinking:
        payload["thinking"] = {"type": "disabled"}
    response_payload = post_deepseek_chat_completion(
        operation="correct",
        max_attempts=1,
        api_key=ai_settings.api_key,
        base_url=ai_settings.base_url,
        payload=payload,
        timeout_seconds=_get_env_int(
            "ASR_CORRECTION_TIMEOUT_SECONDS",
            DEFAULT_ASR_CORRECTION_TIMEOUT_SECONDS,
            min_value=30,
            max_value=300,
        ),
    )
    return _extract_deepseek_message_content(response_payload)


def _extract_deepseek_message_content(response_payload: dict[str, Any]) -> str:
    choices = response_payload.get("choices")
    if not isinstance(choices, list) or not choices:
        raise ValueError("DeepSeek response has no choices")

    choice = choices[0]
    if not isinstance(choice, dict):
        raise ValueError("DeepSeek response choice is not object")

    if choice.get("finish_reason") == "length":
        raise CorrectionPayloadTruncatedError(
            "DeepSeek correction response truncated"
        )

    message = choice.get("message")
    if not isinstance(message, dict) or not isinstance(message.get("content"), str):
        raise ValueError("DeepSeek response has no content")

    return message["content"]


def _build_correction_prompt(
    indexed_segments: list[IndexedSegment],
    glossary_terms: list[str],
    context: TranscriptCorrectionContext,
) -> str:
    metadata_lines = []
    if context.title:
        metadata_lines.append(f"标题：{context.title}")
    if context.author:
        metadata_lines.append(f"作者：{context.author}")
    if context.platform:
        metadata_lines.append(f"平台：{context.platform}")
    if context.media_type:
        metadata_lines.append(f"媒体类型：{context.media_type}")
    if context.context_settings:
        metadata_lines.extend(build_correction_context_lines(context.context_settings))

    glossary_text = "、".join(glossary_terms[:120]) if glossary_terms else "无"
    segment_payload = [
        {
            "index": index,
            "start": segment.start,
            "end": segment.end,
            "text": segment.text,
        }
        for index, segment in indexed_segments
    ]
    metadata_text = "\n".join(metadata_lines) if metadata_lines else "无"

    return f"""
请校对下面这些 ASR 片段。

媒体信息：
{metadata_text}

优先识别术语：
{glossary_text}

片段 JSON：
{json.dumps(segment_payload, ensure_ascii=False)}

校对要求：
- 只修改 text，可选返回 speaker。
- 不要改变片段数量、顺序或 index。
- 不要总结、扩写、删减事实。
- 不要把口语内容改写成书面摘要。
- speaker 必须来自说话人辅助信息中的名称 / 身份，或使用“说话人 1 / 说话人 2 / 未区分”。
- 不确定是谁说的，speaker 返回 null 或“未区分”，不要强行分配说话人。
- 返回 JSON 结构必须为：
{{
  "segments": [
    {{"index": 0, "speaker": "主持人", "text": "校对后的片段文本"}}
  ]
}}
""".strip()


def _chunk_segments(
    segments: list[TranscriptSegment],
    chunk_chars: int,
) -> list[list[IndexedSegment]]:
    """
    将全部片段组织为多个校对批次。

    NOTE: chunk_chars 只限制一次 DeepSeek 请求的大致输入量；这里会遍历全文，
    不是只读取前 3500 字符，也不会丢弃最后一个批次。
    """
    chunks: list[list[IndexedSegment]] = []
    current_chunk: list[IndexedSegment] = []
    current_chars = 0

    for index, segment in enumerate(segments):
        segment_chars = len(segment.text)
        if current_chunk and current_chars + segment_chars > chunk_chars:
            chunks.append(current_chunk)
            current_chunk = []
            current_chars = 0

        current_chunk.append((index, segment))
        current_chars += segment_chars

    if current_chunk:
        chunks.append(current_chunk)

    return chunks


def _parse_corrected_segment_texts(
    content: str,
    *,
    expected_indexes: list[int],
) -> dict[int, CorrectedSegment]:
    try:
        payload = json.loads(_extract_json_text(content))
    except json.JSONDecodeError as error:
        raise MalformedCorrectionError(
            "correction content is incomplete JSON"
        ) from error

    raw_segments = payload.get("segments") if isinstance(payload, dict) else None
    if not isinstance(raw_segments, list) or len(raw_segments) != len(expected_indexes):
        raise ValueError("correction payload missing segments")

    corrected_segments: dict[int, CorrectedSegment] = {}
    for item in raw_segments:
        if not isinstance(item, dict):
            raise ValueError("correction segment is not object")

        raw_index = item.get("index")
        if type(raw_index) is not int or raw_index in corrected_segments:
            raise ValueError("correction segment index missing")

        raw_text = item.get("text")
        if not isinstance(raw_text, str) or not raw_text.strip():
            raise ValueError("correction segment text missing")

        raw_speaker = item.get("speaker")
        corrected_segments[raw_index] = CorrectedSegment(
            text=raw_text,
            speaker=raw_speaker if isinstance(raw_speaker, str) else None,
        )

    if set(corrected_segments) != set(expected_indexes):
        raise ValueError("correction segment indexes mismatch")

    if len(corrected_segments) != len(expected_indexes):
        raise ValueError("correction segment count mismatch")

    return corrected_segments


def _extract_json_text(content: str) -> str:
    stripped_content = content.strip()
    fenced_match = re.search(
        r"```(?:json)?\s*(\{.*\})\s*```",
        stripped_content,
        flags=re.DOTALL,
    )
    if fenced_match:
        return fenced_match.group(1)

    object_match = re.search(r"\{.*\}", stripped_content, flags=re.DOTALL)
    if object_match:
        return object_match.group(0)

    raise MalformedCorrectionError("correction content is not complete JSON")


def _normalize_corrected_text(text: str) -> str:
    normalized_text = " ".join(text.strip().split())
    return to_simplified_chinese(normalized_text)


def _normalize_speaker_label(
    speaker: str | None,
    allowed_speaker_labels: set[str],
    settings: TranscribeContextSettings | None,
) -> str | None:
    if settings is None or settings.program_structure == "solo":
        return None
    if not isinstance(speaker, str):
        return None

    normalized_speaker = " ".join(speaker.strip().split())
    if not normalized_speaker or normalized_speaker == "未区分":
        return None
    if normalized_speaker in allowed_speaker_labels:
        return normalized_speaker

    return None


def _get_allowed_speaker_labels(
    context: TranscriptCorrectionContext,
) -> set[str]:
    if context.context_settings is None:
        return {"未区分"}

    return get_allowed_speaker_labels(context.context_settings)


def format_segment_for_plain_text(segment: TranscriptSegment) -> str:
    """最终稿纯文本保留可用 speaker 前缀，给总结 / QA / 导图提供语境。"""
    text = segment.text.strip()
    if not text:
        return ""
    if segment.speaker:
        return f"{segment.speaker}：{text}"

    return text


def _join_segment_text(segments: list[TranscriptSegment]) -> str:
    return " ".join(
        formatted_text
        for formatted_text in (
            format_segment_for_plain_text(segment) for segment in segments
        )
        if formatted_text
    )


def _is_correction_enabled() -> bool:
    raw_value = os.getenv("ASR_CORRECTION_ENABLED", "1").strip().lower()
    return raw_value not in {"0", "false", "no", "off"}


def _get_correction_model() -> str:
    return (
        os.getenv("AI_CORRECTION_MODEL", "").strip()
        or os.getenv("ASR_CORRECTION_MODEL", "").strip()
        or load_ai_settings().fast_model
        or DEFAULT_ASR_CORRECTION_MODEL
    )


def _get_env_int(
    name: str,
    default_value: int,
    *,
    min_value: int,
    max_value: int,
) -> int:
    raw_value = os.getenv(name, str(default_value)).strip()
    try:
        parsed_value = int(raw_value)
    except ValueError:
        return default_value

    return max(min_value, min(parsed_value, max_value))
