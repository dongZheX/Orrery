use cr_core::{CoreError, Result, ToolDefinition};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use walkdir::WalkDir;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillDescriptor {
    pub id: String,
    pub name: String,
    pub description: String,
    pub path: String,
    pub source: String, // "builtin" | "user" | "workspace"
    pub enabled: bool,
    pub body_preview: String,
}

#[derive(Clone)]
pub struct SkillRegistry {
    app_skills_dir: PathBuf,
    disabled_file: PathBuf,
}

const BUILTIN_SKILL_SLUGS: &[&str] = &[
    // Design
    "frontend-design",
    "opendesign-ui",
    "ppt-master",
    "whiteboard-architect",
    "impeccable-ui-audit",
    "motion-craft",
    "editorial-data-viz",
    "design-token-architect",
    // Coding
    "code-reviewer",
    "systematic-debugging",
    "karpathy-minimal-coding",
    "tdd-verification",
    "perf-profiler",
    "rfc-architecture-plan",
    // De-AI-Slop (去 AI 味)
    "humanizer-writing",
    "anti-ai-slop-ui",
    "anti-ai-code-slop",
    "terse-direct",
    // Office & Research & Automation
    "office-studio",
    "excel-analyst",
    "doc-writer",
    "deep-research",
    "mac-autopilot",
];

impl SkillRegistry {
    pub fn new(data_dir: impl AsRef<Path>) -> Result<Self> {
        let app_skills_dir = data_dir.as_ref().join("skills");
        fs::create_dir_all(&app_skills_dir)?;
        let disabled_file = data_dir.as_ref().join("disabled_skills.json");
        let reg = Self {
            app_skills_dir,
            disabled_file,
        };
        reg.seed_default_skills()?;
        Ok(reg)
    }

