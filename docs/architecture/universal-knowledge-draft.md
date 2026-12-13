# 通用知识草稿技术架构说明

> 文档目的：记录知录最终 AI 总结与 Markdown 草稿的稳定合同、兼容策略和个人化边界。
> 最后更新：2026-12-13

## 一、模块概览

- 功能目标：把单个媒体来源转换为不依赖特定用户背景的通用知识草稿。
- 核心入口：`POST /api/summarize` 生成结构化总结，`POST /api/exports/obsidian-note` 生成通用 Markdown。
- 当前草稿版本：`1.3`。

新稿把全文中同一观点的理由、事实、适用条件和修正放在一起。结尾可有一段独立的 AI 判断。个人价值观、创作偏好和用户笔记不能由模型代写。

## 二、文件地图

- `backend/app/services/summarize_service.py`：通用提示词、AI 响应解析、本地 fallback。
- `backend/app/services/transcript_identity_service.py`：当前有效稿指纹、稳定片段标识和证据片段构造。
- `backend/app/services/obsidian_export_service.py`：版本化 YAML 与通用 Markdown 模板。
- `backend/app/schemas.py`：`VideoSummary` 通用合同及旧字段兼容层。
- `backend/app/routers/analysis.py`：旧总结可读、新版缓存识别和重新生成入口。
- `backend/app/services/library_service.py`：沿用 SQLite `payload_json` 保存完整工作台数据。
- `frontend/lib/types.ts`：前端可选字段类型兼容。
- `frontend/components/SummaryTab.tsx`：观点原文预览、固定核对面板和就地追问入口。

## 三、核心结构

### 3.1 通用总结合同

- 观点稿使用 `draft_version=1.3`。继续读取 1.2 和 legacy，旧形态的模型结果仍按旧版解析。打开已有结果不会自动重新付费。
- `key_points` 保存观点标题，`point_explanations` 按同一顺序保存解释。过滤空观点后重新绑定证据序号。
- 可选的 `reflection` 只在文末显示一次。它不进入原文证据、摘录和问答依据。极短叙事保留导语和原文，不扩写动机。

- `summary_profile`：仅用于判断摘要的主表达形态，取值为 information、viewpoint、method、narrative 或 generic；无法可靠判断时回落为 generic。
- `key_points_title` 标识文体。教程的 `methods` 保留步骤与条件。旧稿的 `content_outline`、`deep_dive_sections` 与 `content_boundaries` 仍能回看。
- `content_keywords`：只描述当前内容本身。
- `application_clues`、`takeaways`：仅保留为旧 JSON 兼容字段；新结果由 `methods` 表达有文本依据的可借鉴做法。
- `transcript_fingerprint`：绑定生成总结时使用的当前有效稿；文本或片段变化后指纹变化。
- `key_point_evidence`：按观点序号保存后端校验过的稳定片段标识、从当前转写稿读取的原文和同一指纹。模型用请求内序号。后端映射回稳定标识，未定位到时间的原文片段不补造时间。
- `topics`、`takeaways`、`search_keywords` 继续保留，分别与通用主题、应用线索和关键词保持兼容。
- 旧个人化字段保留默认值以读取历史 JSON，但新提示词与新 Markdown 不消费它们。

### 3.2 数据流

```text
媒体元数据 + 当前内容文本
→ transcript_identity_service 为当前有效稿和片段生成稳定身份
→ summarize_service 生成 draft_version=1.3 的通用 JSON，并校验模型选择的片段标识
→ VideoSummary 校验并写回原有 payload_json.summary
→ library_service 返回详情时为当前转写稿补充 fingerprint
→ 前端展示 summary / highlights / mindmap，并只在指纹一致时开放原文核对
→ obsidian_export_service 读取通用字段和“我的整理”
→ 版本化 YAML + 精简通用 Markdown
```

只有片段去除空白后可逐字还原正文，才直接发送编号稿。否则同时发送完整正文和有长度上限的片段目录。简介只辅助辨认名称。写回时复核指纹，冲突返回 TRANSCRIPT_CHANGED。

### 3.3 Markdown 合同

YAML 必备字段：草稿版本、标题、内容类型、平台、原始作者、源链接、处理日期、内容关键词。已有可靠时长时补充时长；没有稳定发布日期时不编造。

正文直接给出判断，随后按观点展开。方法和“启发与判断 · AI”按需出现。“我的整理”单列。默认不导出整份逐字稿，也不添加固定的脉络和提醒。

### 3.4 摘录边界

- `note_draft.highlights` 是用户主动加入并可编辑的内容，界面和导出统一称为“我的整理”。
- `summary.highlights` 只作为“AI 候选”展示；用户未加入“我的整理”前不导出。
- 整理内容允许用户继续改写，所以导出使用中性笔记样式，不宣称它一定是可靠逐字原文。
- 用户编辑后立即导出时，前端先等待在途保存，再用最新快照持久化后请求导出，避免导出旧内容。

## 四、改动边界

- 允许改动：通用提示词、通用总结字段、Markdown 表达和版本升级策略。
- 不要破坏：旧 SQLite JSON 读取、现有 API 路径、前端展示、Raw 文本保存、既有 `note_draft` 数据、导图与 QA。
- 不要回填：用户背景、个人价值判断、固定双链或数字分身目录。
- 第二阶段入口：个人数字分身只读取本阶段的通用草稿和来源证据，再结合用户长期资料生成个人化判断；不得把个人化结果反写成通用事实。
