import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
} from "react";
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Circle,
  Copy,
  Download,
  FileCode2,
  FolderDown,
  Hand,
  Hash,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageCircle,
  MessageSquarePlus,
  MousePointer2,
  MousePointerClick,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  Save,
  Send,
  Share,
  SlidersHorizontal,
  Sparkles,
  Square,
  Trash2,
  Type,
  Undo2,
  X,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { api, isTauriRuntime } from "../api";
import {
  buildArtboardEditorScript,
  type ElementStylePatch,
  type SelectedArtboardElementInfo,
} from "../utils/artboardEditorRuntime";
import type {
  DesignArtboard,
  DesignCanvasDocument,
  DesignCommentPin,
  DesignOverlayElement,
  DesignPage,
  DesignTweakTokens,
} from "../types";
import {
  sanitizeFilename,
  saveDesignPngBatchWithDialog,
  savePngWithDialog,
  saveTextWithDialog,
} from "../utils/exportHelper";
import { sanitizeInputText } from "../utils/inputSanitizer";

export const DESIGN_ARTBOARD_PRESETS = [
  { id: "xiaohongshu_3_4", label: "小红书 3:4", width: 1080, height: 1440 },
  { id: "instagram_square", label: "方形 1:1", width: 1080, height: 1080 },
  { id: "slide_16_9", label: "横版 16:9", width: 1920, height: 1080 },
  { id: "mobile_screen", label: "手机屏 iOS", width: 390, height: 844 },
  { id: "desktop_web", label: "桌面网页", width: 1440, height: 900 },
  { id: "poster_a4", label: "竖版海报 A4", width: 1240, height: 1754 },
] as const;

const ACCENT_SWATCHES = [
  "#D97757",
  "#FACC15",
  "#6366F1",
  "#10B981",
  "#EC4899",
  "#0EA5E9",
  "#F97316",
  "#18181B",
];

const THEME_OPTIONS: Array<{
  id: NonNullable<DesignTweakTokens["theme"]>;
  label: string;
}> = [
  { id: "auto", label: "保持原稿" },
  { id: "dark", label: "深邃暗黑" },
  { id: "light", label: "纯净浅白" },
  { id: "editorial", label: "杂志暖纸" },
  { id: "midnight", label: "午夜星轨" },
];

export function createStarterDesignCanvas(
  title = "Orrery Design 画布"
): DesignCanvasDocument {
  return {
    version: 1,
    title,
    subtitle: "Orrery Design · 多画板无限画布",
    activePageId: "page-1",
    tokens: {
      accent: "#D97757",
      radiusPx: 20,
      fontScale: 1,
      paddingScale: 1,
      theme: "auto",
    },
    pages: [
      {
        id: "page-1",
        name: "Page 1",
        sectionLabel: "小红书配图 · 3:4 · 1080×1440 · 按顺序上传",
        artboards: [
          {
            id: "ab-1",
            title: "1 封面",
            width: 1080,
            height: 1440,
            x: 0,
            y: 0,
            preset: "xiaohongshu_3_4",
            background: "#0D0F14",
            html: `<div style="width:100%;height:100%;background:radial-gradient(circle at 20% 15%,rgba(217,119,87,0.28),transparent 50%),#0D0F14;color:#F8FAFC;padding:84px;display:flex;flex-direction:column;justify-content:space-between;font-family:-apple-system,'PingFang SC',sans-serif;box-sizing:border-box;">
  <div style="display:flex;align-items:center;gap:14px;">
    <span style="display:inline-flex;align-items:center;gap:8px;padding:10px 22px;border-radius:999px;background:rgba(255,255,255,0.08);border:1px solid rgba(255,255,255,0.14);font-size:24px;font-weight:600;color:var(--design-accent,#D97757);letter-spacing:0.06em;">ORRERY DESIGN</span>
  </div>
  <div>
    <h1 style="font-size:96px;line-height:1.12;font-weight:800;margin:0 0 36px;letter-spacing:-0.03em;">在对话里<br/><span style="color:var(--design-accent,#D97757);">一次排好整套图</span></h1>
    <p style="font-size:34px;line-height:1.6;color:rgba(248,250,252,0.72);margin:0;">支持多画板无限画布、实时微调、画布批注点改与一键高清 PNG 批量导出。</p>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;padding-top:36px;border-top:1px solid rgba(255,255,255,0.12);font-size:24px;color:rgba(248,250,252,0.5);">
    <span>3:4 · 1080×1440</span>
    <span>01 / 02</span>
  </div>
</div>`,
          },
          {
            id: "ab-2",
            title: "2 亮点卡片",
            width: 1080,
            height: 1440,
            x: 1152,
            y: 0,
            preset: "xiaohongshu_3_4",
            background: "#F9F7F2",
            html: `<div style="width:100%;height:100%;background:#F9F7F2;color:#18181B;padding:84px;display:flex;flex-direction:column;justify-content:space-between;font-family:-apple-system,'PingFang SC',sans-serif;box-sizing:border-box;">
  <div>
    <div style="font-size:24px;font-weight:700;color:var(--design-accent,#D97757);letter-spacing:0.08em;margin-bottom:24px;">02 · WORKFLOW</div>
    <h2 style="font-size:74px;line-height:1.15;font-weight:800;margin:0 0 48px;">选中任意画板<br/>点「询问 Orrery」精修</h2>
    <div style="display:grid;gap:28px;">
      <div style="padding:36px;border-radius:var(--design-radius,24px);background:#FFFFFF;border:1px solid rgba(24,24,27,0.08);box-shadow:0 12px 32px rgba(24,24,27,0.05);">
        <div style="font-size:32px;font-weight:700;margin-bottom:12px;">增量局部改稿</div>
        <div style="font-size:26px;line-height:1.6;color:#52525B;">只修改你选中的单张画板，其余画板丝毫不动，保留统一版式节奏。</div>
      </div>
      <div style="padding:36px;border-radius:var(--design-radius,24px);background:#FFFFFF;border:1px solid rgba(24,24,27,0.08);box-shadow:0 12px 32px rgba(24,24,27,0.05);">
        <div style="font-size:32px;font-weight:700;margin-bottom:12px;">一键批量导图</div>
        <div style="font-size:26px;line-height:1.6;color:#52525B;">自动内联真实截图素材，按顺序输出 1080×1440 高清 PNG 直接发布。</div>
      </div>
    </div>
  </div>
  <div style="display:flex;justify-content:space-between;align-items:center;padding-top:32px;border-top:1px solid rgba(24,24,27,0.1);font-size:24px;color:#71717A;">
    <span>Orrery Design Studio</span>
    <span>02 / 02</span>
  </div>
</div>`,
          },
        ],
        comments: [],
        overlays: [],
      },
    ],
  };
}

export function parseDesignCanvasDocument(
  raw: string,
  fallbackTitle = "Orrery Design"
): DesignCanvasDocument {
  try {
    const parsed = JSON.parse(raw) as Partial<DesignCanvasDocument>;
    if (parsed && Array.isArray(parsed.pages) && parsed.pages.length > 0) {
      const pages: DesignPage[] = parsed.pages.map((p, pIdx) => {
        const boards = Array.isArray(p.artboards) ? p.artboards : [];
        let cursorX = 0;
        const normalizedBoards: DesignArtboard[] = boards.map((ab, idx) => {
          const width =
            typeof ab.width === "number" && Number.isFinite(ab.width) && ab.width >= 120
              ? ab.width
              : 1080;
          const height =
            typeof ab.height === "number" && Number.isFinite(ab.height) && ab.height >= 120
              ? ab.height
              : 1440;
          const x =
            typeof ab.x === "number" && Number.isFinite(ab.x) ? ab.x : cursorX;
          const y = typeof ab.y === "number" && Number.isFinite(ab.y) ? ab.y : 0;
          cursorX = Math.max(cursorX + width + 72, x + width + 72);
          return {
            id: ab.id || `ab-${idx + 1}`,
            title: ab.title || `${idx + 1} 画板`,
            width,
            height,
            x,
            y,
            preset: ab.preset,
            background: ab.background || "#111318",
            html: typeof ab.html === "string" ? ab.html : "",
            css: typeof ab.css === "string" ? ab.css : undefined,
            tweaks: ab.tweaks,
          };
        });
        return {
          id: p.id || `page-${pIdx + 1}`,
          name: p.name || `Page ${pIdx + 1}`,
          sectionLabel: p.sectionLabel,
          artboards: normalizedBoards,
          comments: Array.isArray(p.comments) ? p.comments : [],
          overlays: Array.isArray(p.overlays) ? p.overlays : [],
        };
      });
      return {
        version: 1,
        title: parsed.title || fallbackTitle,
        subtitle: parsed.subtitle,
        activePageId: parsed.activePageId || pages[0].id,
        globalCss: parsed.globalCss,
        tokens: parsed.tokens,
        pages,
      };
    }
  } catch {
    // Fall through to HTML wrapping or starter doc
  }

  const trimmed = (raw || "").trim();
  if (trimmed.startsWith("<")) {
    return {
      version: 1,
      title: fallbackTitle,
      activePageId: "page-1",
      pages: [
        {
          id: "page-1",
          name: "Page 1",
          artboards: [
            {
              id: "ab-1",
              title: "1 画板",
              width: 1080,
              height: 1440,
              x: 0,
              y: 0,
              background: "#FFFFFF",
              html: trimmed,
            },
          ],
          comments: [],
          overlays: [],
        },
      ],
    };
  }
  return createStarterDesignCanvas(fallbackTitle);
}

export function countDesignArtboards(raw: string): number {
  try {
    const parsed = JSON.parse(raw) as Partial<DesignCanvasDocument>;
    if (!parsed || !Array.isArray(parsed.pages)) return 0;
    return parsed.pages.reduce(
      (sum, p) => sum + (Array.isArray(p.artboards) ? p.artboards.length : 0),
      0
    );
  } catch {
    return 0;
  }
}

export function extractDesignArtboardTitles(raw: string, max = 4): string[] {
  try {
    const parsed = JSON.parse(raw) as Partial<DesignCanvasDocument>;
    if (!parsed || !Array.isArray(parsed.pages)) return [];
    const titles: string[] = [];
    for (const p of parsed.pages) {
      if (!Array.isArray(p.artboards)) continue;
      for (const ab of p.artboards) {
        if (ab.title) titles.push(ab.title);
        if (titles.length >= max) return titles;
      }
    }
    return titles;
  } catch {
    return [];
  }
}

function mergeTokens(
  globalTokens?: DesignTweakTokens,
  localTokens?: DesignTweakTokens
): DesignTweakTokens {
  return {
    accent: localTokens?.accent ?? globalTokens?.accent,
    background: localTokens?.background ?? globalTokens?.background,
    surface: localTokens?.surface ?? globalTokens?.surface,
    text: localTokens?.text ?? globalTokens?.text,
    radiusPx: localTokens?.radiusPx ?? globalTokens?.radiusPx,
    fontScale: localTokens?.fontScale ?? globalTokens?.fontScale,
    paddingScale: localTokens?.paddingScale ?? globalTokens?.paddingScale,
    theme:
      localTokens?.theme && localTokens.theme !== "auto"
        ? localTokens.theme
        : globalTokens?.theme ?? "auto",
  };
}