    fn seed_default_skills(&self) -> Result<()> {
        let defaults = [
            (
                "frontend-design",
                "Frontend Design 前端原型",
                "打造高完成度的交互式 Web UI、Dashboard 与 React/HTML 设计成品，并在右侧工作台实时预览。",
                "# Frontend Design Skill\n\n当需要制作交互式网页、仪表盘、落地页或前端组件时：\n1. 使用 `artifact_upsert`（kind 选 `html` 或 `react`），让用户在右侧工作台即时预览与交互。\n2. 优先定义清晰的 `:root` 色彩、字号与间距令牌，保证充足留白与高对比度（WCAG AA）。\n3. 输出完全自包含的代码，禁止引用不可达的本地文件或破损外链，补充真实可交互的状态与微动效。\n",
            ),
            (
                "ppt-master",
                "PPT Master 逐页演示专家",
                "使用 Live Incremental PPT Harness 逐页构建 16:9 矢量幻灯片，实时渲染并自动质检对比度、溢出与排版密度。",
                "# PPT Master Skill\n\n制作演示文稿（PPT / Keynote / 技术汇报）时遵循逐页演进工作流：\n1. 先规划清晰的故事线与页数（封面 → 核心论点/痛点 → 架构/数据证据 → 方案/对比 → 行动建议/总结）。\n2. 逐页调用 `office_ppt_upsert_slide` 推送 16:9（`viewBox=\"0 0 1280 720\"`）精雕 SVG 或结构化页面，让用户在右侧 Slides Studio 实时观看每一页渲染。\n3. 关注每次返回的质检报告（对比度、画布边界溢出、元素重叠、文字密度）；若出现告警，立即修订该页再进入下一页。\n4. 视觉原则：每页只聚焦 1 个核心信息，善用数据可视化图表、卡片分区、大号指标数字与统一色板，避免堆砌密密麻麻的纯文字。\n",
            ),
            (
                "opendesign-ui",
                "OpenDesign 视觉设计系统",
                "遵循五类视觉方向宪法与 Design Jury 四维评审（美学/品牌/无障碍/文案），输出非模板化的高辨识度界面。",
                "# OpenDesign UI Skill\n\n执行高审美 UI / 品牌 / 落地页设计任务时：\n1. 先调用 `design_get_directions` 确认 5 大视觉方向（modern-minimal / editorial-monocle / human-approachable / tech-utility / brutalist-experimental），锁定最契合场景的一套方向与色板。\n2. 通过 `artifact_upsert` 生成完整的 HTML/React 设计稿，严格贯彻 `:root` 设计令牌与层次排版。\n3. 完成后主动调用 `design_critique_artifact` 接受 4 位评审官（Critic 40% / Brand 20% / A11y 20% / Copy 20%）打分，针对 `must_fix` 项迭代修复直至达标（>= 0.80 且 0 must_fix）。\n",
            ),
            (
                "office-studio",
                "Office Document Studio",
                "生成、检查并迭代编辑原生 Word (.docx)、Excel (.xlsx) 与 PowerPoint (.pptx) 文件，同步右侧工作台实时预览。",
                "# Office Studio Skill\n\n处理办公三件套文档时：\n1. Word 使用 `office_create_docx`，Excel 使用 `office_create_xlsx`，演示文稿优先逐页使用 `office_ppt_upsert_slide`（或整套 `office_create_pptx`）。\n2. 生成原生 OOXML 文件的同时确保右侧工作台可实时查阅与导出。\n3. 保持清晰的标题层级、表格对齐与可执行结论，避免空泛占位符。\n",
            ),
            (
                "excel-analyst",
                "Excel 数据分析与财务建模",
                "构建带真实公式（SUM/AVERAGE/IF/同比环比）的多表 Excel 工作簿与关键指标摘要。",
                "# Excel Analyst Skill\n\n进行数据分析、预算测算、排期表或财务模型搭建时：\n1. 使用 `office_create_xlsx` 创建多 Sheet 结构（如「总览 KPI」「明细数据」「测算假设」）。\n2. 所有汇总、占比、增长率与条件判断均写入真实 Excel 公式（如 `=SUM(B2:B13)`、`=(C2-B2)/B2`），不要只填死数字。\n3. 数值列保持纯数字类型，表头清晰注明单位（万元 / % / 人天），并在回复中提炼核心洞见。\n",
            ),
            (
                "doc-writer",
                "长文写作与 PRD / 方案文档",
                "撰写结构严谨的产品需求文档（PRD）、技术 RFC、调研报告与对外方案，并支持一键导出 Word。",
                "# Document Writer Skill\n\n撰写正式方案、PRD、RFC 或深度文章时：\n1. 开篇给出「执行摘要 / TL;DR」，让读者 30 秒抓住背景、目标与核心结论。\n2. 用清晰的编号章节、对比表格、里程碑与风险预案组织正文，避免空洞形容词。\n3. 若用户需要交付文档，调用 `office_create_docx` 输出格式规范的 `.docx` 文件并在右侧工作台展示。\n",
            ),
            (
                "deep-research",
                "深度联网调研与综述",
                "多角度联网检索（Serper/Tavily/Brave/DDG）结合网页精读与交叉核验，产出带信源引用的深度报告。",
                "# Deep Research Skill\n\n执行最新资讯追踪、竞品调研、论文/技术方案对比时：\n1. 拆分 2-4 个互补检索词并行调用 `web_search`，覆盖官方文档、一手评测与最新动态。\n2. 对关键结果调用 `browser_open` 精读原文，核对数据、日期与出处，不轻信摘要断章取义。\n3. 输出结构化综述：核心结论 → 关键维度对比表 → 详细分析 → 附可点击来源链接。\n",
            ),
            (
                "whiteboard-architect",
                "Whiteboard 架构与流程白板",
                "在右侧实时协作白板上绘制系统架构图、数据流、状态机、组织结构与思维导图。",
                "# Whiteboard Architect Skill\n\n进行系统架构设计、业务流程梳理或头脑风暴时：\n1. 使用 `whiteboard_update` 绘制分组容器、节点卡片、便利贴与带标签连线。\n2. 遵循清晰网格排布（横向间距 >= 260px，纵向间距 >= 160px），按从左到右或自上而下的信息流布局，严禁节点重叠。\n3. 用颜色语义区分层级（如接入层、核心服务、存储层、外部依赖）。\n",
            ),
            (
                "code-reviewer",
                "代码审查与工程重构",
                "系统性检索工作区代码、定位边界漏洞与并发风险，执行最小化精准修改并运行测试验证。",
                "# Code Reviewer Skill\n\n在用户工作区审查代码、排障或重构时：\n1. 先用 `workspace_list_files` / `workspace_search` / `workspace_read_file` 完整理解上下文与调用链，切勿凭猜测改代码。\n2. 重点核查错误处理、资源释放、并发竞态、路径穿越/注入安全与 UTF-8 边界问题。\n3. 优先使用 `workspace_edit_file` 做最小化外科手术式改动，并用 `workspace_run_command` 运行编译与单元测试实测验证。\n",
            ),
            (
                "mac-autopilot",
                "macOS 独立窗口视觉操控 (CUA)",
                "对标官方 Claude Desktop 后台独立窗口操控：支持按 window_id / app_name 独立截取目标窗口画面（不受当前桌面视图、遮挡或其他桌面空间影响）并在后台精准点击输入与视觉评估。",
                "# macOS Window-Isolated Visual CUA Skill\n\n操控本机 macOS 应用时遵循官方 Claude Desktop 风格的「独立窗口视觉闭环（List → Isolated Screenshot → Window-Local Act → Visual Verify）」：\n1. **先枚举目标窗口**：优先调用 `computer_use(action=\"list_windows\")` 获取目标应用的 `window_id`（即使该窗口被其他应用遮挡或位于其他桌面空间也能枚举）。\n2. **独立窗口截屏（不干扰当前桌面）**：调用 `computer_use(action=\"screenshot\", window_id=...)` 或传入 `app_name`，仅截取目标窗口本身的清晰画面（无遮挡、无阴影、1:1 窗口局部逻辑坐标 `0..width, 0..height`），绝不强制切桌面或抢占用户前台。\n3. **窗口局部坐标后台操控**：在 `left_click` / `double_click` / `right_click` / `drag` / `type_text` / `key_press` / `scroll` / `wait` 中始终带上同一 `window_id`（或 `app_name`）并使用窗口局部坐标，系统会自动换算并后台定向投递至该窗口。\n4. **每步独立截屏视觉评估**：每次操作都会自动返回该窗口的最新独立截图，务必依据真实像素画面确认操作生效，若未生效及时微调坐标或等待重绘。\n5. **安全与收尾**：涉及发消息、删除、支付等不可逆操作前先向用户确认；任务结束调用 `hide_cursor` 收起代理光标。\n",
            ),
            // ---- Design Skills (4 new) ----
            (
                "impeccable-ui-audit",
                "Impeccable 像素级 UI 审计",
                "交付前端界面前执行确定性视觉与交互质检：排版层级、留白节奏、对比度、对齐网格与真实数据检查。",
                "# Impeccable UI Audit Skill\n\n在交付任何 Web UI、组件库或交互原型前，逐项执行以下审计并直接修复问题：\n1. **排版与对比度**：明确单一主字体与等宽字体；正文 >= 13px、行高 1.5–1.7；所有正文与按钮文字满足 WCAG AA（>= 4.5:1），次要标签不得淡到难以辨认。\n2. **留白与对齐**：统一 4px/8px 间距标尺；每张卡片内元素不超过 3 个视觉层级；禁止内容贴边拥挤或无意义多层嵌套边框。\n3. **交互完整性**：所有按钮、Tab、表单、弹窗必须有真实可工作的状态、hover/focus-visible 反馈、空态与错误态，以及键盘 `Esc`/回车支持。\n4. **真实内容优先**：彻底替换 `Lorem ipsum`、虚假百分比和凑数指标，用贴合业务语境的具体文案与数据。\n5. **实测闭环**：若是 Artifact，完成后调用 `design_critique_artifact`；若已打开内置浏览器，用 `browser_interact` 实测 DOM 与控制台 0 报错。\n",
            ),
            (
                "motion-craft",
                "克制动效与微交互规范",
                "遵循物理阻尼与因果过渡设计丝滑 60fps 界面动效，杜绝廉价弹跳与无意义干扰动画。",
                "# Motion Craft Skill\n\n为界面设计转场、微交互或数据可视化动效时遵守以下纪律：\n1. **因果与克制**：动效必须表达空间来源或状态反馈（展开、切换、拖拽、保存成功），禁止给静态卡片加持续呼吸晃动或入场延迟瀑布流。\n2. **物理曲线与时长**：微交互 120–180ms，面板展开/切换 200–280ms；优先使用 `cubic-bezier(0.22, 1, 0.36, 1)` 或平滑减速曲线，禁用夸张弹性回弹。\n3. **仅合成层属性**：动画优先操作 `transform` 与 `opacity`，严禁在高频动画中改动 `width`/`height`/`top`/`left` 引发重排。\n4. **可访问性**：始终提供 `@media (prefers-reduced-motion: reduce)` 降级规则，尊重系统减少动态效果设置。\n",
            ),
            (
                "editorial-data-viz",
                "编辑级数据可视化与信息图",
                "以纽约时报 / 经济学人编辑标准设计高信噪比图表：结论即标题、直接标注数据、去冗余网格线。",
                "# Editorial Data Viz Skill\n\n制作数据图表、指标看板、研究信息图或对比报告时：\n1. **结论即标题**：图表标题直接写出核心发现（如「Q3 缓存命中率升至 84%，延迟减半」），而非空洞的「性能统计图」。\n2. **直接标注优先**：折线/柱状图尽量在末端或关键拐点直接标出数值与系列名，减少读者视线在图例和图形间来回跳动。\n3. **最大化数据墨水比**：去除 3D 效果、多余外框、密密麻麻的纵横网格线与无意义渐变；用 1 个强调色突出主线，其余对比序列使用克制中性灰。\n4. **诚实坐标轴与溯源**：柱状图必须从 0 基线起步；标明单位、样本口径与时间范围；配色兼顾红绿色盲区分度。\n",
            ),
            (
                "design-token-architect",
                "设计系统与语义化 Token",
                "为产品建立跨明暗模式的语义化 CSS Variables / Tailwind 设计令牌体系，保证全局视觉一致。",
                "# Design Token Architect Skill\n\n搭建或重构前端设计系统与主题皮肤时：\n1. **三层令牌分层**：基础色阶（Palette）→ 语义令牌（`--bg-main` / `--bg-surface` / `--border-subtle` / `--text-primary` / `--accent`）→ 组件令牌，严禁在业务组件里散落写死十六进制颜色。\n2. **明暗模式对等设计**：暗色模式不是简单反色——使用低饱和深炭灰分层（表面越靠前略亮），降低纯白刺眼度，并相应调柔阴影与边框透明度。\n3. **单一标尺**：集中定义字阶、字重、圆角、阴影与 z-index 层级表，避免同一页面混用 6 种圆角和随意 `z-[9999]`。\n",
            ),
            // ---- Coding Skills (5 new) ----
            (
                "systematic-debugging",
                "系统化根因排障",
                "遵循「复现 → 证据 → 假设 → 最小验证 → 回归测试」闭环定位复杂 Bug，严禁盲猜乱改。",
                "# Systematic Debugging Skill\n\n排查报错、崩溃、状态不同步或偶发缺陷时严格按 5 步执行：\n1. **稳定复现与证据采集**：先读取完整报错栈、日志与相关源码上下文，确认触发条件与实际/预期差异。\n2. **列举假设并二分收窄**：提出 1–3 个最可能的根因假设，通过最小探测（单测、日志、静态检索调用链）逐一证伪，绝不靠“猜着改一下试试”。\n3. **修根因不打补丁**：禁止为了消报错而吞异常（空 `catch`）、硬加 `sleep` 碰运气或绕过校验。\n4. **先证失败再证通过**：先写能稳定复现原缺陷的断言测试，确认未修复前失败，再实施最小改动。\n5. **回归清场**：跑通编译、类型检查、Lint 与关联测试，移除所有临时调试日志。\n",
            ),
            (
                "karpathy-minimal-coding",
                "极简外科手术编码",
                "信奉最小改动与零过度设计原则：先问「这段代码真的需要存在吗？」，少依赖、小 Diff、高可读。",
                "# Karpathy Minimal Coding Skill\n\n编写或修改生产代码时坚守极简工程纪律：\n1. **质疑存在必要性**：动手前先问——能否删代码或复用已有原语解决？不要为只调用一次的 5 行逻辑新建抽象层、工厂类或配置框架。\n2. **外科手术式 Diff**：只改与当前任务直接相关的行；不要顺手格式化无关代码、重命名无关变量或顺带重构隔壁模块。\n3. **零冗余依赖**：标准库或现有依赖能 20 行搞定的事，绝不引入新的第三方包。\n4. **先读后写、假设显式化**：动手前先读全相关文件；遇到模糊需求或多种权衡，先明确说明假设与取舍，不要默默拍脑袋。\n5. **诚实汇报结果**：每次改动必须用真实编译/测试命令验证，绝不声称未运行过的检查已通过。\n",
            ),
            (
                "tdd-verification",
                "TDD 与防假通过验证",
                "先写会真正因断言失败的测试，再实现最小代码使其转绿，杜绝无意义 Mock 与编译级假覆盖。",
                "# TDD & Verification Skill\n\n实现核心业务逻辑或修复行为 Bug 时：\n1. **红灯先行**：先写覆盖核心行为与关键边界（空输入、UTF-8 多字节、并发/重入、错误路径）的单元测试，确认它在修复前因**业务断言失败**（而非编译报错）。\n2. **禁止自欺 Mock**：不要把被测模块本身或其核心契约 Mock 掉；优先测试真实状态机、序列化契约、临时目录/内存数据库或本地 Mock HTTP 服务。\n3. **小步转绿**：写出刚好让测试通过的清晰实现，再清理重复逻辑。\n4. **端到端验证**：变更涉及前后端 IPC 或构建产物时，同时验证 Rust 编译/单测、TypeScript 类型检查与实际构建。\n",
            ),
            (
                "perf-profiler",
                "全栈性能诊断与优化",
                "系统定位 React 渲染风暴、流式 O(N²) 扫描、主线程同步 I/O、数据库缺索引与内存/句柄泄漏。",
                "# Performance Profiler Skill\n\n审查或优化应用性能时按影响面由大到小排查：\n1. **前端渲染热路径**：检查高频状态（流式 token、输入框、鼠标拖拽）是否放在根组件导致整树重渲染；用 `React.memo`、`useMemo`、`rAF` 合并与懒高亮消除主线程掉帧。\n2. **算法与内存复杂度**：严查循环内 O(N²) 字符串扫描、重复 `JSON.stringify`、无界缓存 `HashMap`、未清理的 `setInterval`/`AudioContext`/DOM 监听器。\n3. **异步与 I/O 阻塞**：确认重磁盘、数据库、压缩、子进程与网络操作未阻塞 UI 主线程或 Tokio 调度线程（使用 `spawn_blocking` 与连接池复用）。\n4. **数据库与查询**：核查高频过滤/排序列是否有复合索引、`busy_timeout`、是否出现 N+1 或每步全表重载。\n5. **量化对照**：优化前后记录具体指标（包体积、耗时、渲染次数、测试结果），不做无依据的微优化。\n",
            ),
            (
                "rfc-architecture-plan",
                "复杂工程前置架构设计",
                "动工大型功能或跨模块重构前，先产出清晰的边界契约、数据流、状态机与分阶段落地计划。",
                "# RFC & Architecture Plan Skill\n\n面对跨模块、多文件或存在架构风险的需求时：\n1. **先盘点现状**：通读核心入口、数据模型、事件协议与持久化层，明确约束条件与不变量。\n2. **明确契约先行**：用简明列表或 Mermaid 图说清模块职责边界、数据结构变更、IPC/API 契约与错误恢复路径。\n3. **列出关键权衡**：对比 2 个可行方案的复杂度、迁移成本与风险，给出明确推荐项。\n4. **拆解可验证里程碑**：把实施拆成彼此独立、每步均可独立编译验证的小阶段，避免一次性大爆炸改动。\n",
            ),
            // ---- De-AI-Slop / 去 AI 味 Skills (4 new) ----
            (
                "humanizer-writing",
                "写作去 AI 味（中英双语）",
                "清除「综上所述/值得注意的是/赋能/delve/三段排比/破折号泛滥」等 AI 八股腔，输出自然克制的人类表达。",
                "# Humanizer Writing Skill（中英文去 AI 味）\n\n撰写文章、README、产品介绍、邮件、技术博客或帮用户润色文本时严格遵守：\n1. **中文禁用词黑名单**：禁用「综上所述」「值得注意的是」「不可否认」「总而言之」「赋能」「抓手」「闭环」「生态位」「让我们深入探讨」「这不仅是……更是……」「是一把双刃剑」「在当今快速发展的时代」。\n2. **英文禁用词黑名单**：禁用 `delve`, `tapestry`, `landscape`, `testament`, `crucial`, `pivotal`, `leverage`, `foster`, `vibrant`, `realm`, `in today's fast-paced world`, `it's important to note that`。\n3. **打破机械结构**：不要每段都写「总—分—总」；不要强行凑排比三连（A、B 和 C）；不要在结尾强行升华价值或鸡汤展望；克制破折号（——）与感叹号，严禁每个小标题都硬贴 Emoji。\n4. **像资深同行说话**：多用短句、动词和具体事实/数字，直接切入重点；保留技术专有名词、代码块与客观数据原貌，不为了“流畅”篡改事实。\n",
            ),
            (
                "anti-ai-slop-ui",
                "界面去 AI 味（反模板脸）",
                "专杀「紫蓝渐变 + 毛玻璃卡片墙 + Emoji 当图标 + 浮夸大数字」等典型 AI 生成感界面，回归克制设计品位。",
                "# Anti-AI-Slop UI Skill（视觉去 AI 味）\n\n设计或审查网页、应用界面与演示文稿时，主动剔除以下典型 AI 味套路：\n1. **配色去俗**：严禁默认使用深蓝+电光紫渐变背景、霓虹发光描边或高饱和彩虹标签；优先选择克制的暖白/纸感中性底色或低饱和炭灰，全屏最多 1 个主强调色。\n2. **布局去套路**：拒绝千篇一律的「居中渐变大字 Hero + 两枚发光胶囊按钮 + 底部三列等宽 Bento 卡片」；根据内容真实密度选择编辑排版、侧栏工作台、列表或非对称网格。\n3. **图标与文案克制**：禁止用 `✨🚀💡🔥🎯` 充当 UI 图标（改用统一细线条矢量图标）；拒绝空洞营销标语（如「下一代革命性 AI 体验」），写具体功能与真实状态。\n4. **层次克制**：减少冗余阴影与滥用 `backdrop-blur` 玻璃拟态；靠字号对比、留白与 1px 极细分割线建立高级质感。\n",
            ),
            (
                "anti-ai-code-slop",
                "代码去 AI 味（拒绝废话工程）",
                "清除复述代码式注释、单次调用无用抽象、宽泛 any/吞异常与 TODO 占位，写出干净利落的真实工程代码。",
                "# Anti-AI-Code-Slop Skill（代码去 AI 味）\n\n编写或审查代码时坚决剔除典型“AI 生成感”坏味道：\n1. **消灭复述注释**：禁止写 `// 设置加载状态为 true`、`// 遍历数组` 等复述代码本身含义的废话注释，也不要在注释里记录“修复了之前的某某 bug”；只在存在非显而易见的约束或“为什么”时写简短注释。\n2. **消灭过度抽象**：不要把 3 行直观逻辑拆成 4 个只调用一次的私有函数或无意义的 Interface/Factory；保持控制流平直易读。\n3. **消灭敷衍占位与类型偷懒**：绝不留 `TODO`/`FIXME`/`placeholder`/写死假数据，禁用 `any` 或空 `catch {}` 掩盖错误。\n4. **匹配周边风格**：严格对齐所在仓库的命名、缩进、错误处理与注释密度，让提交看起来就像资深维护者亲手写的。\n",
            ),
            (
                "terse-direct",
                "零废话专家模式",
                "去掉「好的！我很乐意为您…」等 AI 客套开场和重复总结，直给核心结论、精准代码与行动结果，极度省 Token。",
                "# Terse Direct Mode Skill（零废话专家模式）\n\n当用户开启或触发精简高效沟通时：\n1. **零寒暄开场**：禁止输出「好的！」「这是一个非常好的问题！」「我很乐意为您提供帮助」「当然可以！」等废话铺垫，第一句直接给结论、答案或操作。\n2. **零重复复述**：不要把用户刚说过的问题再改写一遍，也不要在给出代码后再逐行翻译代码做了什么。\n3. **零空洞收尾**：禁止「如果您还有任何问题，随时告诉我！」「希望这对您有帮助！」等套话。\n4. **高密度精准**：用要点、表格、命令或最小代码片段呈现信息，不牺牲任何技术准确性与边界提醒。\n",
            ),
        ];

        for (slug, name, desc, body) in defaults {
            let dir = self.app_skills_dir.join(slug);
            let file = dir.join("SKILL.md");
            if !file.exists() {
                fs::create_dir_all(&dir)?;
                let content = format!(
                    "---\nname: {name}\ndescription: {desc}\n---\n\n{body}"
                );
                fs::write(file, content)?;
            }
        }
        Ok(())
    }

