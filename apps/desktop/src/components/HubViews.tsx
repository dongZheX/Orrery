import { useEffect, useState } from "react";
import {
  ArrowRight,
  BarChart3,
  Check,
  CheckCircle2,
  Code2,
  Compass,
  Database,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  GitBranch,
  Globe,
  LayoutGrid,
  Loader2,
  Monitor,
  Palette,
  Plug,
  Plus,
  Presentation,
  RefreshCw,
  Scale,
  Sparkles,
  Terminal,
  Trash2,
  Wrench,
} from "lucide-react";
import {
  api,
  DEFAULT_DESIGN_DIRECTIONS,
  isTauriRuntime,
} from "../api";
import type {
  AppSettings,
  Artifact,
  DesignDirection,
  LocalCliInfo,
  McpServerConfig,
  McpToolInfo,
  SkillDescriptor,
} from "../types";

// ==================== DESIGN STUDIO HUB ====================

function designKindLabel(kind: Artifact["kind"]): string {
  switch (kind) {
    case "react":
      return "React 应用";
    case "html":
      return "网页原型";
    case "svg":
      return "SVG 矢量图";
    case "mermaid":
      return "Mermaid 图表";
    case "whiteboard":
      return "协作白板";
    case "design":
      return "Orrery Design 画布";
    case "pptx":
      return "PPT 演示";
    case "xlsx":
      return "Excel 模型";
    default:
      return kind;
  }
}

function buildOpenDesignPrompt(
  baseBrief: string,
  direction: DesignDirection
): string {
  const postureLines = direction.posture
    .map((rule, idx) => `${idx + 1}. ${rule}`)
    .join("\n");
  return `${baseBrief.trim()}

【OpenDesign Direction Contract（已锁定设计方向）】
- 方向 ID：\`${direction.id}\`
- 方向名称：${direction.label}（${direction.name}）
- 视觉气质：${direction.mood}
- 标杆参考：${direction.references.join(" · ")}
- 字体规范：标题 ${direction.display_font} ｜ 正文 ${direction.body_font} ｜ 等宽 ${direction.mono_font}
- 色彩与排版令牌（请直接落入样式 \`:root\` 并全局复用）：
\`\`\`css
${direction.root_css}
\`\`\`
- 构图与设计姿态规则：
${postureLines}

【Design Jury 质量闭环要求】
完成初稿并通过 \`artifact_upsert\` 渲染后，请立即调用 \`design_critique_artifact\` 工具（传入 \`direction_id="${direction.id}"\`），接受 4 人评审团（审美与布局 Critic 40% / 品牌与 Token 20% / 无障碍 A11y 20% / 文案真实度 Copy 20%）质检；若返回 \`decision: "continue"\` 或存在 \`must_fix\` 问题，请按评审意见在原 artifact \`id\` 上继续迭代优化并复检，直至达到 \`ship\` 交付标准。`;
}

