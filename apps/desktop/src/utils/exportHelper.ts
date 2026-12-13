import { open, save } from "@tauri-apps/plugin-dialog";
import { api, isTauriRuntime } from "../api";
import type { Artifact, Message } from "../types";

export type PptExportFormat = "pptx" | "pdf" | "html" | "markdown";
export type SessionExportFormat = "markdown" | "html" | "pdf" | "json";

export interface ExportOutcome {
  cancelled?: boolean;
  path?: string;
  filename: string;
  sizeBytes?: number;
}

export function sanitizeFilename(raw: string, fallback = "export"): string {
  const cleaned = raw
    .replace(/[\\/:*?"<>|]+/g, "_")
    .replace(/\s+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 80);
  return cleaned || fallback;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function triggerBrowserDownload(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export async function saveTextWithDialog(opts: {
  suggestedName: string;
  extension: string;
  filterLabel: string;
  content: string;
  mime?: string;
}): Promise<ExportOutcome> {
  const safeBase = sanitizeFilename(opts.suggestedName, "document");
  const ext = opts.extension.replace(/^\./, "");
  const filename = `${safeBase}.${ext}`;

  if (isTauriRuntime()) {
    const picked = await save({
      defaultPath: filename,
      filters: [{ name: opts.filterLabel, extensions: [ext] }],
    });
    if (!picked) return { cancelled: true, filename };
    const report = await api.exportTextFile(picked, opts.content);
    return {
      path: report.path,
      filename: report.path.split(/[/\\]/).pop() || filename,
      sizeBytes: report.size_bytes,
    };
  }

  triggerBrowserDownload(
    filename,
    opts.content,
    opts.mime || "text/plain;charset=utf-8"
  );
  return { filename, sizeBytes: opts.content.length };
}

function triggerBrowserBinaryDownload(filename: string, dataUrl: string) {
  const a = document.createElement("a");
  a.href = dataUrl;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
}

export async function savePngWithDialog(opts: {
  suggestedName: string;
  dataUrl: string;
}): Promise<ExportOutcome> {
  const safeBase = sanitizeFilename(opts.suggestedName, "artboard");
  const filename = `${safeBase}.png`;
  if (isTauriRuntime()) {
    const picked = await save({
      defaultPath: filename,
      filters: [{ name: "PNG 高清图片 (.png)", extensions: ["png"] }],
    });
    if (!picked) return { cancelled: true, filename };
    const report = await api.exportBinaryFile(picked, opts.dataUrl);
    return {
      path: report.path,
      filename: report.path.split(/[/\\]/).pop() || filename,
      sizeBytes: report.size_bytes,
    };
  }
  triggerBrowserBinaryDownload(filename, opts.dataUrl);
  return { filename };
}

export async function saveDesignPngBatchWithDialog(opts: {
  files: Array<{ filename: string; dataUrl: string }>;
}): Promise<{
  cancelled?: boolean;
  dirPath?: string;
  count: number;
  totalBytes?: number;
}> {
  if (opts.files.length === 0) return { cancelled: true, count: 0 };
  if (isTauriRuntime()) {
    const picked = await open({
      directory: true,
      multiple: false,
      title: "选择导出 PNG 画板的文件夹",
    });
    if (!picked || typeof picked !== "string") {
      return { cancelled: true, count: 0 };
    }
    const report = await api.exportDesignPngBatch(
      picked,
      opts.files.map((f) => ({
        filename: `${sanitizeFilename(f.filename.replace(/\.png$/i, ""), "artboard")}.png`,
        data_base64: f.dataUrl,
      }))
    );
    return {
      dirPath: report.dir_path,
      count: report.exported_files.length,
      totalBytes: report.total_bytes,
    };
  }
  for (const f of opts.files) {
    triggerBrowserBinaryDownload(
      `${sanitizeFilename(f.filename.replace(/\.png$/i, ""), "artboard")}.png`,
      f.dataUrl
    );
  }
  return { count: opts.files.length };
}

export async function exportPresentationWithDialog(opts: {
  title: string;
  modelJson: string;
  format: PptExportFormat;
}): Promise<ExportOutcome> {
  const safeBase = sanitizeFilename(opts.title, "presentation");
  const meta: Record<
    PptExportFormat,
    { ext: string; label: string; mime: string }
  > = {
    pptx: {
      ext: "pptx",
      label: "PowerPoint 演示文稿 (.pptx)",
      mime: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    },
    pdf: {
      ext: "pdf",
      label: "PDF 文档 (.pdf)",
      mime: "application/pdf",
    },
    html: {
      ext: "html",
      label: "独立网页演示 (.html)",
      mime: "text/html;charset=utf-8",
    },
    markdown: {
      ext: "md",
      label: "Markdown 演示大纲 (.md)",
      mime: "text/markdown;charset=utf-8",
    },
  };

  const info = meta[opts.format];
  const filename = `${safeBase}.${info.ext}`;

  if (isTauriRuntime()) {
    const picked = await save({
      defaultPath: filename,
      filters: [{ name: info.label, extensions: [info.ext] }],
    });
    if (!picked) return { cancelled: true, filename };
    const report = await api.exportPresentationFile(
      opts.modelJson,
      opts.format,
      picked
    );
    return {
      path: report.path,
      filename: report.path.split(/[/\\]/).pop() || filename,
      sizeBytes: report.size_bytes,
    };
  }

  // Browser preview fallback
  let parsed: {
    title?: string;
    theme_bg?: string;
    theme_accent?: string;
    slides?: { title?: string; subtitle?: string; bullets?: string[]; notes?: string }[];
  } = {};
  try {
    parsed = JSON.parse(opts.modelJson);
  } catch {
    parsed = { title: opts.title, slides: [] };
  }

  if (opts.format === "markdown") {
    const md = [
      `---\nmarp: true\ntitle: "${(parsed.title || opts.title).replace(/"/g, '\\"')}"\n---\n`,
      ...(parsed.slides ?? []).map((s) =>
        [
          `# ${s.title || "未命名幻灯片"}`,
          s.subtitle ? `## ${s.subtitle}` : "",
          ...(s.bullets ?? []).map((b) => `- ${b}`),
          s.notes ? `> 演讲备注：${s.notes}` : "",
        ]
          .filter(Boolean)
          .join("\n\n")
      ),
    ].join("\n\n---\n\n");
    triggerBrowserDownload(filename, md, info.mime);
    return { filename, sizeBytes: md.length };
  }

  if (opts.format === "html") {
    const bg = parsed.theme_bg || "#0F1117";
    const accent = parsed.theme_accent || "#D97757";
    const slideSections = (parsed.slides ?? [])
      .map(
        (s, i) => `<section class="slide">
  <div class="accent"></div>
  <h1>${escapeHtml(s.title || `第 ${i + 1} 页`)}</h1>
  ${s.subtitle ? `<p class="sub">${escapeHtml(s.subtitle)}</p>` : ""}
  ${
    (s.bullets ?? []).length > 0
      ? `<ul>${(s.bullets ?? []).map((b) => `<li>${escapeHtml(b)}</li>`).join("")}</ul>`
      : ""
  }
  <footer><span>${escapeHtml(parsed.title || opts.title)}</span><span>${i + 1} / ${(parsed.slides ?? []).length}</span></footer>
</section>`
      )
      .join("\n");
    const html = `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>${escapeHtml(
      parsed.title || opts.title
    )}</title><style>body{margin:0;padding:32px;background:#111;font-family:-apple-system,BlinkMacSystemFont,sans-serif;display:flex;flex-direction:column;gap:24px;align-items:center}.slide{width:min(960px,100%);aspect-ratio:16/9;background:${escapeHtml(
      bg
    )};color:#faf9f5;border-radius:16px;padding:48px;box-sizing:border-box;display:flex;flex-direction:column;box-shadow:0 12px 36px rgba(0,0,0,.35)}.accent{width:48px;height:4px;border-radius:999px;background:${escapeHtml(
      accent
    )};margin-bottom:20px}h1{margin:0 0 8px;font-size:32px}.sub{margin:0 0 20px;opacity:.75;font-size:16px}ul{margin:0;padding-left:22px;line-height:1.8;font-size:16px}footer{margin-top:auto;display:flex;justify-content:space-between;opacity:.55;font-size:12px}</style></head><body>${slideSections}</body></html>`;
    triggerBrowserDownload(filename, html, info.mime);
    return { filename, sizeBytes: html.length };
  }

  throw new Error(`${info.label} 导出请在桌面端窗口中使用`);
}

export type OfficeExportKind =
  | "docx"
  | "docx_pdf"
  | "docx_html"
  | "docx_md"
  | "xlsx"
  | "pptx";

export async function exportOfficeDocumentWithDialog(opts: {
  title: string;
  kind: OfficeExportKind;
  modelJson: string;
}): Promise<ExportOutcome> {
  const safeBase = sanitizeFilename(opts.title, "document");
  const metaMap: Record<OfficeExportKind, { ext: string; label: string }> = {
    docx: { ext: "docx", label: "Word 文档 (.docx)" },
    docx_pdf: { ext: "pdf", label: "PDF 文档 (.pdf)" },
    docx_html: { ext: "html", label: "独立网页文档 (.html)" },
    docx_md: { ext: "md", label: "Markdown 文档 (.md)" },
    xlsx: { ext: "xlsx", label: "Excel 工作簿 (.xlsx)" },
    pptx: { ext: "pptx", label: "PowerPoint 演示文稿 (.pptx)" },
  };
  const meta = metaMap[opts.kind];
  const filename = `${safeBase}.${meta.ext}`;
  if (!isTauriRuntime()) {
    throw new Error(`${meta.label} 导出请在桌面端窗口中使用`);
  }
  const picked = await save({
    defaultPath: filename,
    filters: [{ name: meta.label, extensions: [meta.ext] }],
  });
  if (!picked) return { cancelled: true, filename };
  const report = await api.exportOfficeDocument(opts.kind, opts.modelJson, picked);
  return {
    path: report.path,
    filename: report.path.split(/[/\\]/).pop() || filename,
    sizeBytes: report.size_bytes,
  };
}

export async function exportArtifactWithDialog(
  artifact: Artifact,
  contentOverride?: string | null
): Promise<ExportOutcome> {
  const content = contentOverride ?? artifact.content;
  if (artifact.kind === "pptx") {
    return exportPresentationWithDialog({
      title: artifact.title,
      modelJson: content,
      format: "pptx",
    });
  }
  if (artifact.kind === "docx" || artifact.kind === "xlsx") {
    return exportOfficeDocumentWithDialog({
      title: artifact.title,
      kind: artifact.kind,
      modelJson: content,
    });
  }
  const extMap: Record<
    string,
    { ext: string; label: string; mime: string }
  > = {
    html: { ext: "html", label: "HTML 网页 (.html)", mime: "text/html;charset=utf-8" },
    react: { ext: "tsx", label: "React TSX (.tsx)", mime: "text/plain;charset=utf-8" },
    svg: { ext: "svg", label: "SVG 矢量图 (.svg)", mime: "image/svg+xml;charset=utf-8" },
    mermaid: { ext: "mmd", label: "Mermaid 图表 (.mmd)", mime: "text/plain;charset=utf-8" },
    markdown: { ext: "md", label: "Markdown (.md)", mime: "text/markdown;charset=utf-8" },
    whiteboard: { ext: "json", label: "白板数据 (.json)", mime: "application/json;charset=utf-8" },
    design: { ext: "json", label: "Orrery Design 画布 (.json)", mime: "application/json;charset=utf-8" },
    browser: { ext: "json", label: "网页快照 (.json)", mime: "application/json;charset=utf-8" },
  };
  const info = extMap[artifact.kind] ?? {
    ext: artifact.language?.replace(/^\./, "") || "txt",
    label: "代码/文本文件",
    mime: "text/plain;charset=utf-8",
  };
  return saveTextWithDialog({
    suggestedName: artifact.title || "artifact",
    extension: info.ext,
    filterLabel: info.label,
    content,
    mime: info.mime,
  });
}

function truncateExportText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n...（已截断，完整内容共 ${text.length} 字符，如需原始无损数据请导出 JSON）`;
}

function friendlyExportToolName(name: string): string {
  const map: Record<string, string> = {
    artifact_upsert: "生成/更新 Artifact",
    design_canvas_upsert: "绘制 Design 多画板画布",
    design_artboard_patch: "微调 Design 单张画板",
    workspace_write_file: "写入工作区文件",
    workspace_edit_file: "编辑工作区文件",
    workspace_read_file: "读取工作区文件",
    workspace_list_files: "浏览工作区目录",
    workspace_delete_file: "删除工作区文件",
    workspace_run_command: "执行终端命令",
    shell_exec: "执行终端命令",
    update_checklist: "更新任务清单",
    office_ppt_upsert_slide: "绘制/更新 PPT 页面",
    office_ppt_inspect_slide: "PPT 页面质检",
    office_create_docx: "生成 Word 文档",
    office_create_xlsx: "生成 Excel 表格",
    web_search: "联网搜索",
    browser_open: "打开网页",
    browser_interact: "操作浏览器",
    memory_save: "保存长期记忆",
    computer_use: "桌面自动化操控",
    design_critique_artifact: "Design Jury 评审",
  };
  return map[name] ?? name;
}

export function buildConversationMarkdown(
  title: string,
  messages: Message[]
): string {
  const parts = messages
    .map((m) => {
      const hasNonToolResult = m.blocks.some((b) => b.type !== "tool_result");
      const hasToolResult = m.blocks.some((b) => b.type === "tool_result");
      const sections: string[] = [];

      for (const b of m.blocks) {
        if (b.type === "text" && b.text.trim()) {
          sections.push(b.text);
        } else if (b.type === "thinking" && b.thinking.trim()) {
          const clipped = truncateExportText(b.thinking.trim(), 4000);
          sections.push(
            `<details>\n<summary>思考过程（${b.thinking.length} 字）</summary>\n\n${clipped}\n\n</details>`
          );
        } else if (b.type === "tool_use") {
          const label = friendlyExportToolName(b.name);
          const pretty = truncateExportText(
            JSON.stringify(b.input ?? {}, null, 2),
            2400
          );
          sections.push(
            `<details>\n<summary>调用工具：${label} (<code>${b.name}</code>)</summary>\n\n\`\`\`json\n${pretty}\n\`\`\`\n\n</details>`
          );
        } else if (b.type === "tool_result") {
          const toolName = b.name || "tool";
          const label = friendlyExportToolName(toolName);
          const status = b.is_error ? "失败" : "成功";
          let body = truncateExportText((b.content || "").trim(), 3000);
          if (b.image_base64) {
            body = body ? `${body}\n\n[包含工具截图附件]` : "[包含工具截图附件]";
          }
          sections.push(
            `<details>\n<summary>工具返回：${label}（${status}）</summary>\n\n\`\`\`text\n${body}\n\`\`\`\n\n</details>`
          );
        } else if (b.type === "image") {
          sections.push(`*[图片附件：${b.media_type}]*`);
        }
      }

      if (sections.length === 0) return "";
      const roleLabel =
        m.role === "user" && hasToolResult && !hasNonToolResult
          ? "工具执行结果"
          : m.role === "user"
          ? "用户"
          : m.role === "assistant"
          ? "助手"
          : "系统";
      const meta =
        m.model && m.usage
          ? `\n\n> \`${m.model}\` · 输入 ${m.usage.input_tokens} / 输出 ${m.usage.output_tokens}${
              m.usage.cache_read_tokens && m.usage.input_tokens
                ? ` · KV缓存 ${Math.round(
                    (m.usage.cache_read_tokens / m.usage.input_tokens) * 100
                  )}%`
                : ""
            }`
          : "";
      return `### ${roleLabel}\n\n${sections.join("\n\n")}${meta}`;
    })
    .filter(Boolean);
  return `# ${title || "对话记录"}\n\n${parts.join("\n\n---\n\n")}\n`;
}