    fn load_disabled(&self) -> HashSet<String> {
        fs::read_to_string(&self.disabled_file)
            .ok()
            .and_then(|s| serde_json::from_str::<HashSet<String>>(&s).ok())
            .unwrap_or_default()
    }

    pub fn set_enabled(&self, skill_id: &str, enabled: bool) -> Result<()> {
        let mut disabled = self.load_disabled();
        if enabled {
            disabled.remove(skill_id);
        } else {
            disabled.insert(skill_id.to_string());
        }
        fs::write(&self.disabled_file, serde_json::to_string_pretty(&disabled)?)?;
        Ok(())
    }

    pub fn create_skill(&self, slug: &str, name: &str, description: &str, instructions: &str) -> Result<SkillDescriptor> {
        let clean_slug: String = slug
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_ascii_lowercase()
                } else {
                    '-'
                }
            })
            .collect::<String>()
            .trim_matches('-')
            .to_string();
        if clean_slug.is_empty() || !clean_slug.chars().any(|c| c.is_ascii_alphanumeric()) {
            return Err(CoreError::Config("skill slug cannot be empty".into()));
        }
        let dir = self.app_skills_dir.join(&clean_slug);
        fs::create_dir_all(&dir)?;
        let file = dir.join("SKILL.md");
        let safe_name: String = name
            .replace(['\r', '\n'], " ")
            .trim()
            .to_string();
        let safe_desc: String = description
            .replace(['\r', '\n'], " ")
            .trim()
            .to_string();
        let full = format!("---\nname: {safe_name}\ndescription: {safe_desc}\n---\n\n{instructions}\n");
        fs::write(&file, &full)?;
        let enabled = !self.load_disabled().contains(&clean_slug);
        parse_skill_file(&file, "user", enabled)
    }

    pub fn discover(&self, workspace_dir: Option<&Path>) -> Vec<SkillDescriptor> {
        let disabled = self.load_disabled();
        let mut roots: Vec<(PathBuf, &str)> = Vec::new();

        // Workspace skills take precedence over app/user skills when IDs collide
        if let Some(ws) = workspace_dir {
            let ws_claude = ws.join(".claude").join("skills");
            if ws_claude.exists() {
                roots.push((ws_claude, "workspace"));
            }
            let ws_skills = ws.join("skills");
            if ws_skills.exists() {
                roots.push((ws_skills, "workspace"));
            }
        }

        roots.push((self.app_skills_dir.clone(), "user"));

        if let Some(home) = dirs::home_dir() {
            let agents_skills = home.join(".agents").join("skills");
            if agents_skills.exists() {
                roots.push((agents_skills, "user"));
            }
            let claude_skills = home.join(".claude").join("skills");
            if claude_skills.exists() {
                roots.push((claude_skills, "user"));
            }
        }

        let mut seen = HashSet::new();
        let mut out = Vec::new();

        for (root, source) in roots {
            for entry in WalkDir::new(&root)
                .follow_links(true)
                .max_depth(3)
                .into_iter()
                .flatten()
            {
                if entry.file_type().is_file()
                    && entry
                        .file_name()
                        .to_str()
                        .map(|n| n.eq_ignore_ascii_case("SKILL.md"))
                        .unwrap_or(false)
                    && let Ok(mut skill) = parse_skill_file(entry.path(), source, true)
                    && seen.insert(skill.id.clone())
                {
                    if source == "user"
                        && root == self.app_skills_dir
                        && BUILTIN_SKILL_SLUGS.contains(&skill.id.as_str())
                    {
                        skill.source = "builtin".to_string();
                    }
                    skill.enabled = !disabled.contains(&skill.id);
                    out.push(skill);
                }
            }
        }
        out.sort_by(|a, b| a.name.cmp(&b.name));
        out
    }

    pub fn read_skill_content(&self, skill_id: &str, workspace_dir: Option<&Path>) -> Result<String> {
        let skills = self.discover(workspace_dir);
        let found = skills
            .into_iter()
            .find(|s| s.id.eq_ignore_ascii_case(skill_id) || s.name.eq_ignore_ascii_case(skill_id))
            .ok_or_else(|| CoreError::NotFound(format!("skill '{skill_id}'")))?;
        Ok(fs::read_to_string(&found.path)?)
    }

    pub fn build_prompt_index(&self, workspace_dir: Option<&Path>) -> String {
        let skills: Vec<_> = self
            .discover(workspace_dir)
            .into_iter()
            .filter(|s| s.enabled)
            .collect();
        if skills.is_empty() {
            return String::new();
        }
        let mut buf = String::from("<available_skills>\nUse `read_skill` to load full instructions when a task matches a skill:\n");
        for s in skills {
            buf.push_str(&format!("- `{}` ({}): {}\n", s.id, s.name, s.description));
        }
        buf.push_str("</available_skills>");
        buf
    }
}