function buildThemeOverrideCss(tokens: DesignTweakTokens): string {
  const vars: string[] = [];
  if (tokens.accent) vars.push(`--design-accent: ${tokens.accent};`);
  if (tokens.background) vars.push(`--design-bg: ${tokens.background};`);
  if (tokens.surface) vars.push(`--design-surface: ${tokens.surface};`);
  if (tokens.text) vars.push(`--design-text: ${tokens.text};`);
  if (typeof tokens.radiusPx === "number") {
    vars.push(`--design-radius: ${tokens.radiusPx}px;`);
  }
  if (typeof tokens.fontScale === "number") {
    vars.push(`--design-font-scale: ${tokens.fontScale};`);
  }
  if (typeof tokens.paddingScale === "number") {
    vars.push(`--design-padding-scale: ${tokens.paddingScale};`);
  }

  let themeCss = "";
  if (tokens.theme === "dark") {
    themeCss = `html, body { background: #0E1015 !important; color: #F4F4F5 !important; }`;
  } else if (tokens.theme === "light") {
    themeCss = `html, body { background: #FFFFFF !important; color: #18181B !important; }`;
  } else if (tokens.theme === "editorial") {
    themeCss = `html, body { background: #F7F3EA !important; color: #1F1D1A !important; }`;
  } else if (tokens.theme === "midnight") {
    themeCss = `html, body { background: linear-gradient(160deg, #090C18 0%, #14192E 100%) !important; color: #F8FAFC !important; }`;
  }

  const fontScaleCss =
    typeof tokens.fontScale === "number" && Math.abs(tokens.fontScale - 1) > 0.005
      ? `body { zoom: ${tokens.fontScale}; }`
      : "";

  return `:root { ${vars.join(" ")} }\n${themeCss}\n${fontScaleCss}`;
}

export function buildArtboardSrcDoc(
  artboard: DesignArtboard,
  globalCss?: string,
  globalTokens?: DesignTweakTokens,
  includeEditorRuntime = false
): string {
  const merged = mergeTokens(globalTokens, artboard.tweaks);
  const overrideCss = buildThemeOverrideCss(merged);
  const baseBg = merged.background || artboard.background || "#111318";
  const baseStyle = `
    *, *::before, *::after { box-sizing: border-box; }
    html, body {
      margin: 0;
      padding: 0;
      width: ${artboard.width}px;
      height: ${artboard.height}px;
      overflow: hidden;
      background: ${baseBg};
      font-family: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", "Segoe UI", sans-serif;
      -webkit-font-smoothing: antialiased;
    }
    img { max-width: 100%; }
    ${globalCss || ""}
    ${artboard.css || ""}
    ${overrideCss}
  `;
  const editorInject = includeEditorRuntime
    ? buildArtboardEditorScript(artboard.id)
    : "";

  const rawHtml = (artboard.html || "").trim();
  const isFullDoc = /^<!doctype\s+html/i.test(rawHtml) || /^<html[\s>]/i.test(rawHtml);
  if (isFullDoc) {
    let out = rawHtml;
    if (out.includes("</head>")) {
      out = out.replace("</head>", `<style>${baseStyle}</style></head>`);
    } else {
      out = `<style>${baseStyle}</style>${out}`;
    }
    if (editorInject) {
      out = out.includes("</body>")
        ? out.replace("</body>", `${editorInject}</body>`)
        : `${out}${editorInject}`;
    }
    return out;
  }
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <style>${baseStyle}</style>
</head>
<body>${rawHtml}${editorInject}</body>
</html>`;
}

// Cache fetched remote/local images as data URLs so PNG exports are instant & CORS-free
const imageDataUrlCache = new Map<string, string>();

async function resolveImageDataUrl(src: string): Promise<string | null> {
  const trimmed = src.trim();
  if (!trimmed || trimmed.startsWith("data:") || trimmed.startsWith("blob:")) {
    return trimmed || null;
  }
  const cached = imageDataUrlCache.get(trimmed);
  if (cached) return cached;
  try {
    if (isTauriRuntime()) {
      const dataUrl = await api.fetchImageAsDataUrl(trimmed);
      imageDataUrlCache.set(trimmed, dataUrl);
      return dataUrl;
    }
    const resp = await fetch(trimmed);
    if (!resp.ok) return null;
    const blob = await resp.blob();
    const dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ""));
      reader.onerror = () => reject(new Error("read failed"));
      reader.readAsDataURL(blob);
    });
    if (dataUrl) imageDataUrlCache.set(trimmed, dataUrl);
    return dataUrl || null;
  } catch {
    return null;
  }
}

async function inlineExternalImagesInHtml(html: string): Promise<string> {
  const urls = new Set<string>();
  const imgSrcRe = /(<img\b[^>]*?\bsrc=["'])([^"']+)(["'])/gi;
  let m: RegExpExecArray | null;
  while ((m = imgSrcRe.exec(html)) !== null) {
    const u = m[2].trim();
    if (u && !u.startsWith("data:") && !u.startsWith("blob:")) urls.add(u);
  }
  const cssUrlRe = /url\((["']?)([^)"']+)\1\)/gi;
  while ((m = cssUrlRe.exec(html)) !== null) {
    const u = m[2].trim();
    if (
      u &&
      !u.startsWith("data:") &&
      !u.startsWith("blob:") &&
      (u.startsWith("http://") ||
        u.startsWith("https://") ||
        u.startsWith("file://") ||
        u.startsWith("/"))
    ) {
      urls.add(u);
    }
  }
  if (urls.size === 0) return html;

  const replacements = new Map<string, string>();
  await Promise.all(
    Array.from(urls).map(async (u) => {
      const dataUrl = await resolveImageDataUrl(u);
      if (dataUrl) replacements.set(u, dataUrl);
    })
  );

  let out = html;
  for (const [orig, dataUrl] of replacements.entries()) {
    out = out.split(orig).join(dataUrl);
  }
  return out;
}

async function rasterizeArtboardToPng(
  artboard: DesignArtboard,
  globalCss?: string,
  globalTokens?: DesignTweakTokens,
  scale = 1
): Promise<string> {
  const rawDoc = buildArtboardSrcDoc(artboard, globalCss, globalTokens);
  const inlinedDoc = await inlineExternalImagesInHtml(rawDoc);

  // Mount a hidden offscreen iframe so WebKit parses HTML cleanly and decodes all images
  const iframe = document.createElement("iframe");
  iframe.style.position = "fixed";
  iframe.style.left = "-99999px";
  iframe.style.top = "-99999px";
  iframe.style.width = `${artboard.width}px`;
  iframe.style.height = `${artboard.height}px`;
  iframe.style.border = "0";
  iframe.style.visibility = "hidden";
  document.body.appendChild(iframe);

  try {
    await new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (!done) {
          done = true;
          resolve();
        }
      };
      iframe.onload = finish;
      iframe.srcdoc = inlinedDoc;
      setTimeout(finish, 1800);
    });

    const doc = iframe.contentDocument;
    if (!doc || !doc.documentElement) {
      throw new Error("画板文档渲染失败");
    }

    // Wait for embedded images inside iframe to finish decoding
    const imgs = Array.from(doc.querySelectorAll("img"));
    await Promise.all(
      imgs.map(
        (img) =>
          new Promise<void>((resolve) => {
            if (img.complete) {
              resolve();
              return;
            }
            img.onload = () => resolve();
            img.onerror = () => resolve();
            setTimeout(resolve, 1200);
          })
      )
    );

    const serialized = new XMLSerializer().serializeToString(doc.documentElement);
    const svgMarkup = `<svg xmlns="http://www.w3.org/2000/svg" width="${artboard.width}" height="${artboard.height}" viewBox="0 0 ${artboard.width} ${artboard.height}"><foreignObject x="0" y="0" width="100%" height="100%">${serialized}</foreignObject></svg>`;

    const svgBlob = new Blob([svgMarkup], {
      type: "image/svg+xml;charset=utf-8",
    });
    const svgUrl = URL.createObjectURL(svgBlob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("SVG 光栅化失败"));
        image.src = svgUrl;
      });
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(artboard.width * scale);
      canvas.height = Math.round(artboard.height * scale);
      const ctx = canvas.getContext("2d");
      if (!ctx) throw new Error("Canvas 上下文创建失败");
      ctx.scale(scale, scale);
      ctx.drawImage(img, 0, 0, artboard.width, artboard.height);
      return canvas.toDataURL("image/png");
    } finally {
      URL.revokeObjectURL(svgUrl);
    }
  } finally {
    document.body.removeChild(iframe);
  }
}

function buildStandaloneGalleryHtml(doc: DesignCanvasDocument, page: DesignPage): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const cards = page.artboards
    .map((ab) => {
      const srcDoc = buildArtboardSrcDoc(ab, doc.globalCss, doc.tokens).replace(
        /"/g,
        "&quot;"
      );
      return `<div class="card">
        <div class="meta"><strong>${esc(ab.title)}</strong><span>${ab.width}×${ab.height}</span></div>
        <div class="frame" style="width:${Math.round(ab.width * 0.35)}px;height:${Math.round(ab.height * 0.35)}px;">
          <iframe srcdoc="${srcDoc}" style="width:${ab.width}px;height:${ab.height}px;transform:scale(0.35);transform-origin:0 0;border:0;"></iframe>
        </div>
      </div>`;
    })
    .join("\n");
  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>${esc(doc.title)}</title>
<style>
  body { margin: 0; padding: 32px; background: #F5F4F0; font-family: -apple-system, "PingFang SC", sans-serif; color: #18181B; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  p { font-size: 13px; color: #71717A; margin: 0 0 24px; }
  .grid { display: flex; flex-wrap: wrap; gap: 24px; align-items: flex-start; }
  .card { display: flex; flex-direction: column; gap: 8px; }
  .meta { display: flex; justify-content: space-between; font-size: 12px; color: #52525B; }
  .frame { overflow: hidden; border-radius: 12px; box-shadow: 0 10px 28px rgba(0,0,0,0.12); background: #111; }
</style>
</head>
<body>
  <h1>${esc(doc.title)}</h1>
  <p>${esc(page.sectionLabel || page.name)}</p>
  <div class="grid">${cards}</div>
</body>
</html>`;
}

type CanvasTool = "select" | "hand" | "text" | "frame" | "comment" | "pen" | "rect" | "ellipse";

interface DesignStudioProps {
  document: DesignCanvasDocument;
  onChange: (next: DesignCanvasDocument) => void;
  onSave: (next?: DesignCanvasDocument) => void;
  onAskAssistant?: (prompt: string) => void;
  onNotify?: (message: string, isError?: boolean) => void;
}