export async function exportSessionWithDialog(opts: {
  sessionId: string;
  title: string;
  messages: Message[];
  format: SessionExportFormat;
}): Promise<ExportOutcome> {
  const safeBase = sanitizeFilename(opts.title, "chat");
  const meta: Record<
    SessionExportFormat,
    { ext: string; label: string; mime: string }
  > = {
    markdown: {
      ext: "md",
      label: "Markdown 对话记录 (.md)",
      mime: "text/markdown;charset=utf-8",
    },
    html: {
      ext: "html",
      label: "网页文档 (.html)",
      mime: "text/html;charset=utf-8",
    },
    pdf: {
      ext: "pdf",
      label: "PDF 文档 (.pdf)",
      mime: "application/pdf",
    },
    json: {
      ext: "json",
      label: "JSON 会话备份 (.json)",
      mime: "application/json;charset=utf-8",
    },
  };
  const info = meta[opts.format];
  const filename = `${safeBase}.${info.ext}`;

  if (isTauriRuntime()) {
    const picked = await save({
      defaultPath: filename,
      filters: [{ name: info.label, extensions: [info.ext] }],
    });
    if (!picked) return { cancelled: true, filename };
    const report = await api.exportSessionFile(
      opts.sessionId,
      opts.format,
      picked
    );
    return {
      path: report.path,
      filename: report.path.split(/[/\\]/).pop() || filename,
      sizeBytes: report.size_bytes,
    };
  }

  if (opts.format === "pdf") {
    throw new Error(`${info.label} 导出请在桌面端窗口中使用`);
  }

  const fallbackContent =
    opts.format === "json"
      ? JSON.stringify({ title: opts.title, messages: opts.messages }, null, 2)
      : opts.format === "html"
      ? `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="UTF-8"/><title>${escapeHtml(
          opts.title || "对话记录"
        )}</title><style>body{max-width:780px;margin:40px auto;padding:0 20px;font-family:-apple-system,BlinkMacSystemFont,sans-serif;line-height:1.7;color:#1f1e1d}pre{white-space:pre-wrap;font-family:inherit}</style></head><body><pre>${escapeHtml(
          buildConversationMarkdown(opts.title, opts.messages)
        )}</pre></body></html>`
      : buildConversationMarkdown(opts.title, opts.messages);
  triggerBrowserDownload(filename, fallbackContent, info.mime);
  return { filename, sizeBytes: fallbackContent.length };
}