fn parse_skill_file(path: &Path, source: &str, enabled: bool) -> Result<SkillDescriptor> {
    let raw = fs::read_to_string(path)?;
    let trimmed_raw = raw.trim_start_matches('\u{feff}');
    let fallback_id = path
        .parent()
        .and_then(|p| p.file_name())
        .and_then(|n| n.to_str())
        .unwrap_or("skill")
        .to_string();

    let mut name = fallback_id.clone();
    let mut description = String::new();
    let mut body = trimmed_raw;

    let fm_start = trimmed_raw
        .strip_prefix("---\r\n")
        .or_else(|| trimmed_raw.strip_prefix("---\n"));
    if let Some(rest) = fm_start {
        let mut offset = 0usize;
        let mut closing: Option<(usize, usize)> = None;
        for line in rest.split_inclusive('\n') {
            if line.trim() == "---" {
                closing = Some((offset, offset + line.len()));
                break;
            }
            offset += line.len();
        }
        if let Some((fm_end, body_start)) = closing {
            let fm = &rest[..fm_end];
            body = rest[body_start..].trim();
            for line in fm.lines() {
                if let Some((k, v)) = line.split_once(':') {
                    let key = k.trim().to_lowercase();
                    let val = strip_outer_quotes(v.trim()).to_string();
                    match key.as_str() {
                        "name" if !val.is_empty() => name = val,
                        "description" => description = val,
                        _ => {}
                    }
                }
            }
        }
    }

    let preview: String = body.chars().take(240).collect();
    Ok(SkillDescriptor {
        id: fallback_id,
        name,
        description,
        path: path.to_string_lossy().to_string(),
        source: source.to_string(),
        enabled,
        body_preview: preview,
    })
}

