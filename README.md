<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="知录：把视频与播客变成你的本地知识库">
</p>

<p align="center">
  <img src="https://img.shields.io/github/v/release/Enzo19150326743/zhilu?color=d84a2d" alt="最新发布版本">
  <img src="https://img.shields.io/badge/platform-Windows-201d18" alt="Windows">
  <img src="https://img.shields.io/badge/transcription-local--first-776b5d" alt="Local-first transcription">
  <img src="https://img.shields.io/badge/license-MIT-f4f0e7" alt="MIT License">
</p>

**知录**是一款开源的视频与播客知识提炼工具。粘贴链接，先用本地模型把音视频转成可处理的文字，再用你配置的 AI 理解长内容、拆解创作者观点，最终沉淀成适配 Obsidian 的本地 Markdown 知识库。

![知录首页：公开链接提炼入口与快速体验](./assets/readme/screenshots/home.png)

> 首页和工作台截图更新于 2027-01-01，使用知录自带的公开推荐内容。工作台示例只提供精选摘录。

[快速启动](#三步启动) · [工作台预览](#真实产品长什么样) · [安装与配置](./docs/README.md) · [公开知识稿示例](./docs/examples/knowledge-draft.md)

## 你可以用它做什么

<p align="center">
  <img src="./assets/readme/use-cases.svg" width="100%" alt="快速理解长视频与播客，拆解竞品和创作者内容，并沉淀自己的本地知识库">
</p>

- **快速理解长内容**：不必完整看完视频或听完播客，先拿到结构、观点和结论。
- **做竞品拆解与内容研究**：分析创作者的选题、内容结构、论据与表达方式，为自己的创作提供研究材料。
- **沉淀个人知识库**：把分散在平台里的内容整理成可搜索、可编辑、可长期保存的本地笔记。

## 从链接到知识稿

<p align="center">
  <img src="./assets/readme/core-flow.svg" width="100%" alt="粘贴链接，使用本地模型转写音视频，再由 AI 理解内容，最后存进 Obsidian">
</p>

点击“提炼内容”后，输入框下方会显示刚提交的链接和处理进度。看到“已加入队列”就可以继续粘贴下一条。音频准备好后，如果本地识别正在处理其他内容，进度会显示“等待转写”，轮到这条时才变为“正在转写”。

<p align="center">
  <img src="./assets/readme/screenshots/task-progress.png" width="846" alt="提交单条链接后，输入框下方显示已加入队列、来源和查看任务入口">
</p>

处理完成后可以直接打开知识稿，失败时可以查看原因并重试。保持后端运行，刷新首页也能找回进行中的任务。批量提交会打开整批任务，回到首页仍能看到完成、执行和等待的条数。

### 多条链接，一起处理

打开输入框下方的“处理设置或批量添加”，直接粘贴链接或平台分享文案。系统自动提取链接、去重，每批最多 **49 条**；节目结构、说话人与校对术语放在可展开的“处理设置”里。

<p align="center">
  <img src="./assets/readme/screenshots/batch-add.png" width="672" alt="知录批量添加：直接粘贴链接或分享文案，并按需展开处理设置">
</p>

在任务页查看各条进度、筛选未完成或失败任务、单独取消或重试，并打开已经完成的结果。转写任务按本机资源排队执行。

## 本地转写，固定使用 SenseVoiceSmall

平台字幕可用时直接复用；没有完整文字的音视频，需要本地转写后才能继续总结与问答。首次使用前，建议先运行：

```powershell
.\准备完整本地转写环境.bat
```

脚本会先展示下载计划并等待确认，再根据电脑配置安装依赖，缓存 SenseVoiceSmall 与 FSMN-VAD。后端依赖与模型合计的粗略规划范围为：CPU 下载约 **1.5～3.5 GB**、预留 **4～7 GB**；NVIDIA 下载约 **3～6 GB**、预留 **8～12 GB**。这些不是实测总量，上游版本和已有缓存会影响实际体积。

### 不只是“把声音变成字”

本地识别固定使用 SenseVoiceSmall，无需选择语音模型。需要时可指定单人口播、双人访谈或多人聊天，并从术语库选择容易识别错误的人名、品牌和英文术语，交给 AI 做后续校对。

<p align="center">
  <img src="./assets/readme/screenshots/transcribe-settings.png" width="628" alt="知录处理设置：节目结构、说话人、内容标签与 AI 校对术语">
</p>

访谈和播客可以继续填写说话人姓名、角色或立场，并选择内容标签。它们不会替你编造内容，只用于帮助转写后的校对、说话人整理和结构化分析。

SenseVoiceSmall 在本机识别中文长视频、播客和多人对谈，优先使用 CUDA，也支持同一模型在 CPU 上运行。系统不切换到其他语音模型。

## Markdown 原生，适配 Obsidian

<p align="center">
  <img src="./assets/readme/markdown-obsidian.svg" width="100%" alt="知录知识稿可以进入 Obsidian 全文检索、继续建立双链，并使用 Properties 与 Callout">
</p>

导出的知识稿是普通 `.md` 文件，可以下载，也可以直接写入你选择的 Obsidian Vault：

- 用 **YAML Properties** 保存平台、作者、来源、关键词和处理日期；
- 用层级标题和原生 **Callout** 保留内容结构与重点摘录；
- 进入 Vault 后即可全文检索，并可继续添加 `[[双链]]`，把一条内容接进自己的知识网络；
- 即使以后不再使用知录或 Obsidian，文件仍能在其他 Markdown 编辑器中继续维护。

> [!NOTE]
> 当前导出不会自动生成双链；知录负责生成结构化 Markdown，双链关系由你在 Obsidian 中继续建立。

## 一份内容，继续整理

<p align="center">
  <img src="./assets/readme/evidence-workbench.svg" width="100%" alt="同一份内容可以继续生成结构化总结、AI 内容问答、思维导图，以及 AI 候选、手动摘录和我的整理">
</p>

不只生成一份总结。关键观点有可靠关联时可以就地查看当前转写稿中的原文依据，再把观点带入内容问答追问适用条件；也可以展开思维导图，或从原文与 AI 候选中把真正有用的内容加入“我的整理”。

## 真实产品长什么样

总结、思维导图、内容问答和内容文本四个视图顶部都有两个并排的导出按钮。**导出转写全文**保存当前完整转写稿（`.txt`），**导出知识稿**保存结构化总结和「我的整理」（`.md`）。如果原文来自平台字幕、公开笔记或精选摘录，TXT 按钮会标明实际内容。

![知录总结工作台：公开推荐内容的结论、观点与两种导出入口](./assets/readme/screenshots/summary.png)

<details>
  <summary><strong>展开查看原文、我的整理与思维导图</strong></summary>
  <br>

  总结按观点展开，把理由、例子和适用条件写在一起。篇末可有一段独立的“启发与判断 · AI”。有关联的观点可查看原文依据，但关联不代表外部事实已经核实。

  ### 原文与我的整理

  ![知录原文工作台：公开推荐内容的精选摘录、AI 候选与我的整理](./assets/readme/screenshots/transcript.png)

  用关键词搜索可以定位原文。导出 TXT 时会保留当前稿件的全部内容，搜索条件不会截短文件。AI 候选不会自动进入知识稿；你可以边读边把重点加入“我的整理”，继续编辑，再导出最新内容。

  ### 交互式思维导图

  ![知录交互式思维导图：公开推荐内容的主题与知识结构](./assets/readme/screenshots/mindmap.png)

  点击分支文字或圆点即可展开和收起，也可以用 Tab 选中分支，再按 Enter 或空格。拖动画布可平移，滚轮可缩放。Mac 触控板支持双指平移和捏合缩放。右上角可重置视图或进入全屏，按 Esc 退出。
</details>

## 核心能力

| 能力 | 当前实现 |
|---|---|
| 多平台链接解析 | B 站、小红书、抖音、小宇宙，以及其他 yt-dlp 可识别来源的实验支持 |
| 内容整理 | 从链接生成结构化总结，并保留来源信息 |
| 后台与批量任务 | 连续提交单条、每批 1～49 条链接、进度恢复、取消、重试与结果回看 |
| 本地模型转写 | 固定使用 SenseVoiceSmall，支持 CUDA 与 CPU |
| AI 校对术语库 | 转写前选择人名、品牌、缩写和专业术语；只影响 AI 校对，不污染原始识别稿 |
| 结构化工作台 | 总结、观点原文核对、就地追问、交互导图、时间轴原文与我的整理 |
| 跨档案搜索 | 在本地按标题、作者、原文和已保存整理检索，点开命中片段可查看上下文 |
| 本地知识归档 | SQLite 本地历史、普通 Markdown 下载、Obsidian Vault 写入 |
| 辅助媒体保存 | 在“来源与下载”中提供原视频下载；部分格式由 ffmpeg 合并音视频 |

### 找回听过的一句话

在首页「最近档案」下输入一句话中的几个字，按回车。结果按档案分组，可以只看原文或「我的整理」。点击片段就能回到所在段落，查看前后文。搜索覆盖整个本地内容库，超出最近列表的旧节目也能找到。只做逐段关键词匹配，不调用 AI。

手动框选带时间的原文后，「我的整理」和导出的 Markdown 都会显示原片段的起止时间。点击有下划线的片段时间可回到当前原文。同一句话出现在不同时间会分别保留。时间用于回听，编辑后的笔记仍是你的整理。公开节目简介和 AI 候选没有手动框选的时间标记。

## 三步启动

**1. 准备环境**　在 Windows 10 / 11 上安装 Python 3.11 或更高版本（推荐 64 位 3.13）。请勾选添加到 PATH，在终端输入 `python --version` 检查。

**2. 下载并启动**　在 [Releases](https://github.com/Enzo19150326743/zhilu/releases/latest) 选择 `zhilu-<版本>-windows.zip`，完整解压到可写的新文件夹，双击 `启动网站.bat`。首次启动需联网安装 Python 依赖。

包内含预构建网页、FastAPI 后端源码、公开示例、启动与配置脚本、许可和使用说明。日常使用免装 Node.js。完整本地转写需另备 FFmpeg 和模型。抖音实验功能还需 Node.js 22 和 Edge 或 Chrome，并在 `frontend` 目录执行 `npm ci --omit=dev`。GitHub 的 Source code 压缩包适合开发，需要 Node.js 构建网页。

**3. 配置 AI**：首次双击 `启动网站.bat` 且本机还没有 `backend/.env` 时，会自动弹出一个 Windows 配置窗口；它不是网页弹窗。

> [!IMPORTANT]
> **真实的 AI 总结、内容问答与 AI 校对需要你自己的 API Key。** 在首次弹出的本机窗口里选择服务商并填写 Key；保存后自动写入 `backend/.env`，不会进入网页前端，也不会提交到 Git。

<p align="center">
  <img src="./assets/readme/api-setup.svg" width="100%" alt="首次启动时配置自己的 AI 服务商、API Key 和模型，保存到本机 backend/.env">
</p>

如果暂时跳过，链接解析、本地历史、已安装模型的本地语音识别和 Markdown 导出仍可使用；总结与问答使用基础降级结果，转写稿保留原始识别文本。首次启动后，这个窗口不会反复自动出现；需要修改时双击 `配置 AI.bat` 重新打开。

启动器会创建项目虚拟环境，启动本地后端和网页，自动打开 `http://127.0.0.1:3000`。运行期间保留两个服务窗口。升级前先关掉服务，备份 `backend/data` 和 `backend/.env`，请勿上传这些私人文件。

> [!NOTE]
> 本地转写、历史库和 Obsidian 写入依赖 FastAPI 后端。请从启动器进入，直接打开 HTML 文件无法使用完整功能。

完整的安装、手动启动与 GPU 可选加速步骤见 [安装指南](./docs/installation.md)。

## 支持范围

| 来源 | 当前支持 | 边界 |
|---|---|---|
| B 站公开视频 | 内容整理、平台字幕、本地转写、辅助下载 | 清晰度取决于平台公开结果与账号权限 |
| 小红书公开视频 | 元数据、作者、封面、本地转写、辅助下载 | 当前只承诺公开的视频笔记页面 |
| 抖音公开视频 | 元数据、实验解析、AI 转写、辅助下载 | 平台页面变化可能影响解析稳定性 |
| 小宇宙公开单集 | 内容整理、本地语音识别 | 当前只承诺公开单集链接 |
| 其他 yt-dlp 来源 | 实验支持 | 不承诺所有站点长期可用 |

当前支持手动添加 1～49 条公开链接批量处理，但不包含频道／整档自动采集、浏览器插件、向量 RAG、付费或受限内容处理。

> [!IMPORTANT]
> 知录只处理你有权访问和分析的公开内容，不支持 DRM、付费、私密或受限媒体，也不提供绕过平台限制的能力。

本地优先不等于完全离线：解析媒体需要访问来源平台，启用 AI 总结、问答和校对后会向你配置的服务商发送相关文本。详见 [安全说明](./SECURITY.md)。

更多使用说明见 [文档导航](./docs/README.md)，包括安装、配置、Obsidian 导出和常见问题。

发布前可运行本地敏感信息检查：

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\scripts\check-public-release.ps1
```

## 开发

源码开发建议使用 Python 3.13 和 Node.js 22。可以从 GitHub 下载源码，也可以用 `git clone https://github.com/Enzo19150326743/zhilu.git` 获取代码。在源码根目录双击 `启动网站.bat` 可启动开发服务器。手动启动方法如下。

```powershell
# 后端
cd backend
python -m venv .venv
.\.venv\Scripts\python.exe -m pip install -r requirements-dev.txt
.\.venv\Scripts\python.exe -m uvicorn app.main:app --reload --host 127.0.0.1 --port 8000

# 前端（另开终端）
cd frontend
npm ci
npm run dev
```

最相关的本地检查：

```powershell
cd backend
.\.venv\Scripts\python.exe -m unittest discover -s tests -v
cd ..
cd frontend
npm run test:helpers
npm run build
```

在 Windows 上，Actions 会扫描公开文件，运行后端单测、前端辅助测试，构建网页并生成用户包。解压后会实际启动后端检查版本与内置示例，检查启动脚本和模型下载计划，并用模拟 API 对解压后的网页运行 Chromium 桌面测试。测试不下载模型或访问真实媒体。查看[自动发布](.github/RELEASE.md)了解如何验包和发布。

当前目标与功能边界见 [产品说明](./docs/product.md)，项目入口见 [代码地图](./docs/code-map.md)，贡献方式见 [CONTRIBUTING.md](./CONTRIBUTING.md)。

```text
frontend/       页面、组件、状态与浏览器测试
backend/        API、媒体适配、本地转写、任务与存储
assets/readme/  README 插图与当前版本截图
docs/           使用指南、架构、示例与研究资料
scripts/        启动、配置、模型准备与发布检查
.local/         本机工具、凭据与浏览器资料（不进入 Git）
evaluation/     本地历史评测证据（不进入 Git）
output/         调试输出（不进入 Git）
```

截图素材与复现方式见 [README 素材说明](./assets/readme/README.md)。

---

<p align="center">
  <a href="./LICENSE">MIT License</a> ·
  <a href="./CREDITS.md">致谢与来源</a> ·
  <a href="./SECURITY.md">安全说明</a> ·
  <a href="./CONTRIBUTING.md">参与贡献</a>
</p>