export function DesignView({
  artifacts,
  onStartDesign,
  onOpenArtifact,
}: {
  artifacts: Artifact[];
  onStartDesign: (prompt: string) => void;
  onOpenArtifact: (art: Artifact) => void;
}) {
  const [directions, setDirections] = useState<DesignDirection[]>(
    DEFAULT_DESIGN_DIRECTIONS
  );
  const [selectedDirectionId, setSelectedDirectionId] = useState<string>(
    DEFAULT_DESIGN_DIRECTIONS[0].id
  );
  const [customBrief, setCustomBrief] = useState("");
  const [showTokenCss, setShowTokenCss] = useState(false);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let active = true;
    api
      .listDesignDirections()
      .then((list) => {
        if (active && Array.isArray(list) && list.length > 0) {
          setDirections(list);
          setSelectedDirectionId((prev) =>
            list.some((d) => d.id === prev) ? prev : list[0].id
          );
        }
      })
      .catch(() => {
        // Keep built-in fallback directions if backend command is unavailable
      });
    return () => {
      active = false;
    };
  }, []);

  const selectedDirection =
    directions.find((d) => d.id === selectedDirectionId) ?? directions[0];

  const designArtifacts = artifacts.filter((a) =>
    ["design", "react", "html", "svg", "mermaid", "whiteboard", "pptx", "xlsx"].includes(
      a.kind
    )
  );

  const launchWithDirection = (basePrompt: string) => {
    onStartDesign(buildOpenDesignPrompt(basePrompt, selectedDirection));
  };

  const handleCustomBriefSubmit = () => {
    const trimmed = customBrief.trim();
    if (!trimmed) return;
    const enrichedBrief = `${trimmed}。请结合需求选择最合适的作品形态（优先使用 artifact_upsert(kind='react' 或 'html') 渲染可交互高质感界面）并在右侧工作台即时呈现。`;
    launchWithDirection(enrichedBrief);
    setCustomBrief("");
  };

  const templates = [
    {
      title: "小红书 3:4 组图 / 多画板配图",
      badge: "Design 画布",
      desc: "一键生成 6 张 1080×1440 竖版配图，在无限画布并排预览、点选单张微调并批量导出 PNG",
      icon: Palette,
      prompt:
        "请使用 design_canvas_upsert 工具（preset='xiaohongshu_3_4'，1080×1440）创作一套 6 张小红书 3:4 竖版专题配图（封面 + 痛点 + 核心数据对比 + 产品亮点 + 场景演示 + 总结互动），统一视觉风格并做好高对比度排版，放在右侧 Orrery Design 多画板画布上。",
    },
    {
      title: "可交互 PPT 演示文稿",
      badge: "PPTMaster",
      desc: "1280×720 SVG 矢量精排，直编译为原生可编辑 .pptx 并支持逐页预览与质检",
      icon: Presentation,
      prompt:
        "使用 office_create_pptx_from_svgs 设计一套 5 页高质感产品发布演示文稿（封面、核心指标卡片、技术架构图、竞争对比、路线图），导出为 launch_deck.pptx 并在右侧工作台打开。",
    },
    {
      title: "SaaS 数据看板",
      badge: "React 原型",
      desc: "离线 React + Tailwind 交互式业务看板，含多维筛选、KPI 卡片与可视化趋势图",
      icon: BarChart3,
      prompt:
        "设计一个高质感 SaaS 运营数据看板（含时间范围筛选、MRR/留存率/活跃度 KPI 卡片、交互式图表和明细列表），使用 artifact_upsert(kind='react') 渲染到右侧工作台。",
    },
    {
      title: "产品官网落地页",
      badge: "响应式网页",
      desc: "现代编辑级视觉排版，支持桌面/平板/手机视口切换与定点批注修改",
      icon: Globe,
      prompt:
        "设计一个克制而富有质感的 AI 生产力工具产品官网落地页（含 Hero 首屏、核心特性网格、定价方案与 FAQ 折叠交互），使用 artifact_upsert(kind='react') 在右侧工作台预览。",
    },
    {
      title: "系统架构白板",
      badge: "协作白板",
      desc: "可缩放、拖拽、连线并一键导出 SVG 的实时系统架构白板",
      icon: LayoutGrid,
      prompt:
        "使用 whiteboard_update 在右侧实时白板上绘制一套现代多智能体桌面客户端的完整系统架构图，包含前端渲染层、工具编排层、多模型路由层与本地安全沙箱。",
    },
    {
      title: "财务预测模型 Excel",
      badge: "原生 .xlsx",
      desc: "原生 Excel 工作簿，内置递归公式引擎（SUM / AVERAGE）与多表实时预览",
      icon: FileSpreadsheet,
      prompt:
        "使用 office_create_xlsx 生成一份 2026 年度季度财务预测模型 forecast_2026.xlsx，包含收入预测、成本拆分与利润率汇总，使用 SUM 和 AVERAGE 公式并在右侧工作台展示。",
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-5xl mx-auto space-y-7">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <div className="flex items-center gap-2.5">
              <h1 className="font-editorial text-3xl font-normal">设计工作室</h1>
              <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] font-medium">
                <Sparkles className="w-3 h-3" />
                OpenDesign Studio
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1.5">
              先锁定视觉方向契约（色彩令牌与排版姿态），再输入定制需求或从模板一键创作，自动接入 4 评审团 Design Jury 质量闭环。
            </p>
          </div>
          <div className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-[11px] text-[var(--text-secondary)]">
            <Scale className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>已接入 4 评审团自动质检</span>
          </div>
        </div>

        {/* Step 1: OpenDesign Direction Contract 5-card selector */}
        <section className="space-y-3">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <Palette className="w-4 h-4 text-[var(--accent)]" />
              <h2 className="text-sm font-semibold text-[var(--text-primary)]">
                1. 锁定设计方向（OpenDesign Direction Contract）
              </h2>
            </div>
            <button
              type="button"
              onClick={() => setShowTokenCss((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer transition-colors"
            >
              <Code2 className="w-3 h-3" />
              <span>{showTokenCss ? "收起 :root 令牌" : "查看 :root 令牌"}</span>
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            {directions.map((dir) => {
              const isSelected = dir.id === selectedDirection.id;
              const chips = [
                { key: "bg", label: "背景", hex: dir.palette.bg },
                { key: "surface", label: "表面", hex: dir.palette.surface },
                { key: "fg", label: "文字", hex: dir.palette.fg },
                { key: "accent", label: "强调", hex: dir.palette.accent },
              ];
              return (
                <button
                  key={dir.id}
                  type="button"
                  onClick={() => setSelectedDirectionId(dir.id)}
                  className={`group text-left rounded-2xl border p-3 transition-all cursor-pointer flex flex-col justify-between gap-2.5 relative ${
                    isSelected
                      ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/35 bg-[var(--bg-elevated)] shadow-sm"
                      : "border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-elevated)]"
                  }`}
                >
                  {/* Live miniature theme preview */}
                  <div
                    style={{
                      backgroundColor: dir.palette.bg,
                      borderColor: dir.palette.border,
                    }}
                    className="w-full h-14 rounded-xl border p-2 flex flex-col justify-between overflow-hidden relative"
                  >
                    <div className="flex items-center justify-between gap-1.5">
                      <span
                        style={{
                          color: dir.palette.fg,
                          fontFamily: dir.display_font,
                        }}
                        className="text-[11px] font-semibold tracking-tight truncate"
                      >
                        Aa {dir.label}
                      </span>
                      <span
                        style={{
                          backgroundColor: dir.palette.accent,
                        }}
                        className="w-3.5 h-3.5 rounded-full shrink-0 border border-black/10"
                      />
                    </div>
                    <div className="flex items-center gap-1.5">
                      <div
                        style={{
                          backgroundColor: dir.palette.surface,
                          borderColor: dir.palette.border,
                        }}
                        className="h-3.5 flex-1 rounded border"
                      />
                      <div
                        style={{
                          backgroundColor: dir.palette.accent,
                          opacity: 0.9,
                        }}
                        className="h-3.5 w-8 rounded"
                      />
                    </div>
                    {isSelected && (
                      <span className="absolute top-1.5 right-1.5 w-4 h-4 rounded-full bg-[var(--accent)] text-white flex items-center justify-center shadow-xs">
                        <Check className="w-2.5 h-2.5" />
                      </span>
                    )}
                  </div>

                  {/* Direction title + mood */}
                  <div className="space-y-1">
                    <div className="flex items-center justify-between gap-1">
                      <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                        {dir.label}
                      </span>
                      {isSelected && (
                        <span className="text-[10px] font-medium text-[var(--accent)] shrink-0">
                          已锁定
                        </span>
                      )}
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)] truncate">
                      {dir.references.slice(0, 2).join(" · ")}
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] leading-snug line-clamp-2">
                      {dir.mood}
                    </p>
                  </div>

                  {/* 4 Live Palette Swatch Chips */}
                  <div className="flex items-center justify-between pt-1.5 border-t border-[var(--border-subtle)]/80">
                    <div className="flex items-center gap-1">
                      {chips.map((c) => (
                        <span
                          key={c.key}
                          title={`${c.label}: ${c.hex}`}
                          style={{ backgroundColor: c.hex }}
                          className="w-4 h-4 rounded-md border border-black/15 dark:border-white/20 shrink-0 shadow-2xs"
                        />
                      ))}
                    </div>
                    <span className="text-[9.5px] font-code text-[var(--text-muted)]">
                      {dir.palette.accent}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* Locked Direction Contract summary strip */}
          <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-4 py-3 text-xs space-y-2">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <span
                  style={{ backgroundColor: selectedDirection.palette.accent }}
                  className="w-2.5 h-2.5 rounded-full shrink-0"
                />
                <span className="font-semibold text-[var(--text-primary)]">
                  当前契约：{selectedDirection.label}
                </span>
                <span className="text-[11px] font-code text-[var(--text-muted)]">
                  ({selectedDirection.id})
                </span>
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                {selectedDirection.references.map((ref) => (
                  <span
                    key={ref}
                    className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                  >
                    {ref}
                  </span>
                ))}
              </div>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-3 gap-2 pt-0.5">
              {selectedDirection.posture.map((rule, idx) => (
                <div
                  key={idx}
                  className="text-[11px] text-[var(--text-secondary)] leading-relaxed flex items-start gap-1.5"
                >
                  <span className="text-[10px] font-code text-[var(--accent)] font-semibold mt-0.5">
                    0{idx + 1}
                  </span>
                  <span>{rule}</span>
                </div>
              ))}
            </div>
            {showTokenCss && (
              <pre className="mt-2 p-3 rounded-xl bg-[var(--bg-sidebar)] border border-[var(--border-subtle)] font-code text-[11px] text-[var(--text-secondary)] overflow-x-auto leading-relaxed">
                {selectedDirection.root_css}
              </pre>
            )}
          </div>
        </section>

        {/* Step 2: Custom inline brief + Starter Templates */}
        <section className="space-y-3.5">
          <div className="flex items-center justify-between flex-wrap gap-2">
            <h2 className="text-sm font-semibold text-[var(--text-primary)]">
              2. 输入定制设计简报，或从精选模板启动
            </h2>
            <span className="text-[11px] text-[var(--text-muted)]">
              将自动注入「{selectedDirection.label}」令牌与 Design Jury 评审指令
            </span>
          </div>

          {/* Quick Inline Design Brief Composer */}
          <div className="flex items-center gap-2 p-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] focus-within:border-[var(--accent)] transition-colors shadow-2xs">
            <Sparkles className="w-4 h-4 text-[var(--accent)] ml-2 shrink-0" />
            <input
              type="text"
              value={customBrief}
              onChange={(e) => setCustomBrief(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  handleCustomBriefSubmit();
                }
              }}
              placeholder={`输入任意设计需求（例如：为独立开发者做一款 AI 播客剪辑工具官网，按「${selectedDirection.label}」风格生成）...`}
              className="flex-1 bg-transparent text-xs px-1.5 py-1.5 outline-none text-[var(--text-primary)] placeholder:text-[var(--text-muted)]"
            />
            <button
              type="button"
              onClick={handleCustomBriefSubmit}
              disabled={!customBrief.trim()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium disabled:opacity-40 cursor-pointer transition-colors shrink-0"
            >
              <span>按此方向生成</span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {/* Starter Templates */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {templates.map((t) => {
              const Icon = t.icon;
              return (
                <button
                  key={t.title}
                  type="button"
                  onClick={() => launchWithDirection(t.prompt)}
                  className="group text-left p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/60 transition-all cursor-pointer flex flex-col justify-between min-h-[138px]"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2 mb-2">
                      <div className="flex items-center gap-2 min-w-0">
                        <Icon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                        <span className="text-sm font-medium truncate">
                          {t.title}
                        </span>
                      </div>
                      <span className="text-[10px] px-1.5 py-0.5 rounded bg-[var(--bg-elevated)] border border-[var(--border-subtle)] text-[var(--text-muted)] shrink-0">
                        {t.badge}
                      </span>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                      {t.desc}
                    </p>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                      <span
                        style={{
                          backgroundColor: selectedDirection.palette.accent,
                        }}
                        className="w-2 h-2 rounded-full"
                      />
                      <span>{selectedDirection.label}</span>
                    </span>
                    <span className="text-[11px] font-medium text-[var(--accent)] opacity-80 group-hover:opacity-100">
                      立即生成 →
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </section>

        {designArtifacts.length > 0 && (
          <div className="space-y-3">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              最近的设计作品 ({designArtifacts.length})
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {designArtifacts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  onClick={() => onOpenArtifact(a)}
                  className="text-left p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-medium truncate">
                      {a.title}
                    </span>
                    <span className="text-[10px] font-code text-[var(--text-muted)]">
                      v{a.version}
                    </span>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-1">
                    {designKindLabel(a.kind)}
                  </div>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

// ==================== EXPLORE HUB (探索 · 测试版) ====================

export function ExploreView({
  skills,
  onUsePrompt,
  onOpenSkills,
}: {
  skills: SkillDescriptor[];
  onUsePrompt: (prompt: string) => void;
  onOpenSkills: () => void;
}) {
  const enabledSkills = skills.filter((s) => s.enabled);

  const workflows = [
    {
      title: "桌面应用自动化操作",
      tag: "计算机使用",
      icon: Monitor,
      prompt:
        "先列出当前 macOS 可见的窗口并截图观察当前桌面状态，告诉我你看到了什么。",
    },
    {
      title: "网页实时调研与摘要",
      tag: "原生浏览器",
      icon: Globe,
      prompt:
        "在右侧原生浏览器中打开 https://www.rust-lang.org 并提取核心亮点整理成结构化中文摘要。",
    },
    {
      title: "本地代码库 Co-work 巡检",
      tag: "Co-work",
      icon: Palette,
      prompt:
        "扫描当前工作区目录的文件结构，找出关键入口文件并给出清晰的模块架构总览。",
    },
    {
      title: "PPT 大纲与视觉策划",
      tag: "文档创作",
      icon: Presentation,
      prompt:
        "帮我策划一份 8 页的季度业务复盘 PPT 大纲，明确每页的核心结论、关键指标与建议图表类型。",
    },
    {
      title: "长文深度精读与拆解",
      tag: "知识提炼",
      icon: FileText,
      prompt:
        "请用「核心观点 → 论据拆解 → 可落地行动项」的结构，深度总结我接下来粘贴的文章内容：",
    },
    {
      title: "技术方案评审与对比",
      tag: "架构设计",
      icon: Sparkles,
      prompt:
        "请从性能、可维护性、迁移成本和风险四个维度，帮我用 Markdown 表格对比以下两个技术方案：",
    },
  ];

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-4xl mx-auto space-y-8">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <div className="flex items-center gap-2">
              <h1 className="font-editorial text-3xl font-normal">探索</h1>
              <span className="text-[11px] px-2 py-0.5 rounded-md bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                测试版
              </span>
            </div>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              精选提示词模板与本地已启用的 Skills 快速启动入口（自动扫描 `~/.claude/skills` 与 `~/.agents/skills`）。
            </p>
          </div>
          <button
            onClick={onOpenSkills}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
          >
            <Wrench className="w-3.5 h-3.5" />
            <span>管理 Skills</span>
          </button>
        </div>

        <div className="space-y-2.5">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            精选工作流模板
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {workflows.map((w) => {
              const Icon = w.icon;
              return (
                <button
                  key={w.title}
                  onClick={() => onUsePrompt(w.prompt)}
                  className="text-left p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]/60 transition-all cursor-pointer"
                >
                  <div className="flex items-center justify-between mb-2">
                    <Icon className="w-4 h-4 text-[var(--accent)]" />
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-[var(--bg-elevated)] text-[var(--text-secondary)] border border-[var(--border-subtle)]">
                      {w.tag}
                    </span>
                  </div>
                  <div className="text-sm font-medium mb-1">{w.title}</div>
                  <div className="text-xs text-[var(--text-secondary)] line-clamp-2 leading-relaxed">
                    {w.prompt}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        <div className="space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              已启用的 Skills 快速启动 ({enabledSkills.length} / 共{" "}
              {skills.length} 个)
            </div>
            <button
              onClick={onOpenSkills}
              className="text-xs text-[var(--accent)] hover:underline cursor-pointer"
            >
              配置技能 →
            </button>
          </div>
          {enabledSkills.length === 0 ? (
            <div className="p-6 rounded-2xl border border-dashed border-[var(--border-strong)] text-center text-xs text-[var(--text-secondary)] space-y-2">
              <p>当前尚未启用任何 Skill。</p>
              <button
                onClick={onOpenSkills}
                className="text-[var(--accent)] hover:underline font-medium cursor-pointer"
              >
                前往 Skills 管理开启或新建技能
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              {enabledSkills.map((s) => (
                <button
                  key={s.id}
                  onClick={() =>
                    onUsePrompt(`请使用 skill \`${s.id}\` 帮我完成：`)
                  }
                  className="text-left p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] cursor-pointer transition-colors"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 min-w-0">
                      <Compass className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                      <span className="text-xs font-medium truncate">
                        {s.name}
                      </span>
                      <span className="text-[10px] font-code text-[var(--text-muted)] shrink-0">
                        /{s.id}
                      </span>
                    </div>
                    <span className="text-[10px] text-emerald-600 dark:text-emerald-400 shrink-0">
                      点击调用
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] mt-1 line-clamp-2">
                    {s.description || s.body_preview}
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}

// ==================== PLUGINS / MCP CONNECTORS HUB (插件) ====================

interface McpPreset {
  id: string;
  name: string;
  title: string;
  desc: string;
  command: string;
  args: string[];
  icon: typeof FolderOpen;
}

const MCP_PRESETS: McpPreset[] = [
  {
    id: "filesystem",
    name: "Filesystem",
    title: "本地文件系统",
    desc: "安全读写指定目录下的文件与目录树",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-filesystem", "."],
    icon: FolderOpen,
  },
  {
    id: "playwright",
    name: "Playwright",
    title: "Playwright 浏览器",
    desc: "端到端网页自动化点击、填表与截图测试",
    command: "npx",
    args: ["-y", "@playwright/mcp@latest"],
    icon: Globe,
  },
  {
    id: "fetch",
    name: "Fetch",
    title: "Fetch 网页抓取",
    desc: "快速拉取网页正文并转换为干净 Markdown",
    command: "uvx",
    args: ["mcp-server-fetch"],
    icon: Sparkles,
  },
  {
    id: "github",
    name: "GitHub",
    title: "GitHub 仓库协作",
    desc: "检索 Issue、PR、代码提交与仓库状态",
    command: "npx",
    args: ["-y", "@modelcontextprotocol/server-github"],
    icon: GitBranch,
  },
  {
    id: "sqlite",
    name: "SQLite",
    title: "SQLite 数据库",
    desc: "直接查询与分析本地 SQLite 数据库表结构",
    command: "uvx",
    args: ["mcp-server-sqlite", "--db-path", "./data.db"],
    icon: Database,
  },
];

export function PluginsView({
  settings,
  onUpdateSettings,
}: {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [cmd, setCmd] = useState("");
  const [args, setArgs] = useState("");
  const [tools, setTools] = useState<McpToolInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [discoverNotice, setDiscoverNotice] = useState<string | null>(null);

  const [clis, setClis] = useState<LocalCliInfo[]>([]);
  const [cliLoading, setCliLoading] = useState(false);
  const [cliError, setCliError] = useState<string | null>(null);

  const scanLocalClis = async () => {
    setCliError(null);
    if (!isTauriRuntime()) {
      setCliError("本机 Agent CLI 环境检测仅在桌面端运行时可用。");
      return;
    }
    setCliLoading(true);
    try {
      const detected = await api.detectLocalClis();
      setClis(detected);
    } catch (e) {
      setCliError(`检测失败：${String(e)}`);
    } finally {
      setCliLoading(false);
    }
  };

  useEffect(() => {
    scanLocalClis();
  }, []);

  const configuredIds = new Set(
    (settings.mcp_servers ?? []).map((s) => s.id.toLowerCase())
  );

  const addPreset = async (preset: McpPreset) => {
    if (configuredIds.has(preset.id)) return;
    const srv: McpServerConfig = {
      id: preset.id,
      name: preset.name,
      command: preset.command,
      args: [...preset.args],
      env: {},
      enabled: true,
    };
    await onUpdateSettings({
      ...settings,
      mcp_servers: [...(settings.mcp_servers ?? []), srv],
    });
  };

  const addServer = async () => {
    if (!name.trim() || !cmd.trim()) return;
    const baseId = name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "_")
      .replace(/^_|_$/g, "");
    const existingIds = new Set((settings.mcp_servers ?? []).map((s) => s.id));
    const uniqueId =
      !baseId || existingIds.has(baseId)
        ? `${baseId || "mcp"}_${Date.now()}`
        : baseId;
    const srv: McpServerConfig = {
      id: uniqueId,
      name: name.trim(),
      command: cmd.trim(),
      args: args.trim().split(/\s+/).filter(Boolean),
      env: {},
      enabled: true,
    };
    await onUpdateSettings({
      ...settings,
      mcp_servers: [...(settings.mcp_servers ?? []), srv],
    });
    setName("");
    setCmd("");
    setArgs("");
  };

  const discover = async () => {
    setDiscoverNotice(null);
    if (!isTauriRuntime()) {
      setDiscoverNotice("MCP 工具实时探测仅在桌面端运行时可用。");
      return;
    }
    setLoading(true);
    try {
      const list = await api.listMcpTools();
      setTools(list);
      if (list.length === 0) {
        setDiscoverNotice("未探测到启用的外部 MCP 工具。");
      }
    } catch (e) {
      setDiscoverNotice(`探测失败：${String(e)}`);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between flex-wrap gap-3">
          <div>
            <h1 className="font-editorial text-3xl font-normal">插件与 MCP</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              一键接入标准 Model Context Protocol (MCP) 外部工具，并实时检测本机已安装的 Agent CLI 工具链。
            </p>
          </div>
          <button
            onClick={discover}
            disabled={loading}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
          >
            {loading && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{loading ? "探测中..." : "探测可用 MCP 工具"}</span>
          </button>
        </div>

        {/* 内置能力概览 */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
          {[
            { name: "本地工作区", status: "已内置" },
            { name: "Office 三件套", status: "已内置" },
            { name: "原生浏览器", status: "已内置" },
            { name: "macOS 双光标", status: "已内置" },
          ].map((b) => (
            <div
              key={b.name}
              className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-center justify-between"
            >
              <span className="font-medium">{b.name}</span>
              <span className="text-[10px] text-emerald-600 dark:text-emerald-400 bg-emerald-500/12 px-1.5 py-0.5 rounded">
                {b.status}
              </span>
            </div>
          ))}
        </div>

        {/* 本机 Agent CLI 检测卡片 */}
        <div className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-3 text-xs">
          <div className="flex items-center justify-between">
            <div className="font-medium flex items-center gap-1.5">
              <Terminal className="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>本机 Agent CLI 环境检测</span>
            </div>
            <button
              onClick={scanLocalClis}
              disabled={cliLoading}
              className="flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[11px] cursor-pointer"
            >
              <RefreshCw
                className={`w-3 h-3 ${cliLoading ? "animate-spin" : ""}`}
              />
              <span>{cliLoading ? "检测中..." : "重新检测"}</span>
            </button>
          </div>
          {cliError ? (
            <div className="text-[var(--text-muted)]">{cliError}</div>
          ) : clis.length === 0 ? (
            <div className="text-[var(--text-muted)]">
              {cliLoading
                ? "正在扫描本机 PATH 中的 Agent CLI..."
                : "暂未检测到本机 CLI 记录，点击右上角「重新检测」刷新。"}
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {clis.map((cli) => (
                <div
                  key={cli.command}
                  className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="font-medium flex items-center gap-1.5">
                      <span className="truncate">{cli.name}</span>
                      <code className="text-[10px] font-code text-[var(--text-muted)]">
                        {cli.command}
                      </code>
                    </div>
                    <div className="text-[11px] font-code text-[var(--text-muted)] mt-1 truncate">
                      {cli.available
                        ? cli.version || "已检测到可执行文件"
                        : "未在 PATH 中找到"}
                    </div>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded shrink-0 ${
                      cli.available
                        ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                  >
                    {cli.available && <CheckCircle2 className="w-3 h-3" />}
                    {cli.available ? "已就绪" : "未安装"}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 1-Click MCP 预设模板 */}
        <div className="space-y-2.5">
          <div className="text-xs font-medium text-[var(--text-muted)]">
            一键添加常用 MCP 预设模板
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 text-xs">
            {MCP_PRESETS.map((preset) => {
              const Icon = preset.icon;
              const added = configuredIds.has(preset.id);
              return (
                <div
                  key={preset.id}
                  className="p-3.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] flex flex-col justify-between gap-2.5"
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 font-medium">
                        <Icon className="w-3.5 h-3.5 text-[var(--accent)]" />
                        <span>{preset.title}</span>
                      </div>
                      <span className="text-[10px] font-code text-[var(--text-muted)]">
                        {preset.name}
                      </span>
                    </div>
                    <p className="text-[11px] text-[var(--text-secondary)] mt-1 leading-relaxed">
                      {preset.desc}
                    </p>
                    <div className="mt-1.5 font-code text-[10px] text-[var(--text-muted)] truncate">
                      {preset.command} {preset.args.join(" ")}
                    </div>
                  </div>
                  <button
                    onClick={() => addPreset(preset)}
                    disabled={added}
                    className={`w-full py-1.5 rounded-lg text-[11px] font-medium flex items-center justify-center gap-1 transition-colors ${
                      added
                        ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 cursor-default"
                        : "bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] cursor-pointer"
                    }`}
                  >
                    {added ? (
                      <>
                        <Check className="w-3 h-3" />
                        <span>已添加</span>
                      </>
                    ) : (
                      <>
                        <Plus className="w-3 h-3" />
                        <span>一键添加</span>
                      </>
                    )}
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* 手动添加自定义 MCP Server */}
        <div className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-2.5 text-xs">
          <div className="font-medium flex items-center gap-1.5">
            <Plug className="w-3.5 h-3.5 text-[var(--accent)]" />
            <span>手动添加自定义 MCP 服务（Stdio）</span>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="服务名称（如 github / postgres）"
              className="px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
            />
            <input
              value={cmd}
              onChange={(e) => setCmd(e.target.value)}
              placeholder="启动命令（如 npx / uvx / python3）"
              className="px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
            />
          </div>
          <div className="flex gap-2">
            <input
              value={args}
              onChange={(e) => setArgs(e.target.value)}
              placeholder="命令行参数（以空格分隔）"
              className="flex-1 px-3 py-2 rounded-lg bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
            />
            <button
              onClick={addServer}
              disabled={!name.trim() || !cmd.trim()}
              className="flex items-center gap-1 px-3.5 py-2 rounded-lg bg-[var(--text-primary)] text-[var(--bg-main)] font-medium disabled:opacity-40 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>添加</span>
            </button>
          </div>
        </div>

        {/* 已配置的 MCP 服务 */}
        {(settings.mcp_servers ?? []).length > 0 && (
          <div className="space-y-2">
            <div className="text-xs font-medium text-[var(--text-muted)]">
              已配置的 MCP 服务 ({settings.mcp_servers.length})
            </div>
            {settings.mcp_servers.map((srv) => (
              <div
                key={srv.id}
                className="p-3.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-center justify-between gap-3 text-xs"
              >
                <div className="min-w-0">
                  <div className="font-medium flex items-center gap-2">
                    <span>{srv.name}</span>
                    <span
                      className={`text-[10px] px-1.5 py-0.5 rounded ${
                        srv.enabled
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                      }`}
                    >
                      {srv.enabled ? "已启用" : "已停用"}
                    </span>
                  </div>
                  <div className="font-code text-[11px] text-[var(--text-muted)] truncate mt-0.5">
                    {srv.command} {srv.args.join(" ")}
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <input
                    type="checkbox"
                    checked={srv.enabled}
                    onChange={(e) =>
                      onUpdateSettings({
                        ...settings,
                        mcp_servers: settings.mcp_servers.map((s) =>
                          s.id === srv.id
                            ? { ...s, enabled: e.target.checked }
                            : s
                        ),
                      })
                    }
                    className="accent-[#D97757] cursor-pointer"
                    title={srv.enabled ? "停用服务" : "启用服务"}
                  />
                  <button
                    onClick={() =>
                      onUpdateSettings({
                        ...settings,
                        mcp_servers: settings.mcp_servers.filter(
                          (s) => s.id !== srv.id
                        ),
                      })
                    }
                    className="p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                    title="移除服务"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {discoverNotice && (
          <div className="p-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] text-xs text-[var(--text-secondary)]">
            {discoverNotice}
          </div>
        )}

        {tools.length > 0 && (
          <div className="p-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)] space-y-1 text-xs">
            <div className="font-medium mb-1">
              已探测到 MCP 工具 ({tools.length})
            </div>
            {tools.map((t) => (
              <div key={t.qualified_name} className="font-code text-[11px]">
                • {t.qualified_name} — {t.description}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