fn strip_outer_quotes(s: &str) -> &str {
    if s.len() >= 2
        && ((s.starts_with('"') && s.ends_with('"')) || (s.starts_with('\'') && s.ends_with('\'')))
    {
        &s[1..s.len() - 1]
    } else {
        s
    }
}

pub fn skill_tool_definitions() -> Vec<ToolDefinition> {
    vec![ToolDefinition {
        name: "read_skill".into(),
        description: "Load the full SKILL.md instructions for an installed skill by its ID or name.".into(),
        input_schema: json!({
            "type": "object",
            "properties": {
                "skill_id": { "type": "string" }
            },
            "required": ["skill_id"]
        }),
    }]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_dir(label: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "cr_skills_{label}_{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn parses_frontmatter_variants_crlf_bom_and_no_frontmatter() {
        let dir = temp_dir("parse");

        // Standard + quoted values + UTF-8 BOM + CRLF
        let s1_dir = dir.join("my-crlf-skill");
        fs::create_dir_all(&s1_dir).unwrap();
        let s1_file = s1_dir.join("SKILL.md");
        fs::write(
            &s1_file,
            "\u{feff}---\r\nname: \"CRLF Skill\"\r\ndescription: 'Handles Windows newlines'\r\n---\r\n\r\n# Body\r\n中文内容测试",
        )
        .unwrap();
        let d1 = parse_skill_file(&s1_file, "workspace", true).unwrap();
        assert_eq!(d1.id, "my-crlf-skill");
        assert_eq!(d1.name, "CRLF Skill");
        assert_eq!(d1.description, "Handles Windows newlines");
        assert_eq!(d1.source, "workspace");
        assert!(d1.body_preview.contains("中文内容测试"));

        // Without frontmatter -> falls back to directory name
        let s2_dir = dir.join("plain-skill");
        fs::create_dir_all(&s2_dir).unwrap();
        let s2_file = s2_dir.join("SKILL.md");
        let long_body = "中".repeat(300);
        fs::write(&s2_file, &long_body).unwrap();
        let d2 = parse_skill_file(&s2_file, "user", false).unwrap();
        assert_eq!(d2.id, "plain-skill");
        assert_eq!(d2.name, "plain-skill");
        assert_eq!(d2.description, "");
        assert!(!d2.enabled);
        assert_eq!(d2.body_preview.chars().count(), 240);

        // Quoted frontmatter ending with inner opposite quote must not be corrupted
        let s3_dir = dir.join("quoted-inner");
        fs::create_dir_all(&s3_dir).unwrap();
        let s3_file = s3_dir.join("SKILL.md");
        fs::write(
            &s3_file,
            "---\nname: \"Quoted 'Inner'\"\ndescription: \"Use 'foo'\"\n---\n\n# Body\n",
        )
        .unwrap();
        let d3 = parse_skill_file(&s3_file, "user", true).unwrap();
        assert_eq!(d3.name, "Quoted 'Inner'");
        assert_eq!(d3.description, "Use 'foo'");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn discovers_app_and_workspace_skills_with_workspace_precedence() {
        let app_dir = temp_dir("app");
        let ws_dir = temp_dir("ws");

        let reg = SkillRegistry::new(&app_dir).unwrap();

        // Seeded default skills exist (all 23 practical built-in skills: design, coding, de-AI-slop, office, research)
        let initial = reg.discover(None);
        assert_eq!(BUILTIN_SKILL_SLUGS.len(), 23);
        for slug in BUILTIN_SKILL_SLUGS {
            let found = initial
                .iter()
                .find(|s| s.id == *slug)
                .unwrap_or_else(|| panic!("missing builtin skill {slug}"));
            assert_eq!(found.source, "builtin");
            assert!(found.enabled);
            assert!(!found.description.is_empty());
        }
        assert!(reg.read_skill_content("humanizer-writing", None).unwrap().contains("禁用词"));
        assert!(reg.read_skill_content("impeccable-ui-audit", None).unwrap().contains("WCAG AA"));
        assert!(reg.read_skill_content("karpathy-minimal-coding", None).unwrap().contains("外科手术"));

        // Workspace skill in .claude/skills overrides seeded frontend-design
        let ws_override = ws_dir.join(".claude").join("skills").join("frontend-design");
        fs::create_dir_all(&ws_override).unwrap();
        fs::write(
            ws_override.join("SKILL.md"),
            "---\nname: Custom Workspace Frontend\ndescription: Project-specific override\n---\n\n# Local Override\n",
        )
        .unwrap();

        // Workspace skill in skills/
        let ws_extra = ws_dir.join("skills").join("ws-deploy-helper");
        fs::create_dir_all(&ws_extra).unwrap();
        fs::write(
            ws_extra.join("SKILL.md"),
            "---\nname: WS Deploy\ndescription: Deploy workflow\n---\n\n# Deploy\n",
        )
        .unwrap();

        let discovered = reg.discover(Some(&ws_dir));
        let fd = discovered.iter().find(|s| s.id == "frontend-design").unwrap();
        assert_eq!(fd.source, "workspace");
        assert_eq!(fd.name, "Custom Workspace Frontend");

        let dep = discovered.iter().find(|s| s.id == "ws-deploy-helper").unwrap();
        assert_eq!(dep.source, "workspace");

        // read_skill_content resolves by ID and by Name (case-insensitive)
        let by_id = reg
            .read_skill_content("ws-deploy-helper", Some(&ws_dir))
            .unwrap();
        assert!(by_id.contains("# Deploy"));
        let by_name = reg.read_skill_content("ws deploy", Some(&ws_dir)).unwrap();
        assert_eq!(by_id, by_name);
        assert!(matches!(
            reg.read_skill_content("does-not-exist", Some(&ws_dir)),
            Err(CoreError::NotFound(_))
        ));

        let _ = fs::remove_dir_all(&app_dir);
        let _ = fs::remove_dir_all(&ws_dir);
    }

    #[test]
    fn create_skill_set_enabled_persistence_and_prompt_index() {
        let app_dir = temp_dir("persist");
        let reg = SkillRegistry::new(&app_dir).unwrap();

        // Rejects empty / punctuation-only slugs
        assert!(matches!(
            reg.create_skill("   ", "Bad", "desc", "body"),
            Err(CoreError::Config(_))
        ));
        assert!(matches!(
            reg.create_skill("!!!", "Bad", "desc", "body"),
            Err(CoreError::Config(_))
        ));

        // Creates and sanitizes slug & multiline metadata
        let created = reg
            .create_skill(
                "My Custom Skill!",
                "My\nCustom",
                "Does cool\n---\nstuff",
                "# Steps",
            )
            .unwrap();
        assert_eq!(created.id, "my-custom-skill");
        assert_eq!(created.name, "My Custom");
        assert_eq!(created.description, "Does cool --- stuff");
        assert!(created.enabled);

        let idx1 = reg.build_prompt_index(None);
        assert!(idx1.contains("<available_skills>"));
        assert!(idx1.contains("`my-custom-skill` (My Custom): Does cool --- stuff"));

        // Disable persists across fresh SkillRegistry reload
        reg.set_enabled("my-custom-skill", false).unwrap();
        let reg_reloaded = SkillRegistry::new(&app_dir).unwrap();
        let found = reg_reloaded
            .discover(None)
            .into_iter()
            .find(|s| s.id == "my-custom-skill")
            .unwrap();
        assert!(!found.enabled);
        let idx2 = reg_reloaded.build_prompt_index(None);
        assert!(!idx2.contains("`my-custom-skill`"));

        // Re-enable restores it
        reg_reloaded.set_enabled("my-custom-skill", true).unwrap();
        let idx3 = reg_reloaded.build_prompt_index(None);
        assert!(idx3.contains("`my-custom-skill`"));

        let defs = skill_tool_definitions();
        assert_eq!(defs.len(), 1);
        assert_eq!(defs[0].name, "read_skill");

        let _ = fs::remove_dir_all(&app_dir);
    }
}