export function DesignStudio({
  document: doc,
  onChange,
  onSave,
  onAskAssistant,
  onNotify,
}: DesignStudioProps) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [zoom, setZoom] = useState(0.32);
  const [pan, setPan] = useState({ x: 48, y: 76 });
  const [tool, setTool] = useState<CanvasTool>("select");
  const [spacePressed, setSpacePressed] = useState(false);
  const [selectedArtboardId, setSelectedArtboardId] = useState<string | null>(null);
  const [selectedOverlayId, setSelectedOverlayId] = useState<string | null>(null);
  const [activeCommentId, setActiveCommentId] = useState<string | null>(null);

  // Direct in-artboard element editing state (click / drag / inline text / style bar)
  const [editingArtboardId, setEditingArtboardId] = useState<string | null>(null);
  const [selectedElement, setSelectedElement] =
    useState<SelectedArtboardElementInfo | null>(null);
  const iframeRefs = useRef<Map<string, HTMLIFrameElement>>(new Map());
  const localCommittedHtmlRef = useRef<Map<string, string>>(new Map());
  const stableSrcDocRef = useRef<
    Map<string, { metaKey: string; srcDoc: string }>
  >(new Map());
  const undoStackRef = useRef<DesignCanvasDocument[]>([]);
  const [canUndo, setCanUndo] = useState(false);
  const docRef = useRef(doc);
  docRef.current = doc;

  // Popovers & modal states
  const [pageMenuOpen, setPageMenuOpen] = useState(false);
  const [globalTweakOpen, setGlobalTweakOpen] = useState(false);
  const [boardTweakId, setBoardTweakId] = useState<string | null>(null);
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [frameMenuOpen, setFrameMenuOpen] = useState(false);
  const [shapeMenuOpen, setShapeMenuOpen] = useState(false);
  const [showComments, setShowComments] = useState(true);
  const [exporting, setExporting] = useState<string | null>(null);

  // Presenter / Fullscreen expanded artboard
  const [presenterIdx, setPresenterIdx] = useState<number | null>(null);

  // Ask Orrery contextual floating bar
  const [askOpen, setAskOpen] = useState(false);
  const [askInput, setAskInput] = useState("");
  const askInputRef = useRef<HTMLInputElement | null>(null);

  // Drag / Pan / Pen interaction refs
  const panDragRef = useRef<{
    startX: number;
    startY: number;
    origPanX: number;
    origPanY: number;
  } | null>(null);
  const boardDragRef = useRef<{
    id: string;
    startX: number;
    startY: number;
    origX: number;
    origY: number;
  } | null>(null);
  const penStrokeRef = useRef<{
    id: string;
    points: [number, number][];
  } | null>(null);
  const [draftStroke, setDraftStroke] = useState<[number, number][] | null>(null);

  // Inline section label editing
  const [editingSection, setEditingSection] = useState(false);

  const activePage = useMemo(() => {
    return (
      doc.pages.find((p) => p.id === doc.activePageId) ||
      doc.pages[0] ||
      createStarterDesignCanvas(doc.title).pages[0]
    );
  }, [doc]);

  const artboards = activePage.artboards;
  const comments = activePage.comments ?? [];
  const overlays = activePage.overlays ?? [];

  const selectedArtboard = useMemo(
    () => artboards.find((a) => a.id === selectedArtboardId) ?? null,
    [artboards, selectedArtboardId]
  );

  // Update active page helper
  const updateActivePage = useCallback(
    (updater: (page: DesignPage) => DesignPage) => {
      const next: DesignCanvasDocument = {
        ...doc,
        pages: doc.pages.map((p) => (p.id === activePage.id ? updater(p) : p)),
      };
      onChange(next);
      return next;
    },
    [activePage.id, doc, onChange]
  );

  // Broadcast active edit mode to each artboard iframe
  const postToArtboardIframe = useCallback(
    (artboardId: string, payload: Record<string, unknown>) => {
      const iframe = iframeRefs.current.get(artboardId);
      iframe?.contentWindow?.postMessage({ ...payload, artboardId }, "*");
    },
    []
  );

  useEffect(() => {
    for (const ab of artboards) {
      postToArtboardIframe(ab.id, {
        type: "orrery-design-edit-mode",
        active: editingArtboardId === ab.id && tool === "select" && !spacePressed,
      });
    }
    if (!editingArtboardId) {
      setSelectedElement(null);
    }
  }, [artboards, editingArtboardId, postToArtboardIframe, spacePressed, tool]);

  // Listen for element selection & live HTML edits from artboard iframes
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      const msg = e.data;
      if (!msg || typeof msg !== "object") return;
      if (msg.type === "orrery-design-el-selected") {
        if (msg.artboardId === editingArtboardId) {
          setSelectedElement(msg.info ?? null);
        }
        return;
      }
      if (msg.type === "orrery-design-exit-edit") {
        setEditingArtboardId(null);
        setSelectedElement(null);
        return;
      }
      if (
        msg.type === "orrery-design-html-changed" &&
        typeof msg.artboardId === "string" &&
        typeof msg.html === "string"
      ) {
        const curDoc = docRef.current;
        undoStackRef.current = [...undoStackRef.current.slice(-24), curDoc];
        setCanUndo(true);
        localCommittedHtmlRef.current.set(msg.artboardId, msg.html);
        const nextDoc: DesignCanvasDocument = {
          ...curDoc,
          pages: curDoc.pages.map((p) => ({
            ...p,
            artboards: p.artboards.map((ab) =>
              ab.id === msg.artboardId ? { ...ab, html: msg.html } : ab
            ),
          })),
        };
        onChange(nextDoc);
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [editingArtboardId, onChange]);

  const handleUndo = useCallback(() => {
    const prev = undoStackRef.current.pop();
    setCanUndo(undoStackRef.current.length > 0);
    if (!prev) return;
    // Clear localCommittedHtmlRef so iframes reload cleanly with the undone HTML
    localCommittedHtmlRef.current.clear();
    stableSrcDocRef.current.clear();
    setSelectedElement(null);
    onChange(prev);
    onNotify?.("已撤销上一步元素修改");
  }, [onChange, onNotify]);

  const patchSelectedElement = useCallback(
    (patch: ElementStylePatch) => {
      if (!selectedElement) return;
      postToArtboardIframe(selectedElement.artboardId, {
        type: "orrery-design-patch-el",
        patch,
      });
    },
    [postToArtboardIframe, selectedElement]
  );

  const handleReplaceSelectedImage = useCallback(async () => {
    if (!selectedElement || !selectedElement.isImage) return;
    try {
      if (isTauriRuntime()) {
        const picked = await openFileDialog({
          multiple: false,
          filters: [
            {
              name: "图片文件",
              extensions: ["png", "jpg", "jpeg", "webp", "gif", "svg"],
            },
          ],
        });
        if (!picked || typeof picked !== "string") return;
        const dataUrl = await api.fetchImageAsDataUrl(picked);
        patchSelectedElement({ imageSrc: dataUrl });
        onNotify?.("已替换图片元素");
        return;
      }
      const url = window.prompt("输入新图片链接或 data URL：", selectedElement.imageSrc || "");
      if (url && url.trim()) {
        patchSelectedElement({ imageSrc: url.trim() });
      }
    } catch (err) {
      onNotify?.(`替换图片失败：${String(err)}`, true);
    }
  }, [onNotify, patchSelectedElement, selectedElement]);

  // Compute stable srcDoc for live artboard iframes so direct DOM edits never reload the iframe
  const getLiveArtboardSrcDoc = (ab: DesignArtboard): string => {
    const metaKey = JSON.stringify({
      w: ab.width,
      h: ab.height,
      bg: ab.background ?? "",
      css: ab.css ?? "",
      gcss: doc.globalCss ?? "",
      gt: doc.tokens ?? null,
      lt: ab.tweaks ?? null,
    });
    const cached = stableSrcDocRef.current.get(ab.id);
    const localHtml = localCommittedHtmlRef.current.get(ab.id);
    if (cached && cached.metaKey === metaKey && localHtml === ab.html) {
      return cached.srcDoc;
    }
    const fresh = buildArtboardSrcDoc(ab, doc.globalCss, doc.tokens, true);
    stableSrcDocRef.current.set(ab.id, { metaKey, srcDoc: fresh });
    localCommittedHtmlRef.current.set(ab.id, ab.html);
    return fresh;
  };

  // Fit all artboards cleanly into viewport (just like the Claude Design screenshot!)
  const fitAllArtboards = useCallback(() => {
    const vp = viewportRef.current;
    if (!vp || artboards.length === 0) return;
    const rect = vp.getBoundingClientRect();
    if (rect.width < 40 || rect.height < 40) return;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const ab of artboards) {
      minX = Math.min(minX, ab.x);
      minY = Math.min(minY, ab.y - 68);
      maxX = Math.max(maxX, ab.x + ab.width);
      maxY = Math.max(maxY, ab.y + ab.height);
    }
    const contentW = Math.max(200, maxX - minX);
    const contentH = Math.max(200, maxY - minY);
    const padX = 56;
    const padTop = 52;
    const padBottom = 104; // leave breathing room for floating bottom toolbar
    const availW = Math.max(160, rect.width - padX * 2);
    const availH = Math.max(160, rect.height - padTop - padBottom);
    const nextZoom = Math.min(0.95, Math.max(0.12, Math.min(availW / contentW, availH / contentH)));
    const panX = (rect.width - contentW * nextZoom) / 2 - minX * nextZoom;
    const panY = padTop + (availH - contentH * nextZoom) / 2 - minY * nextZoom;
    setZoom(nextZoom);
    setPan({ x: panX, y: panY });
  }, [artboards]);

  // Auto-fit when canvas first mounts or page / artboard count changes
  const autoFitKey = `${activePage.id}:${artboards.length}:${artboards.map((a) => `${a.width}x${a.height}`).join(",")}`;
  useEffect(() => {
    const raf = requestAnimationFrame(() => fitAllArtboards());
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autoFitKey]);

  // Spacebar hand pan + Escape reset + Presenter keyboard nav
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inInput =
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable);

      if (presenterIdx !== null) {
        if (e.key === "Escape") {
          setPresenterIdx(null);
        } else if (e.key === "ArrowRight" || e.key === " ") {
          e.preventDefault();
          setPresenterIdx((prev) =>
            prev === null ? null : Math.min(artboards.length - 1, prev + 1)
          );
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          setPresenterIdx((prev) => (prev === null ? null : Math.max(0, prev - 1)));
        }
        return;
      }

      if (inInput) return;

      if (e.code === "Space" && !e.repeat) {
        e.preventDefault();
        setSpacePressed(true);
      } else if (e.key === "Escape") {
        setEditingArtboardId(null);
        setSelectedElement(null);
        setTool("select");
        setAskOpen(false);
        setGlobalTweakOpen(false);
        setBoardTweakId(null);
        setShareMenuOpen(false);
        setFrameMenuOpen(false);
        setShapeMenuOpen(false);
        setPageMenuOpen(false);
        setActiveCommentId(null);
      } else if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z" && !e.shiftKey) {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          handleUndo();
        }
      } else if ((e.metaKey || e.ctrlKey) && e.key === "0") {
        e.preventDefault();
        fitAllArtboards();
      } else if ((e.metaKey || e.ctrlKey) && (e.key === "=" || e.key === "+")) {
        e.preventDefault();
        setZoom((z) => Math.min(2, +(z * 1.18).toFixed(3)));
      } else if ((e.metaKey || e.ctrlKey) && e.key === "-") {
        e.preventDefault();
        setZoom((z) => Math.max(0.1, +(z / 1.18).toFixed(3)));
      } else if ((e.key === "Backspace" || e.key === "Delete") && selectedOverlayId) {
        updateActivePage((p) => ({
          ...p,
          overlays: (p.overlays ?? []).filter((o) => o.id !== selectedOverlayId),
        }));
        setSelectedOverlayId(null);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === "Space") setSpacePressed(false);
    };
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("keyup", onKeyUp);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keyup", onKeyUp);
    };
  }, [artboards.length, fitAllArtboards, presenterIdx, selectedOverlayId, updateActivePage]);

  // Native non-passive wheel listener for smooth pinch-zoom & trackpad pan
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey) {
        const rect = vp.getBoundingClientRect();
        const cursorX = e.clientX - rect.left;
        const cursorY = e.clientY - rect.top;
        const factor = Math.exp(-e.deltaY * 0.006);
        setZoom((prevZoom) => {
          const nextZoom = Math.min(2.2, Math.max(0.1, prevZoom * factor));
          const ratio = nextZoom / prevZoom;
          setPan((prevPan) => ({
            x: cursorX - (cursorX - prevPan.x) * ratio,
            y: cursorY - (cursorY - prevPan.y) * ratio,
          }));
          return nextZoom;
        });
      } else {
        setPan((prev) => ({
          x: prev.x - e.deltaX,
          y: prev.y - e.deltaY,
        }));
      }
    };
    vp.addEventListener("wheel", onWheel, { passive: false });
    return () => vp.removeEventListener("wheel", onWheel);
  }, []);

  const screenToCanvas = useCallback(
    (clientX: number, clientY: number) => {
      const vp = viewportRef.current;
      if (!vp) return { x: 0, y: 0 };
      const rect = vp.getBoundingClientRect();
      return {
        x: (clientX - rect.left - pan.x) / zoom,
        y: (clientY - rect.top - pan.y) / zoom,
      };
    },
    [pan.x, pan.y, zoom]
  );

  const findArtboardAtPoint = useCallback(
    (cx: number, cy: number): DesignArtboard | null => {
      for (const ab of artboards) {
        if (cx >= ab.x && cx <= ab.x + ab.width && cy >= ab.y && cy <= ab.y + ab.height) {
          return ab;
        }
      }
      return null;
    },
    [artboards]
  );

  const handleCanvasPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button === 1 || tool === "hand" || spacePressed) {
      panDragRef.current = {
        startX: e.clientX,
        startY: e.clientY,
        origPanX: pan.x,
        origPanY: pan.y,
      };
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }

    const pt = screenToCanvas(e.clientX, e.clientY);
    const hitBoard = findArtboardAtPoint(pt.x, pt.y);

    if (tool === "pen") {
      const id = `stroke-${Date.now()}`;
      penStrokeRef.current = { id, points: [[Math.round(pt.x), Math.round(pt.y)]] };
      setDraftStroke([[Math.round(pt.x), Math.round(pt.y)]]);
      (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
      return;
    }

    if (tool === "comment") {
      const id = `cmt-${Date.now()}`;
      const newComment: DesignCommentPin = {
        id,
        artboardId: hitBoard?.id,
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        text: "",
        createdAt: new Date().toISOString(),
      };
      updateActivePage((p) => ({
        ...p,
        comments: [...(p.comments ?? []), newComment],
      }));
      if (hitBoard) setSelectedArtboardId(hitBoard.id);
      setShowComments(true);
      setActiveCommentId(id);
      setTool("select");
      return;
    }

    if (tool === "text") {
      const id = `ov-txt-${Date.now()}`;
      const item: DesignOverlayElement = {
        id,
        type: "text",
        artboardId: hitBoard?.id,
        x: Math.round(pt.x),
        y: Math.round(pt.y),
        text: "双击输入标注文字",
        color: doc.tokens?.accent || "#D97757",
        fontSize: 36,
      };
      updateActivePage((p) => ({
        ...p,
        overlays: [...(p.overlays ?? []), item],
      }));
      setSelectedOverlayId(id);
      setTool("select");
      return;
    }

    if (tool === "rect" || tool === "ellipse") {
      const id = `ov-${tool}-${Date.now()}`;
      const item: DesignOverlayElement = {
        id,
        type: tool,
        artboardId: hitBoard?.id,
        x: Math.round(pt.x - 160),
        y: Math.round(pt.y - 100),
        w: 320,
        h: 200,
        color: doc.tokens?.accent || "#D97757",
      };
      updateActivePage((p) => ({
        ...p,
        overlays: [...(p.overlays ?? []), item],
      }));
      setSelectedOverlayId(id);
      setTool("select");
      return;
    }

    // Select mode: click empty background deselects
    if (!hitBoard) {
      setSelectedArtboardId(null);
      setEditingArtboardId(null);
      setSelectedElement(null);
      setSelectedOverlayId(null);
      setActiveCommentId(null);
    }
  };

  const handleCanvasPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (panDragRef.current) {
      const dx = e.clientX - panDragRef.current.startX;
      const dy = e.clientY - panDragRef.current.startY;
      setPan({
        x: panDragRef.current.origPanX + dx,
        y: panDragRef.current.origPanY + dy,
      });
      return;
    }
    if (boardDragRef.current) {
      const dx = (e.clientX - boardDragRef.current.startX) / zoom;
      const dy = (e.clientY - boardDragRef.current.startY) / zoom;
      const targetId = boardDragRef.current.id;
      const nx = Math.round(boardDragRef.current.origX + dx);
      const ny = Math.round(boardDragRef.current.origY + dy);
      updateActivePage((p) => ({
        ...p,
        artboards: p.artboards.map((ab) =>
          ab.id === targetId ? { ...ab, x: nx, y: ny } : ab
        ),
      }));
      return;
    }
    if (penStrokeRef.current) {
      const pt = screenToCanvas(e.clientX, e.clientY);
      const nextPt: [number, number] = [Math.round(pt.x), Math.round(pt.y)];
      const pts = penStrokeRef.current.points;
      const last = pts[pts.length - 1];
      if (!last || Math.hypot(nextPt[0] - last[0], nextPt[1] - last[1]) >= 8) {
        pts.push(nextPt);
        setDraftStroke([...pts]);
      }
    }
  };

  const handleCanvasPointerUp = () => {
    panDragRef.current = null;
    if (boardDragRef.current) {
      boardDragRef.current = null;
    }
    if (penStrokeRef.current) {
      const finished = penStrokeRef.current;
      penStrokeRef.current = null;
      setDraftStroke(null);
      if (finished.points.length >= 2) {
        const strokeEl: DesignOverlayElement = {
          id: finished.id,
          type: "stroke",
          x: finished.points[0][0],
          y: finished.points[0][1],
          color: doc.tokens?.accent || "#EF4444",
          points: finished.points,
        };
        updateActivePage((p) => ({
          ...p,
          overlays: [...(p.overlays ?? []), strokeEl],
        }));
      }
    }
  };

  const handleAddArtboard = (presetId: string) => {
    const preset =
      DESIGN_ARTBOARD_PRESETS.find((p) => p.id === presetId) ??
      DESIGN_ARTBOARD_PRESETS[0];
    const nextX = artboards.reduce(
      (max, ab) => Math.max(max, ab.x + ab.width + 72),
      0
    );
    const num = artboards.length + 1;
    const newBoard: DesignArtboard = {
      id: `ab-${Date.now()}`,
      title: `${num} 新画板`,
      width: preset.width,
      height: preset.height,
      x: nextX,
      y: 0,
      preset: preset.id,
      background: "#12141A",
      html: `<div style="width:100%;height:100%;background:#12141A;color:#F8FAFC;padding:72px;display:flex;flex-direction:column;justify-content:center;align-items:center;text-align:center;font-family:-apple-system,'PingFang SC',sans-serif;box-sizing:border-box;">
  <div style="font-size:26px;color:var(--design-accent,#D97757);font-weight:700;margin-bottom:20px;">${preset.label} · ${preset.width}×${preset.height}</div>
  <h2 style="font-size:64px;margin:0 0 24px;">画板 ${num}</h2>
  <p style="font-size:28px;color:rgba(248,250,252,0.65);max-width:720px;line-height:1.6;">选中此画板后点击下方「询问 Orrery」，告诉我你想画的内容。</p>
</div>`,
    };
    const nextDoc = updateActivePage((p) => ({
      ...p,
      artboards: [...p.artboards, newBoard],
    }));
    onSave(nextDoc);
    setSelectedArtboardId(newBoard.id);
    setFrameMenuOpen(false);
    setTool("select");
  };

  const handleDeleteArtboard = (id: string) => {
    if (artboards.length <= 1) {
      onNotify?.("至少保留 1 张画板", true);
      return;
    }
    const nextDoc = updateActivePage((p) => ({
      ...p,
      artboards: p.artboards.filter((a) => a.id !== id),
      comments: (p.comments ?? []).filter((c) => c.artboardId !== id),
    }));
    if (selectedArtboardId === id) setSelectedArtboardId(null);
    if (boardTweakId === id) setBoardTweakId(null);
    onSave(nextDoc);
  };

  const handleExportSinglePng = async (ab: DesignArtboard, scale = 1) => {
    if (exporting) return;
    setExporting(`正在导出「${ab.title}」PNG…`);
    try {
      const dataUrl = await rasterizeArtboardToPng(
        ab,
        doc.globalCss,
        doc.tokens,
        scale
      );
      const outcome = await savePngWithDialog({
        suggestedName: ab.title,
        dataUrl,
      });
      if (!outcome.cancelled) {
        onNotify?.(`已导出高清图片：${outcome.filename}`);
      }
    } catch (err) {
      onNotify?.(`导出 PNG 失败：${String(err)}`, true);
    } finally {
      setExporting(null);
    }
  };

  const handleExportAllPngs = async (scale = 1) => {
    if (exporting || artboards.length === 0) return;
    setShareMenuOpen(false);
    setExporting(`正在批量渲染 ${artboards.length} 张画板…`);
    try {
      const rendered: Array<{ filename: string; dataUrl: string }> = [];
      for (let i = 0; i < artboards.length; i++) {
        const ab = artboards[i];
        setExporting(`正在渲染 ${i + 1}/${artboards.length}：${ab.title}…`);
        const dataUrl = await rasterizeArtboardToPng(
          ab,
          doc.globalCss,
          doc.tokens,
          scale
        );
        const prefix = String(i + 1).padStart(2, "0");
        const cleanTitle = sanitizeFilename(ab.title, `artboard_${prefix}`);
        const filename = cleanTitle.startsWith(prefix) || cleanTitle.startsWith(String(i + 1))
          ? `${cleanTitle}.png`
          : `${prefix}_${cleanTitle}.png`;
        rendered.push({ filename, dataUrl });
      }
      const res = await saveDesignPngBatchWithDialog({ files: rendered });
      if (!res.cancelled) {
        onNotify?.(
          res.dirPath
            ? `已按顺序导出 ${res.count} 张高清 PNG 到 ${res.dirPath}`
            : `已按顺序导出 ${res.count} 张高清 PNG`
        );
        if (res.dirPath && isTauriRuntime()) {
          api.revealInFinder(res.dirPath).catch(() => {});
        }
      }
    } catch (err) {
      onNotify?.(`批量导出失败：${String(err)}`, true);
    } finally {
      setExporting(null);
    }
  };

  const handleExportHtmlGallery = async () => {
    setShareMenuOpen(false);
    const html = buildStandaloneGalleryHtml(doc, activePage);
    const outcome = await saveTextWithDialog({
      suggestedName: `${doc.title}_${activePage.name}`,
      extension: "html",
      filterLabel: "独立设计画廊 (.html)",
      content: html,
      mime: "text/html;charset=utf-8",
    });
    if (!outcome.cancelled) {
      onNotify?.(`已导出设计画廊：${outcome.filename}`);
    }
  };

  const handleSubmitAskOrrery = () => {
    const clean = sanitizeInputText(askInput).trim();
    const targetBoard = selectedArtboard;
    const relevantComments = comments.filter(
      (c) =>
        !c.resolved &&
        c.text.trim() &&
        (!targetBoard || !c.artboardId || c.artboardId === targetBoard.id)
    );
    if (!clean && relevantComments.length === 0) return;

    const lines: string[] = [];
    if (selectedElement && targetBoard && selectedElement.artboardId === targetBoard.id) {
      const idx = artboards.findIndex((a) => a.id === targetBoard.id) + 1;
      lines.push(
        `请使用 \`design_artboard_patch\` 仅修改当前设计画布「${doc.title}」中第 ${idx} 张画板（artboard_id="${targetBoard.id}"，标题「${targetBoard.title}」）里的指定元素，保持该画板其余区域与其他画板不变。`
      );
      lines.push(
        `\n选中元素信息：\n- 标签：<${selectedElement.tagName}>（选择器：\`${selectedElement.selector}\`）` +
          (selectedElement.textPreview ? `\n- 当前文字：「${selectedElement.textPreview}」` : "") +
          `\n- 元素 HTML 片段：\n\`\`\`html\n${selectedElement.outerHtmlSnippet}\n\`\`\``
      );
    } else if (targetBoard) {
      const idx = artboards.findIndex((a) => a.id === targetBoard.id) + 1;
      lines.push(
        `请使用 \`design_artboard_patch\` 仅修改当前设计画布「${doc.title}」中的第 ${idx} 张画板（artboard_id="${targetBoard.id}"，标题「${targetBoard.title}」，尺寸 ${targetBoard.width}×${targetBoard.height}），保持其他画板不变。`
      );
    } else {
      lines.push(
        `请针对当前设计画布「${doc.title}」（共 ${artboards.length} 张画板）进行修改（如果只涉及单张画板请优先使用 \`design_artboard_patch\`）。`
      );
    }
    if (relevantComments.length > 0) {
      lines.push("\n画布批注：");
      relevantComments.forEach((c, i) => {
        lines.push(`${i + 1}. ${c.text.trim()}`);
      });
    }
    if (clean) {
      lines.push(`\n具体要求：${clean}`);
    }

    onSave(doc);
    onAskAssistant?.(lines.join("\n"));
    setAskInput("");
    setAskOpen(false);
  };

  const updateGlobalTokens = (patch: Partial<DesignTweakTokens>) => {
    const next: DesignCanvasDocument = {
      ...doc,
      tokens: { ...(doc.tokens ?? {}), ...patch },
    };
    onChange(next);
  };

  const updateArtboardTokens = (
    artboardId: string,
    patch: Partial<DesignTweakTokens>
  ) => {
    updateActivePage((p) => ({
      ...p,
      artboards: p.artboards.map((ab) =>
        ab.id === artboardId
          ? { ...ab, tweaks: { ...(ab.tweaks ?? {}), ...patch } }
          : ab
      ),
    }));
  };

  const handleAddPage = () => {
    const num = doc.pages.length + 1;
    const newPageId = `page-${Date.now()}`;
    const starterBoard = createStarterDesignCanvas().pages[0].artboards[0];
    const newPage: DesignPage = {
      id: newPageId,
      name: `Page ${num}`,
      sectionLabel: `Page ${num} · 3:4 · 1080×1440`,
      artboards: [{ ...starterBoard, id: `ab-${Date.now()}`, title: "1 封面" }],
      comments: [],
      overlays: [],
    };
    const next: DesignCanvasDocument = {
      ...doc,
      activePageId: newPageId,
      pages: [...doc.pages, newPage],
    };
    onChange(next);
    onSave(next);
    setPageMenuOpen(false);
  };

  const openCommentCount = comments.filter((c) => !c.resolved).length;
  const cursorStyle =
    spacePressed || tool === "hand"
      ? "cursor-grab active:cursor-grabbing"
      : tool === "pen" || tool === "rect" || tool === "ellipse" || tool === "text" || tool === "comment"
      ? "cursor-crosshair"
      : "cursor-default";

  return (
    <div className="relative h-full w-full flex flex-col overflow-hidden bg-[#F7F6F3] dark:bg-[#161618] select-none">
      {/* Top Canvas Bar (Claude Design Style: Page 1 ⌄ | Zoom | ▷ Tweak Comment Share) */}
      <div className="shrink-0 h-11 px-3 border-b border-[var(--border-subtle)]/80 bg-[#FFFDFA]/92 dark:bg-[#1D1C1A]/92 backdrop-blur-md flex items-center justify-between gap-2 z-30">
        {/* Left: Page Switcher + Zoom */}
        <div className="flex items-center gap-2 min-w-0">
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setPageMenuOpen((v) => !v);
                setGlobalTweakOpen(false);
                setShareMenuOpen(false);
              }}
              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <span>{activePage.name}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[var(--text-muted)]" />
            </button>
            {pageMenuOpen && (
              <div className="absolute left-0 top-full mt-1 w-48 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-xl py-1 z-50">
                {doc.pages.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      onChange({ ...doc, activePageId: p.id });
                      setSelectedArtboardId(null);
                      setPageMenuOpen(false);
                    }}
                    className={`w-full px-3 py-1.5 text-left text-xs flex items-center justify-between hover:bg-[var(--bg-hover)] cursor-pointer ${
                      p.id === activePage.id
                        ? "text-[var(--accent)] font-medium"
                        : "text-[var(--text-primary)]"
                    }`}
                  >
                    <span className="truncate">{p.name}</span>
                    <span className="text-[10px] text-[var(--text-muted)]">
                      {p.artboards.length} 张
                    </span>
                  </button>
                ))}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={handleAddPage}
                  className="w-full px-3 py-1.5 text-left text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)] flex items-center gap-1.5 cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>新建页面</span>
                </button>
              </div>
            )}
          </div>

          <span className="h-3.5 w-px bg-[var(--border-subtle)]" />

          <div className="inline-flex items-center gap-0.5 rounded-lg bg-[var(--bg-subtle)]/75 px-1 py-0.5">
            <button
              type="button"
              onClick={() => setZoom((z) => Math.max(0.1, +(z / 1.18).toFixed(3)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="缩小 (⌘-)"
            >
              <ZoomOut className="w-3 h-3" />
            </button>
            <button
              type="button"
              onClick={fitAllArtboards}
              className="px-1.5 py-0.5 text-[11px] font-medium tabular-nums text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
              title="自适应全部画板 (⌘0)"
            >
              {Math.round(zoom * 100)}%
            </button>
            <button
              type="button"
              onClick={() => setZoom((z) => Math.min(2.2, +(z * 1.18).toFixed(3)))}
              className="p-1 rounded hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
              title="放大 (⌘+)"
            >
              <ZoomIn className="w-3 h-3" />
            </button>
          </div>

          <span className="hidden sm:inline-flex items-center px-2 py-0.5 rounded-full bg-violet-500/10 text-violet-700 dark:text-violet-300 text-[10.5px] font-medium">
            {artboards.length} 张画板
          </span>
        </div>

        {/* Right: Play/Present | Global Tweak | Comments | Export/Share */}
        <div className="flex items-center gap-1">
          {exporting && (
            <span className="inline-flex items-center gap-1.5 px-2 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-medium mr-1">
              <Loader2 className="w-3 h-3 animate-spin" />
              <span className="max-w-[160px] truncate">{exporting}</span>
            </span>
          )}

          {canUndo && (
            <button
              type="button"
              onClick={handleUndo}
              className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
              title="撤销元素修改 (⌘Z)"
            >
              <Undo2 className="w-3.5 h-3.5" />
            </button>
          )}

          {/* Present / Play */}
          <button
            type="button"
            onClick={() => {
              const selIdx = selectedArtboardId
                ? artboards.findIndex((a) => a.id === selectedArtboardId)
                : 0;
              setPresenterIdx(selIdx >= 0 ? selIdx : 0);
            }}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            title="全屏预览 / 放映模式"
          >
            <Play className="w-3.5 h-3.5" />
          </button>

          {/* Global Tweak Popover */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setGlobalTweakOpen((v) => !v);
                setShareMenuOpen(false);
                setPageMenuOpen(false);
                setBoardTweakId(null);
              }}
              className={`p-1.5 rounded-lg cursor-pointer transition-colors ${
                globalTweakOpen
                  ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                  : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
              }`}
              title="全局视觉微调 (Tweak Tokens)"
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
            </button>
            {globalTweakOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-64 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-3.5 z-50 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[var(--text-primary)]">
                    全局风格微调
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      updateGlobalTokens({
                        accent: undefined,
                        background: undefined,
                        radiusPx: 20,
                        fontScale: 1,
                        theme: "auto",
                      })
                    }
                    className="text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer"
                  >
                    <RotateCcw className="w-3 h-3" />
                    重置
                  </button>
                </div>

                <div>
                  <div className="text-[11px] text-[var(--text-secondary)] mb-1.5">
                    主题基调
                  </div>
                  <div className="grid grid-cols-3 gap-1">
                    {THEME_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => updateGlobalTokens({ theme: opt.id })}
                        className={`px-2 py-1 rounded-lg text-[11px] border cursor-pointer transition-colors ${
                          (doc.tokens?.theme ?? "auto") === opt.id
                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] font-medium"
                            : "border-[var(--border-subtle)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div>
                  <div className="text-[11px] text-[var(--text-secondary)] mb-1.5">
                    强调色 (--design-accent)
                  </div>
                  <div className="flex items-center gap-1.5 flex-wrap">
                    {ACCENT_SWATCHES.map((hex) => (
                      <button
                        key={hex}
                        type="button"
                        onClick={() => updateGlobalTokens({ accent: hex })}
                        className={`w-5 h-5 rounded-full border cursor-pointer transition-transform hover:scale-110 ${
                          doc.tokens?.accent === hex
                            ? "ring-2 ring-offset-1 ring-[var(--text-primary)] border-white"
                            : "border-black/15"
                        }`}
                        style={{ background: hex }}
                        title={hex}
                      />
                    ))}
                    <input
                      type="color"
                      value={doc.tokens?.accent || "#D97757"}
                      onChange={(e) => updateGlobalTokens({ accent: e.target.value })}
                      className="w-5 h-5 rounded cursor-pointer border-0 p-0 bg-transparent"
                      title="自定义强调色"
                    />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-[var(--text-secondary)] mb-1">
                    <span>排版缩放</span>
                    <span className="tabular-nums">
                      {Math.round((doc.tokens?.fontScale ?? 1) * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.85}
                    max={1.2}
                    step={0.05}
                    value={doc.tokens?.fontScale ?? 1}
                    onChange={(e) =>
                      updateGlobalTokens({ fontScale: Number(e.target.value) })
                    }
                    className="w-full accent-[#D97757]"
                  />
                </div>

                <div>
                  <div className="flex justify-between text-[11px] text-[var(--text-secondary)] mb-1">
                    <span>卡片圆角</span>
                    <span className="tabular-nums">
                      {doc.tokens?.radiusPx ?? 20}px
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={36}
                    step={2}
                    value={doc.tokens?.radiusPx ?? 20}
                    onChange={(e) =>
                      updateGlobalTokens({ radiusPx: Number(e.target.value) })
                    }
                    className="w-full accent-[#D97757]"
                  />
                </div>

                <button
                  type="button"
                  onClick={() => {
                    onSave(doc);
                    setGlobalTweakOpen(false);
                  }}
                  className="w-full py-1.5 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] text-xs font-medium hover:opacity-90 cursor-pointer flex items-center justify-center gap-1.5"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>保存微调</span>
                </button>
              </div>
            )}
          </div>

          {/* Toggle Comments Visibility */}
          <button
            type="button"
            onClick={() => setShowComments((v) => !v)}
            className={`relative p-1.5 rounded-lg cursor-pointer transition-colors ${
              showComments
                ? "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                : "text-[var(--text-muted)] opacity-60 hover:opacity-100"
            }`}
            title={showComments ? "隐藏画布批注" : "显示画布批注"}
          >
            <MessageCircle className="w-3.5 h-3.5" />
            {openCommentCount > 0 && (
              <span className="absolute -top-0.5 -right-0.5 min-w-[14px] h-[14px] px-0.5 rounded-full bg-violet-600 text-white text-[9px] font-bold flex items-center justify-center">
                {openCommentCount}
              </span>
            )}
          </button>

          {/* Save */}
          <button
            type="button"
            onClick={() => onSave(doc)}
            className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
            title="保存画布"
          >
            <Save className="w-3.5 h-3.5" />
          </button>

          {/* Export / Share Dropdown */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShareMenuOpen((v) => !v);
                setGlobalTweakOpen(false);
                setPageMenuOpen(false);
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] border border-[var(--border-subtle)] text-xs font-medium text-[var(--text-primary)] cursor-pointer transition-colors"
            >
              <Share className="w-3.5 h-3.5" />
              <span>导出</span>
            </button>
            {shareMenuOpen && (
              <div className="absolute right-0 top-full mt-1.5 w-60 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl py-1.5 z-50">
                <button
                  type="button"
                  onClick={() => void handleExportAllPngs(1)}
                  className="w-full px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-[var(--text-primary)] cursor-pointer"
                >
                  <FolderDown className="w-4 h-4 text-[var(--accent)] shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium">
                      批量导出全部 {artboards.length} 张 PNG
                    </div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">
                      原始尺寸按顺序编号（直发小红书）
                    </div>
                  </div>
                </button>
                <button
                  type="button"
                  onClick={() => void handleExportAllPngs(2)}
                  className="w-full px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-[var(--text-primary)] cursor-pointer"
                >
                  <Download className="w-4 h-4 text-violet-500 shrink-0" />
                  <div className="min-w-0">
                    <div className="font-medium">批量导出 2× 超清 PNG</div>
                    <div className="text-[10.5px] text-[var(--text-muted)]">
                      Retina 双倍分辨率无损渲染
                    </div>
                  </div>
                </button>
                {selectedArtboard && (
                  <button
                    type="button"
                    onClick={() => {
                      setShareMenuOpen(false);
                      void handleExportSinglePng(selectedArtboard, 1);
                    }}
                    className="w-full px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-[var(--text-primary)] cursor-pointer"
                  >
                    <Download className="w-4 h-4 text-[var(--text-secondary)] shrink-0" />
                    <span className="truncate">
                      仅导出「{selectedArtboard.title}」PNG
                    </span>
                  </button>
                )}
                <div className="my-1 border-t border-[var(--border-subtle)]" />
                <button
                  type="button"
                  onClick={() => void handleExportHtmlGallery()}
                  className="w-full px-3.5 py-2 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2.5 text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                >
                  <FileCode2 className="w-4 h-4 shrink-0" />
                  <span>导出独立 HTML 画廊</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Infinite Zoomable & Pannable Design Canvas */}
      <div
        ref={viewportRef}
        onPointerDown={handleCanvasPointerDown}
        onPointerMove={handleCanvasPointerMove}
        onPointerUp={handleCanvasPointerUp}
        onPointerCancel={handleCanvasPointerUp}
        className={`relative flex-1 min-h-0 overflow-hidden ${cursorStyle}`}
        style={{
          backgroundImage:
            "radial-gradient(circle, rgba(120,115,105,0.22) 1px, transparent 1px)",
          backgroundSize: `${Math.max(14, Math.round(24 * zoom))}px ${Math.max(14, Math.round(24 * zoom))}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
      >
        {/* World Transform Container */}
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "0 0",
            position: "absolute",
            left: 0,
            top: 0,
          }}
        >
          {/* Section Label above artboard row (matches screenshot!) */}
          {(activePage.sectionLabel || editingSection) && (
            <div
              style={{
                position: "absolute",
                left: artboards[0]?.x ?? 0,
                top: (artboards[0]?.y ?? 0) - 108,
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {editingSection ? (
                <input
                  autoFocus
                  value={activePage.sectionLabel ?? ""}
                  onChange={(e) =>
                    updateActivePage((p) => ({
                      ...p,
                      sectionLabel: sanitizeInputText(e.target.value),
                    }))
                  }
                  onBlur={() => {
                    setEditingSection(false);
                    onSave(doc);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === "Escape") {
                      setEditingSection(false);
                      onSave(doc);
                    }
                  }}
                  style={{ fontSize: Math.round(13 / zoom) }}
                  className="bg-white/90 dark:bg-zinc-900/90 border border-[var(--accent)] rounded px-2 py-0.5 text-[var(--text-primary)] outline-none min-w-[360px]"
                />
              ) : (
                <div
                  onDoubleClick={() => setEditingSection(true)}
                  style={{ fontSize: Math.round(12.5 / zoom) }}
                  className="font-medium text-[var(--text-secondary)]/90 whitespace-nowrap tracking-tight"
                  title="双击编辑分组标题"
                >
                  {activePage.sectionLabel}
                </div>
              )}
            </div>
          )}

          {/* Artboards */}
          {artboards.map((ab, idx) => {
            const isSelected = selectedArtboardId === ab.id;
            const isEditingBoard = editingArtboardId === ab.id;
            const srcDoc = getLiveArtboardSrcDoc(ab);
            const headerFont = Math.round(13 / zoom);
            const iconSize = Math.round(14 / zoom);
            const headerOffset = Math.round(36 / zoom);

            return (
              <div
                key={ab.id}
                style={{
                  position: "absolute",
                  left: ab.x,
                  top: ab.y,
                  width: ab.width,
                  height: ab.height,
                }}
              >
                {/* Artboard Top Header Bar (Title + Tweak + Export + Expand) */}
                <div
                  style={{
                    position: "absolute",
                    left: 0,
                    top: -headerOffset,
                    width: ab.width,
                    height: headerOffset,
                    fontSize: headerFont,
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedArtboardId(ab.id);
                    if (tool === "select" && !spacePressed) {
                      boardDragRef.current = {
                        id: ab.id,
                        startX: e.clientX,
                        startY: e.clientY,
                        origX: ab.x,
                        origY: ab.y,
                      };
                      (viewportRef.current as HTMLElement | null)?.setPointerCapture(
                        e.pointerId
                      );
                    }
                  }}
                  className="flex items-center justify-between gap-2 cursor-move select-none"
                >
                  <span
                    className={`truncate font-medium ${
                      isSelected
                        ? "text-violet-600 dark:text-violet-400"
                        : "text-[var(--text-secondary)]"
                    }`}
                  >
                    {ab.title}
                  </span>
                  <div
                    className="flex items-center shrink-0"
                    style={{ gap: Math.round(6 / zoom) }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={(e: ReactMouseEvent) => {
                        e.stopPropagation();
                        setSelectedArtboardId(ab.id);
                        setTool("select");
                        setEditingArtboardId((prev) => (prev === ab.id ? null : ab.id));
                      }}
                      className={`rounded cursor-pointer flex items-center justify-center ${
                        isEditingBoard
                          ? "bg-[#7C5CFC] text-white"
                          : "hover:bg-black/8 dark:hover:bg-white/10 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                      }`}
                      style={{ padding: Math.round(4 / zoom) }}
                      title={isEditingBoard ? "退出元素编辑 (Esc)" : "直接编辑画板内元素（双击画板也可进入）"}
                    >
                      <MousePointerClick
                        style={{ width: iconSize, height: iconSize }}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(e: ReactMouseEvent) => {
                        e.stopPropagation();
                        setSelectedArtboardId(ab.id);
                        setBoardTweakId((prev) => (prev === ab.id ? null : ab.id));
                        setGlobalTweakOpen(false);
                      }}
                      className="rounded hover:bg-black/8 dark:hover:bg-white/10 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center"
                      style={{ padding: Math.round(4 / zoom) }}
                      title="微调此画板"
                    >
                      <SlidersHorizontal
                        style={{ width: iconSize, height: iconSize }}
                      />
                    </button>
                    <button
                      type="button"
                      onClick={(e: ReactMouseEvent) => {
                        e.stopPropagation();
                        void handleExportSinglePng(ab, 1);
                      }}
                      className="rounded hover:bg-black/8 dark:hover:bg-white/10 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center"
                      style={{ padding: Math.round(4 / zoom) }}
                      title="导出此画板 PNG"
                    >
                      <Download style={{ width: iconSize, height: iconSize }} />
                    </button>
                    <button
                      type="button"
                      onClick={(e: ReactMouseEvent) => {
                        e.stopPropagation();
                        setPresenterIdx(idx);
                      }}
                      className="rounded hover:bg-black/8 dark:hover:bg-white/10 text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer flex items-center justify-center"
                      style={{ padding: Math.round(4 / zoom) }}
                      title="全屏查看此画板"
                    >
                      <Maximize2 style={{ width: iconSize, height: iconSize }} />
                    </button>
                  </div>
                </div>

                {/* Per-Artboard Tweak Popover */}
                {boardTweakId === ab.id && (
                  <div
                    style={{
                      position: "absolute",
                      right: 0,
                      top: 0,
                      transform: `scale(${1 / zoom})`,
                      transformOrigin: "top right",
                      zIndex: 60,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="w-60 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-3 space-y-2.5"
                  >
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold truncate">
                        微调 · {ab.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => setBoardTweakId(null)}
                        className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-secondary)] mb-1">
                        画板标题
                      </div>
                      <input
                        value={ab.title}
                        onChange={(e) =>
                          updateActivePage((p) => ({
                            ...p,
                            artboards: p.artboards.map((item) =>
                              item.id === ab.id
                                ? { ...item, title: sanitizeInputText(e.target.value) }
                                : item
                            ),
                          }))
                        }
                        className="w-full px-2 py-1 rounded-lg bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                      />
                    </div>
                    <div>
                      <div className="text-[11px] text-[var(--text-secondary)] mb-1">
                        强调色
                      </div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        {ACCENT_SWATCHES.slice(0, 6).map((hex) => (
                          <button
                            key={hex}
                            type="button"
                            onClick={() => updateArtboardTokens(ab.id, { accent: hex })}
                            className="w-4 h-4 rounded-full border border-black/15 cursor-pointer"
                            style={{ background: hex }}
                          />
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="flex justify-between text-[11px] text-[var(--text-secondary)] mb-1">
                        <span>字号缩放</span>
                        <span>
                          {Math.round(
                            (ab.tweaks?.fontScale ?? doc.tokens?.fontScale ?? 1) * 100
                          )}
                          %
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0.85}
                        max={1.2}
                        step={0.05}
                        value={ab.tweaks?.fontScale ?? doc.tokens?.fontScale ?? 1}
                        onChange={(e) =>
                          updateArtboardTokens(ab.id, {
                            fontScale: Number(e.target.value),
                          })
                        }
                        className="w-full accent-[#D97757]"
                      />
                    </div>
                    <div className="flex items-center justify-between pt-1 border-t border-[var(--border-subtle)]">
                      <button
                        type="button"
                        onClick={() => handleDeleteArtboard(ab.id)}
                        className="inline-flex items-center gap-1 text-[11px] text-rose-500 hover:text-rose-600 cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3" />
                        删除画板
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          onSave(doc);
                          setBoardTweakId(null);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--text-primary)] text-[var(--bg-main)] text-[11px] font-medium cursor-pointer"
                      >
                        完成
                      </button>
                    </div>
                  </div>
                )}

                {/* Artboard Rendered Frame */}
                <div
                  onPointerDown={(e) => {
                    if (tool === "select" && !spacePressed) {
                      e.stopPropagation();
                      if (editingArtboardId && editingArtboardId !== ab.id) {
                        setEditingArtboardId(null);
                        setSelectedElement(null);
                      }
                      setSelectedArtboardId(ab.id);
                      setSelectedOverlayId(null);
                    }
                  }}
                  onDoubleClick={(e) => {
                    if (tool === "select" && !spacePressed) {
                      e.stopPropagation();
                      setSelectedArtboardId(ab.id);
                      setEditingArtboardId(ab.id);
                    }
                  }}
                  style={{
                    width: ab.width,
                    height: ab.height,
                    background: ab.background || "#111318",
                    outline: isEditingBoard
                      ? `${Math.max(3, Math.round(3 / zoom))}px solid #D97757`
                      : isSelected
                      ? `${Math.max(2, Math.round(2.5 / zoom))}px solid #7C5CFC`
                      : `${Math.max(1, Math.round(1 / zoom))}px solid rgba(24,24,27,0.12)`,
                    boxShadow: isEditingBoard
                      ? "0 24px 68px rgba(217,119,87,0.22)"
                      : isSelected
                      ? "0 24px 64px rgba(124,92,252,0.18)"
                      : "0 16px 42px rgba(24,24,27,0.12)",
                  }}
                  className="relative overflow-hidden rounded-[6px]"
                >
                  <iframe
                    ref={(node) => {
                      if (node) iframeRefs.current.set(ab.id, node);
                      else iframeRefs.current.delete(ab.id);
                    }}
                    title={ab.title}
                    srcDoc={srcDoc}
                    sandbox="allow-scripts allow-same-origin"
                    onLoad={() => {
                      if (editingArtboardId === ab.id && tool === "select" && !spacePressed) {
                        postToArtboardIframe(ab.id, {
                          type: "orrery-design-edit-mode",
                          active: true,
                        });
                      }
                    }}
                    style={{
                      width: ab.width,
                      height: ab.height,
                      border: 0,
                      display: "block",
                      pointerEvents:
                        isEditingBoard && tool === "select" && !spacePressed
                          ? "auto"
                          : "none",
                    }}
                  />
                </div>

                {/* Dimension / Mode Pill under selected artboard (Figma style) */}
                {(isSelected || isEditingBoard) && (
                  <div
                    style={{
                      position: "absolute",
                      left: "50%",
                      top: ab.height + Math.round(10 / zoom),
                      transform: `translateX(-50%) scale(${1 / zoom})`,
                      transformOrigin: "top center",
                    }}
                    className={`px-2.5 py-0.5 rounded-md text-white text-[10.5px] font-medium tabular-nums shadow-sm whitespace-nowrap flex items-center gap-1.5 ${
                      isEditingBoard ? "bg-[#D97757]" : "bg-[#7C5CFC]"
                    }`}
                  >
                    <span>
                      {isEditingBoard
                        ? "元素编辑中 · 单击选中 / 双击改字 / 拖拽移位 · Esc 退出"
                        : `${ab.width} × ${ab.height} · 双击编辑内部元素`}
                    </span>
                  </div>
                )}
              </div>
            );
          })}

          {/* Canvas Overlays (Text, Rect, Ellipse, Pen Strokes) */}
          <svg
            style={{
              position: "absolute",
              left: 0,
              top: 0,
              overflow: "visible",
              pointerEvents: "none",
            }}
            width={1}
            height={1}
          >
            {overlays
              .filter((o) => o.type === "stroke" && o.points && o.points.length >= 2)
              .map((o) => (
                <polyline
                  key={o.id}
                  points={o.points!.map((p) => `${p[0]},${p[1]}`).join(" ")}
                  fill="none"
                  stroke={o.color || "#EF4444"}
                  strokeWidth={Math.max(4, Math.round(3 / zoom))}
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              ))}
            {draftStroke && draftStroke.length >= 2 && (
              <polyline
                points={draftStroke.map((p) => `${p[0]},${p[1]}`).join(" ")}
                fill="none"
                stroke={doc.tokens?.accent || "#EF4444"}
                strokeWidth={Math.max(4, Math.round(3 / zoom))}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>

          {overlays
            .filter((o) => o.type !== "stroke")
            .map((ov) => {
              const isSel = selectedOverlayId === ov.id;
              if (ov.type === "text") {
                return (
                  <div
                    key={ov.id}
                    style={{
                      position: "absolute",
                      left: ov.x,
                      top: ov.y,
                      color: ov.color || "#D97757",
                      fontSize: ov.fontSize || 36,
                    }}
                    onPointerDown={(e) => {
                      e.stopPropagation();
                      setSelectedOverlayId(ov.id);
                    }}
                    className={`px-3 py-1 rounded-lg font-bold bg-white/85 dark:bg-zinc-900/85 shadow-md ${
                      isSel ? "ring-4 ring-[#7C5CFC]" : ""
                    }`}
                  >
                    <input
                      value={ov.text ?? ""}
                      onChange={(e) =>
                        updateActivePage((p) => ({
                          ...p,
                          overlays: (p.overlays ?? []).map((item) =>
                            item.id === ov.id
                              ? { ...item, text: sanitizeInputText(e.target.value) }
                              : item
                          ),
                        }))
                      }
                      style={{ fontSize: ov.fontSize || 36, color: ov.color || "#D97757" }}
                      className="bg-transparent outline-none font-bold min-w-[240px]"
                    />
                  </div>
                );
              }
              return (
                <div
                  key={ov.id}
                  style={{
                    position: "absolute",
                    left: ov.x,
                    top: ov.y,
                    width: ov.w || 320,
                    height: ov.h || 200,
                    border: `${Math.max(4, Math.round(3 / zoom))}px solid ${ov.color || "#D97757"}`,
                    borderRadius: ov.type === "ellipse" ? "9999px" : "20px",
                    background: "rgba(217,119,87,0.08)",
                  }}
                  onPointerDown={(e) => {
                    e.stopPropagation();
                    setSelectedOverlayId(ov.id);
                  }}
                  className={isSel ? "ring-4 ring-[#7C5CFC]" : ""}
                />
              );
            })}

          {/* Comment Pins */}
          {showComments &&
            comments
              .filter((c) => !c.resolved)
              .map((c, idx) => {
                const isOpen = activeCommentId === c.id;
                return (
                  <div
                    key={c.id}
                    style={{
                      position: "absolute",
                      left: c.x,
                      top: c.y,
                      transform: `scale(${1 / zoom})`,
                      transformOrigin: "top left",
                      zIndex: isOpen ? 55 : 40,
                    }}
                    onPointerDown={(e) => e.stopPropagation()}
                  >
                    <button
                      type="button"
                      onClick={() =>
                        setActiveCommentId((prev) => (prev === c.id ? null : c.id))
                      }
                      className="w-7 h-7 rounded-full rounded-tl-sm bg-violet-600 text-white text-xs font-bold shadow-lg border-2 border-white flex items-center justify-center cursor-pointer hover:scale-105 transition-transform"
                      title={c.text || "点击填写批注"}
                    >
                      {idx + 1}
                    </button>
                    {isOpen && (
                      <div className="mt-1.5 w-60 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl p-2.5 space-y-2">
                        <textarea
                          autoFocus
                          rows={2}
                          value={c.text}
                          onChange={(e) =>
                            updateActivePage((p) => ({
                              ...p,
                              comments: (p.comments ?? []).map((item) =>
                                item.id === c.id
                                  ? { ...item, text: sanitizeInputText(e.target.value) }
                                  : item
                              ),
                            }))
                          }
                          placeholder="写下修改意见，点「交给 Orrery」精准改这一处…"
                          className="w-full px-2 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] text-xs text-[var(--text-primary)] outline-none focus:border-violet-500 resize-none"
                        />
                        <div className="flex items-center justify-between gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              updateActivePage((p) => ({
                                ...p,
                                comments: (p.comments ?? []).filter((x) => x.id !== c.id),
                              }));
                              setActiveCommentId(null);
                            }}
                            className="text-[11px] text-rose-500 hover:text-rose-600 cursor-pointer"
                          >
                            删除
                          </button>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => {
                                onSave(doc);
                                setActiveCommentId(null);
                              }}
                              className="px-2 py-1 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer inline-flex items-center gap-1"
                            >
                              <Check className="w-3 h-3" />
                              保存
                            </button>
                            {onAskAssistant && c.text.trim() && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (c.artboardId) setSelectedArtboardId(c.artboardId);
                                  setActiveCommentId(null);
                                  const target = artboards.find((a) => a.id === c.artboardId);
                                  const prompt = target
                                    ? `请使用 \`design_artboard_patch\` 仅修改「${doc.title}」中的画板「${target.title}」(artboard_id="${target.id}")，落实画布批注：${c.text.trim()}`
                                    : `请针对设计画布「${doc.title}」落实画布批注：${c.text.trim()}`;
                                  onAskAssistant(prompt);
                                }}
                                className="px-2 py-1 rounded-lg bg-violet-600 text-white text-[11px] font-medium hover:bg-violet-700 cursor-pointer inline-flex items-center gap-1"
                              >
                                <Sparkles className="w-3 h-3" />
                                交给 Orrery
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
        </div>

        {/* Floating Direct Element Inspector Bar (when an element inside an artboard is selected!) */}
        {selectedElement && !askOpen && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40 max-w-[calc(100%-24px)] flex items-center gap-1 px-2.5 py-1.5 rounded-2xl bg-[#FFFDFA]/98 dark:bg-[#22211F]/98 backdrop-blur-xl border border-[#7C5CFC]/40 shadow-[0_14px_38px_rgba(24,20,16,0.2)] overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
          >
            <span className="px-1.5 py-0.5 rounded-md bg-violet-500/12 text-violet-700 dark:text-violet-300 text-[10.5px] font-mono font-semibold shrink-0">
              &lt;{selectedElement.tagName}&gt;
            </span>

            {!selectedElement.isImage && (
              <>
                <button
                  type="button"
                  onClick={() =>
                    postToArtboardIframe(selectedElement.artboardId, {
                      type: "orrery-design-start-text-edit",
                    })
                  }
                  className="px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer shrink-0"
                  title="双击也可直接编辑文字"
                >
                  <Type className="w-3.5 h-3.5 text-[#D97757]" />
                  <span>改字</span>
                </button>

                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

                {/* Font Size -/+ */}
                <div className="inline-flex items-center gap-0.5 shrink-0">
                  <button
                    type="button"
                    onClick={() =>
                      patchSelectedElement({
                        fontSizePx: Math.max(10, selectedElement.fontSizePx - 4),
                      })
                    }
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
                    title="减小字号"
                  >
                    A-
                  </button>
                  <span className="text-[11px] tabular-nums text-[var(--text-muted)] w-7 text-center">
                    {selectedElement.fontSizePx}
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      patchSelectedElement({
                        fontSizePx: Math.min(200, selectedElement.fontSizePx + 4),
                      })
                    }
                    className="px-1.5 py-0.5 rounded hover:bg-[var(--bg-hover)] text-xs font-semibold text-[var(--text-secondary)] cursor-pointer"
                    title="增大字号"
                  >
                    A+
                  </button>
                </div>

                {/* Bold */}
                <button
                  type="button"
                  onClick={() => {
                    const isBold =
                      Number(selectedElement.fontWeight) >= 600 ||
                      selectedElement.fontWeight === "bold";
                    patchSelectedElement({ fontWeight: isBold ? "400" : "700" });
                  }}
                  className={`p-1 rounded-lg cursor-pointer shrink-0 ${
                    Number(selectedElement.fontWeight) >= 600
                      ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                      : "hover:bg-[var(--bg-hover)] text-[var(--text-secondary)]"
                  }`}
                  title="加粗"
                >
                  <Bold className="w-3.5 h-3.5" />
                </button>

                {/* Text Align */}
                <div className="inline-flex items-center gap-0.5 shrink-0">
                  {(
                    [
                      { id: "left", Icon: AlignLeft },
                      { id: "center", Icon: AlignCenter },
                      { id: "right", Icon: AlignRight },
                    ] as const
                  ).map(({ id, Icon }) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => patchSelectedElement({ textAlign: id })}
                      className={`p-1 rounded-lg cursor-pointer ${
                        selectedElement.textAlign === id
                          ? "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                          : "hover:bg-[var(--bg-hover)] text-[var(--text-muted)]"
                      }`}
                      title={`对齐: ${id}`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                    </button>
                  ))}
                </div>

                {/* Text Color */}
                <label
                  className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
                  title="文字颜色"
                >
                  <span className="text-[10.5px] text-[var(--text-muted)]">字色</span>
                  <input
                    type="color"
                    value={selectedElement.colorHex || "#ffffff"}
                    onChange={(e) => patchSelectedElement({ color: e.target.value })}
                    className="w-4 h-4 rounded border-0 p-0 bg-transparent cursor-pointer"
                  />
                </label>
              </>
            )}

            {selectedElement.isImage && (
              <button
                type="button"
                onClick={() => void handleReplaceSelectedImage()}
                className="px-2 py-1 rounded-lg hover:bg-[var(--bg-hover)] text-xs font-medium text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer shrink-0"
                title="替换为本地图片"
              >
                <ImageIcon className="w-3.5 h-3.5 text-violet-500" />
                <span>换图</span>
              </button>
            )}

            {/* Background Fill Color */}
            <label
              className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
              title="背景色"
            >
              <span className="text-[10.5px] text-[var(--text-muted)]">底色</span>
              <input
                type="color"
                value={selectedElement.bgColorHex || "#18181b"}
                onChange={(e) =>
                  patchSelectedElement({ backgroundColor: e.target.value })
                }
                className="w-4 h-4 rounded border-0 p-0 bg-transparent cursor-pointer"
              />
            </label>

            {/* Scale -/+ */}
            <div className="inline-flex items-center gap-0.5 shrink-0">
              <button
                type="button"
                onClick={() =>
                  patchSelectedElement({
                    scale: Math.max(0.4, +(selectedElement.scale - 0.1).toFixed(2)),
                  })
                }
                className="px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                title="缩小元素"
              >
                −
              </button>
              <span className="text-[10.5px] tabular-nums text-[var(--text-muted)]">
                {Math.round(selectedElement.scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() =>
                  patchSelectedElement({
                    scale: Math.min(2.4, +(selectedElement.scale + 0.1).toFixed(2)),
                  })
                }
                className="px-1 py-0.5 rounded hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] cursor-pointer"
                title="放大元素"
              >
                +
              </button>
            </div>

            {(selectedElement.translateX !== 0 ||
              selectedElement.translateY !== 0 ||
              Math.abs(selectedElement.scale - 1) > 0.01) && (
              <button
                type="button"
                onClick={() => patchSelectedElement({ resetTransform: true })}
                className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
                title="复位位置与缩放"
              >
                <RotateCcw className="w-3.5 h-3.5" />
              </button>
            )}

            <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />

            <button
              type="button"
              onClick={() =>
                postToArtboardIframe(selectedElement.artboardId, {
                  type: "orrery-design-duplicate-el",
                })
              }
              className="p-1 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
              title="复制元素"
            >
              <Copy className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() =>
                postToArtboardIframe(selectedElement.artboardId, {
                  type: "orrery-design-delete-el",
                })
              }
              className="p-1 rounded-lg hover:bg-rose-500/12 text-rose-500 cursor-pointer shrink-0"
              title="删除元素 (Delete)"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>

            {onAskAssistant && (
              <>
                <span className="h-4 w-px bg-[var(--border-subtle)] mx-0.5 shrink-0" />
                <button
                  type="button"
                  onClick={() => {
                    setAskOpen(true);
                    setTimeout(() => askInputRef.current?.focus(), 40);
                  }}
                  className="px-2 py-1 rounded-xl bg-violet-600 hover:bg-violet-700 text-white text-[11px] font-medium inline-flex items-center gap-1 cursor-pointer shrink-0"
                >
                  <Sparkles className="w-3 h-3" />
                  <span>AI 改此元素</span>
                </button>
              </>
            )}

            <button
              type="button"
              onClick={() => {
                onSave(doc);
                setEditingArtboardId(null);
                setSelectedElement(null);
              }}
              className="px-2 py-1 rounded-xl bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] font-medium text-[var(--text-primary)] cursor-pointer shrink-0"
              title="保存并退出元素编辑"
            >
              完成
            </button>
          </div>
        )}

        {/* Floating Contextual "询问 Orrery" Prompt Popover above Bottom Pill */}
        {askOpen && (
          <div
            onPointerDown={(e) => e.stopPropagation()}
            className="absolute bottom-20 left-1/2 -translate-x-1/2 z-40 w-[min(460px,calc(100%-32px))] rounded-2xl bg-[#FFFDFA]/98 dark:bg-[#22211F]/98 backdrop-blur-xl border border-[var(--border-subtle)] shadow-[0_18px_48px_rgba(24,20,16,0.2)] p-3 space-y-2.5"
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 min-w-0">
                <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" />
                <span className="text-xs font-semibold text-[var(--text-primary)] truncate">
                  {selectedElement && selectedArtboard
                    ? `定向修改「${selectedArtboard.title}」中的 <${selectedElement.tagName}>`
                    : selectedArtboard
                    ? `定向精修「${selectedArtboard.title}」`
                    : `调整整套设计画布（${artboards.length} 张）`}
                </span>
                {openCommentCount > 0 && (
                  <span className="px-1.5 py-0.5 rounded-full bg-violet-500/12 text-violet-600 dark:text-violet-300 text-[10px] font-medium shrink-0">
                    附带 {openCommentCount} 条批注
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setAskOpen(false)}
                className="p-0.5 rounded hover:bg-[var(--bg-hover)] text-[var(--text-muted)] cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {[
                "放大主标题字号并增强对比度",
                "文案精简 30%，留白更高级",
                "换成深色杂志科技风",
                "优化卡片层级与数据高亮",
              ].map((chip) => (
                <button
                  key={chip}
                  type="button"
                  onClick={() => setAskInput(chip)}
                  className="px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] hover:bg-[var(--bg-hover)] text-[11px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                >
                  {chip}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-1.5">
              <input
                ref={askInputRef}
                autoFocus
                value={askInput}
                onChange={(e) => setAskInput(sanitizeInputText(e.target.value))}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                    e.preventDefault();
                    handleSubmitAskOrrery();
                  } else if (e.key === "Escape") {
                    setAskOpen(false);
                  }
                }}
                placeholder={
                  selectedArtboard
                    ? `告诉 Orrery 怎么改「${selectedArtboard.title}」…`
                    : "告诉 Orrery 怎么调整当前画布…"
                }
                className="flex-1 px-3 py-1.5 rounded-xl bg-[var(--bg-subtle)] border border-[var(--border-subtle)] focus:border-[#D97757] text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] outline-none"
              />
              <button
                type="button"
                onClick={handleSubmitAskOrrery}
                disabled={!askInput.trim() && openCommentCount === 0}
                className="px-3 py-1.5 rounded-xl bg-[#D97757] hover:bg-[#C56546] text-white text-xs font-medium inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
              >
                <Send className="w-3 h-3" />
                <span>发送</span>
              </button>
            </div>
          </div>
        )}

        {/* Bottom Floating Figma-Style Pill Toolbar (Matches Claude Design screenshot 1:1!) */}
        <div
          onPointerDown={(e) => e.stopPropagation()}
          className="absolute bottom-4 left-1/2 -translate-x-1/2 z-30 flex items-center gap-0.5 px-2 py-1.5 rounded-2xl bg-[#FFFDFA]/96 dark:bg-[#232220]/96 backdrop-blur-xl border border-[var(--border-subtle)] shadow-[0_12px_36px_rgba(24,20,16,0.16)]"
        >
          <button
            type="button"
            onClick={() => setTool("select")}
            className={`p-2 rounded-xl cursor-pointer transition-colors ${
              tool === "select"
                ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="选择工具 (V)"
          >
            <MousePointer2 className="w-4 h-4" />
          </button>
          <button
            type="button"
            onClick={() => setTool("hand")}
            className={`p-2 rounded-xl cursor-pointer transition-colors ${
              tool === "hand" || spacePressed
                ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="抓手平移（按住空格键也可拖动）"
          >
            <Hand className="w-4 h-4" />
          </button>

          <span className="h-5 w-px bg-[var(--border-subtle)] mx-1" />

          <button
            type="button"
            onClick={() => setTool("text")}
            className={`p-2 rounded-xl cursor-pointer transition-colors ${
              tool === "text"
                ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="文字标注"
          >
            <Type className="w-4 h-4" />
          </button>

          {/* New Frame / Artboard Preset Picker (#) */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setFrameMenuOpen((v) => !v);
                setShapeMenuOpen(false);
              }}
              className={`p-2 rounded-xl cursor-pointer transition-colors ${
                frameMenuOpen
                  ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
              title="新建画板 (#)"
            >
              <Hash className="w-4 h-4" />
            </button>
            {frameMenuOpen && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-48 rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl py-1.5 z-50">
                <div className="px-3 py-1 text-[10.5px] font-semibold text-[var(--text-muted)]">
                  新增空白画板
                </div>
                {DESIGN_ARTBOARD_PRESETS.map((p) => (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => handleAddArtboard(p.id)}
                    className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center justify-between text-[var(--text-primary)] cursor-pointer"
                  >
                    <span>{p.label}</span>
                    <span className="text-[10px] tabular-nums text-[var(--text-muted)]">
                      {p.width}×{p.height}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setTool("comment")}
            className={`p-2 rounded-xl cursor-pointer transition-colors ${
              tool === "comment"
                ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="画布批注（点选位置留言给 Orrery）"
          >
            <MessageSquarePlus className="w-4 h-4" />
          </button>

          <button
            type="button"
            onClick={() => setTool("pen")}
            className={`p-2 rounded-xl cursor-pointer transition-colors ${
              tool === "pen"
                ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            }`}
            title="自由画笔圈注"
          >
            <Pencil className="w-4 h-4" />
          </button>

          {/* Shape Selector */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setShapeMenuOpen((v) => !v);
                setFrameMenuOpen(false);
              }}
              className={`inline-flex items-center gap-0.5 p-2 rounded-xl cursor-pointer transition-colors ${
                tool === "rect" || tool === "ellipse" || shapeMenuOpen
                  ? "bg-violet-500/15 text-violet-600 dark:text-violet-300"
                  : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              }`}
              title="图形框选标注"
            >
              {tool === "ellipse" ? (
                <Circle className="w-4 h-4" />
              ) : (
                <Square className="w-4 h-4" />
              )}
              <ChevronDown className="w-3 h-3 opacity-70" />
            </button>
            {shapeMenuOpen && (
              <div className="absolute bottom-full left-1/2 -translate-x-1/2 mb-2 w-32 rounded-xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl py-1 z-50">
                <button
                  type="button"
                  onClick={() => {
                    setTool("rect");
                    setShapeMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Square className="w-3.5 h-3.5" />
                  <span>矩形框</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setTool("ellipse");
                    setShapeMenuOpen(false);
                  }}
                  className="w-full px-3 py-1.5 text-left text-xs hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                >
                  <Circle className="w-3.5 h-3.5" />
                  <span>圆圈框</span>
                </button>
                {overlays.length > 0 && (
                  <>
                    <div className="my-1 border-t border-[var(--border-subtle)]" />
                    <button
                      type="button"
                      onClick={() => {
                        updateActivePage((p) => ({ ...p, overlays: [] }));
                        setShapeMenuOpen(false);
                      }}
                      className="w-full px-3 py-1.5 text-left text-xs text-rose-500 hover:bg-[var(--bg-hover)] flex items-center gap-2 cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>清空涂鸦</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>

          {onAskAssistant && (
            <>
              <span className="h-5 w-px bg-[var(--border-subtle)] mx-1" />
              <button
                type="button"
                onClick={() => {
                  setAskOpen((v) => !v);
                  setTimeout(() => askInputRef.current?.focus(), 40);
                }}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer transition-colors whitespace-nowrap ${
                  askOpen
                    ? "bg-[#D97757] text-white"
                    : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Sparkles className="w-3.5 h-3.5 text-[#D97757] shrink-0" style={askOpen ? { color: "#fff" } : undefined} />
                <span>询问 Orrery</span>
              </button>
            </>
          )}
        </div>
      </div>

      {/* Fullscreen Presenter / Single Artboard Lightbox Modal */}
      {presenterIdx !== null && artboards[presenterIdx] && (
        <div
          className="fixed inset-0 z-[90] bg-black/88 backdrop-blur-md flex flex-col items-center justify-between p-5"
          onClick={() => setPresenterIdx(null)}
        >
          <div
            className="w-full max-w-5xl flex items-center justify-between text-white/90"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 min-w-0">
              <span className="px-2 py-0.5 rounded-full bg-white/15 text-xs font-medium tabular-nums">
                {presenterIdx + 1} / {artboards.length}
              </span>
              <span className="text-sm font-semibold truncate">
                {artboards[presenterIdx].title}
              </span>
              <span className="text-xs text-white/55 tabular-nums">
                {artboards[presenterIdx].width} × {artboards[presenterIdx].height}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handleExportSinglePng(artboards[presenterIdx], 1)}
                className="px-3 py-1.5 rounded-xl bg-white/12 hover:bg-white/20 text-white text-xs font-medium inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" />
                <span>导出此张 PNG</span>
              </button>
              <button
                type="button"
                onClick={() => setPresenterIdx(null)}
                className="p-2 rounded-xl bg-white/12 hover:bg-white/20 text-white cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div
            className="flex-1 w-full flex items-center justify-center gap-4 min-h-0 py-4"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              disabled={presenterIdx <= 0}
              onClick={() => setPresenterIdx((i) => (i !== null && i > 0 ? i - 1 : i))}
              className="p-2.5 rounded-full bg-white/12 hover:bg-white/20 text-white disabled:opacity-25 cursor-pointer"
            >
              <ChevronLeft className="w-5 h-5" />
            </button>

            {(() => {
              const ab = artboards[presenterIdx];
              const maxH = Math.max(360, window.innerHeight - 170);
              const maxW = Math.max(360, window.innerWidth - 180);
              const s = Math.min(maxW / ab.width, maxH / ab.height, 1);
              return (
                <div
                  style={{
                    width: Math.round(ab.width * s),
                    height: Math.round(ab.height * s),
                  }}
                  className="rounded-xl overflow-hidden shadow-2xl bg-black shrink-0"
                >
                  <iframe
                    title={ab.title}
                    srcDoc={buildArtboardSrcDoc(ab, doc.globalCss, doc.tokens)}
                    sandbox="allow-scripts allow-same-origin"
                    style={{
                      width: ab.width,
                      height: ab.height,
                      transform: `scale(${s})`,
                      transformOrigin: "0 0",
                      border: 0,
                      display: "block",
                    }}
                  />
                </div>
              );
            })()}

            <button
              type="button"
              disabled={presenterIdx >= artboards.length - 1}
              onClick={() =>
                setPresenterIdx((i) =>
                  i !== null && i < artboards.length - 1 ? i + 1 : i
                )
              }
              className="p-2.5 rounded-full bg-white/12 hover:bg-white/20 text-white disabled:opacity-25 cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
          </div>

          {/* Bottom Artboard Strip */}
          <div
            className="flex items-center gap-1.5 overflow-x-auto max-w-full pb-1"
            onClick={(e) => e.stopPropagation()}
          >
            {artboards.map((ab, idx) => (
              <button
                key={ab.id}
                type="button"
                onClick={() => setPresenterIdx(idx)}
                className={`px-2.5 py-1 rounded-lg text-xs cursor-pointer transition-colors whitespace-nowrap ${
                  idx === presenterIdx
                    ? "bg-white text-black font-semibold"
                    : "bg-white/12 text-white/75 hover:bg-white/20"
                }`}
              >
                {ab.title}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
