import React, { Component, memo, useId, useMemo } from "react";
import * as LucideIcons from "lucide-react";
import { AlertTriangle, ExternalLink, Globe, Sparkles } from "lucide-react";
import { api, isTauriRuntime } from "../api";
import hljs from "../utils/hljs";
import { transform } from "sucrase";
import { MarkdownView, MermaidBlock } from "./MarkdownView";
import type {
  Artifact,
  BrowserPageSnapshot,
  DesignDirection,
} from "../types";

function buildHtmlTokenOverrideStyle(dir: DesignDirection): string {
  const p = dir.palette;
  const isBrutalist = dir.id === "brutalist-experimental";
  return `<style id="opendesign-token-override">
${dir.root_css}
:root {
  --bg: ${p.bg};
  --surface: ${p.surface};
  --fg: ${p.fg};
  --muted: ${p.muted};
  --border: ${p.border};
  --accent: ${p.accent};
  --bg-main: ${p.bg};
  --bg-surface: ${p.surface};
  --bg-card: ${p.surface};
  --bg-elevated: ${p.surface};
  --text-primary: ${p.fg};
  --text-secondary: ${p.muted};
  --text-muted: ${p.muted};
  --border-subtle: ${p.border};
  --border-color: ${p.border};
  --primary: ${p.accent};
  --font-display: ${dir.display_font};
  --font-body: ${dir.body_font};
  --font-mono: ${dir.mono_font};
}
html, body {
  background-color: var(--bg) !important;
  color: var(--fg) !important;
  font-family: var(--font-body) !important;
  transition: background-color 180ms ease, color 180ms ease;
}
h1, h2, h3, .font-display {
  font-family: var(--font-display) !important;
  color: var(--fg);
}
code, pre, .font-mono {
  font-family: var(--font-mono) !important;
}
.card, article, section[class*="card"], [class*="panel"] {
  background-color: var(--surface) !important;
  border-color: var(--border) !important;
  color: var(--fg) !important;${
    isBrutalist
      ? `\n  border-width: 2px !important;\n  border-radius: 2px !important;\n  box-shadow: 4px 4px 0 ${p.border} !important;`
      : ""
  }
}
a, .badge {
  color: var(--accent);
}
</style>`;
}

function injectDirectionIntoHtml(html: string, dir: DesignDirection): string {
  const styleTag = buildHtmlTokenOverrideStyle(dir);
  if (/<\/head>/i.test(html)) {
    return html.replace(/<\/head>/i, `${styleTag}\n</head>`);
  }
  if (/<\/body>/i.test(html)) {
    return html.replace(/<\/body>/i, `${styleTag}\n</body>`);
  }
  return `${html}\n${styleTag}`;
}

function buildReactScopeCss(dir: DesignDirection, scopeAttr: string): string {
  const p = dir.palette;
  const scopedRoot = dir.root_css.replace(
    /:root\b/g,
    `[data-opendesign-scope="${scopeAttr}"]`
  );
  const isBrutalist = dir.id === "brutalist-experimental";
  return `
${scopedRoot}
[data-opendesign-scope="${scopeAttr}"] {
  --bg: ${p.bg};
  --surface: ${p.surface};
  --fg: ${p.fg};
  --muted: ${p.muted};
  --border: ${p.border};
  --accent: ${p.accent};
  --bg-main: ${p.bg};
  --bg-card: ${p.surface};
  --bg-elevated: ${p.surface};
  --bg-sidebar: ${p.bg};
  --bg-subtle: ${p.surface};
  --text-primary: ${p.fg};
  --text-secondary: ${p.muted};
  --text-muted: ${p.muted};
  --border-subtle: ${p.border};
  --border-strong: ${p.border};
  --font-display: ${dir.display_font};
  --font-body: ${dir.body_font};
  --font-mono: ${dir.mono_font};
  background-color: ${p.bg} !important;
  color: ${p.fg} !important;
  font-family: ${dir.body_font} !important;
  transition: background-color 180ms ease, color 180ms ease;
}
[data-opendesign-scope="${scopeAttr}"] h1,
[data-opendesign-scope="${scopeAttr}"] h2,
[data-opendesign-scope="${scopeAttr}"] h3 {
  font-family: ${dir.display_font} !important;
}
[data-opendesign-scope="${scopeAttr}"] code,
[data-opendesign-scope="${scopeAttr}"] pre {
  font-family: ${dir.mono_font} !important;
}
[data-opendesign-scope="${scopeAttr}"] .bg-white,
[data-opendesign-scope="${scopeAttr}"] .bg-slate-50,
[data-opendesign-scope="${scopeAttr}"] .bg-gray-50,
[data-opendesign-scope="${scopeAttr}"] .bg-neutral-50 {
  background-color: ${p.surface} !important;
  color: ${p.fg} !important;
}
[data-opendesign-scope="${scopeAttr}"] .border-neutral-200,
[data-opendesign-scope="${scopeAttr}"] .border-neutral-100,
[data-opendesign-scope="${scopeAttr}"] .border-slate-200,
[data-opendesign-scope="${scopeAttr}"] .border-gray-200 {
  border-color: ${p.border} !important;${
    isBrutalist
      ? `\n  border-width: 2px !important;\n  border-radius: 2px !important;\n  box-shadow: 4px 4px 0 ${p.border} !important;`
      : ""
  }
}
[data-opendesign-scope="${scopeAttr}"] .text-neutral-900,
[data-opendesign-scope="${scopeAttr}"] .text-neutral-800,
[data-opendesign-scope="${scopeAttr}"] .text-slate-900,
[data-opendesign-scope="${scopeAttr}"] .text-gray-900 {
  color: ${p.fg} !important;
}
[data-opendesign-scope="${scopeAttr}"] .text-neutral-500,
[data-opendesign-scope="${scopeAttr}"] .text-neutral-600,
[data-opendesign-scope="${scopeAttr}"] .text-slate-500,
[data-opendesign-scope="${scopeAttr}"] .text-gray-500 {
  color: ${p.muted} !important;
}
`;
}

interface ErrorBoundaryProps {
  children: React.ReactNode;
  resetKey: string;
  onFixError?: (errorMessage: string) => void;
}

interface ErrorBoundaryState {
  error: string | null;
}

class ArtifactErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = { error: null };

  static getDerivedStateFromError(err: Error): ErrorBoundaryState {
    return { error: err?.message || String(err) };
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      const errText = this.state.error;
      return (
        <div className="p-5 h-full overflow-auto flex items-start justify-center bg-[var(--bg-main)]">
          <div className="w-full max-w-xl rounded-2xl border border-red-500/25 bg-red-500/8 p-4 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-red-600 dark:text-red-400">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>React 运行时错误</span>
              </div>
              {this.props.onFixError && (
                <button
                  onClick={() => this.props.onFixError?.(errText)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer shrink-0 shadow-xs"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>让 AI 自动修复此报错</span>
                </button>
              )}
            </div>
            <pre className="font-code text-[11.5px] leading-relaxed whitespace-pre-wrap break-words p-3 rounded-xl bg-black/5 dark:bg-black/30 text-red-700 dark:text-red-300 border border-red-500/15">
              {errText}
            </pre>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

/**
 * 离线 React JSX/TSX 沙箱编译器（基于 Sucrase）。
 * 直接运行 AI 生成的 React 组件，内置 React 19 Hooks 与 lucide-react 图标库。
 */
function LiveReactSandbox({
  code,
  directionOverride,
  onFixError,
}: {
  code: string;
  directionOverride?: DesignDirection | null;
  onFixError?: (errorMessage: string) => void;
}) {
  const rawScopeId = useId();
  const scopeAttr = rawScopeId.replace(/[^a-zA-Z0-9_-]/g, "") || "sandbox";

  const compiled = useMemo(() => {
    try {
      const transformed = transform(code, {
        transforms: ["jsx", "typescript", "imports"],
        jsxRuntime: "classic",
        production: true,
      }).code;

      const exportsObj: Record<string, unknown> = {};
      const moduleObj = { exports: exportsObj };

      const customRequire = (mod: string) => {
        if (mod === "react") return React;
        if (mod === "lucide-react") return LucideIcons;
        throw new Error(`模块 '${mod}' 在离线作品沙箱中不可用。`);
      };

      const fn = new Function(
        "React",
        "require",
        "module",
        "exports",
        "useState",
        "useEffect",
        "useMemo",
        "useCallback",
        "useRef",
        "useReducer",
        "useContext",
        "createContext",
        "useId",
        "Fragment",
        "memo",
        "forwardRef",
        "Lucide",
        `${transformed}\n;const __named = Object.values(exports).find((v) => typeof v === 'function'); return module.exports.default || exports.default || (typeof App !== 'undefined' ? App : null) || __named || null;`
      );

      const Comp = fn(
        React,
        customRequire,
        moduleObj,
        exportsObj,
        React.useState,
        React.useEffect,
        React.useMemo,
        React.useCallback,
        React.useRef,
        React.useReducer,
        React.useContext,
        React.createContext,
        React.useId,
        React.Fragment,
        React.memo,
        React.forwardRef,
        LucideIcons
      ) as React.ComponentType | null;

      if (!Comp || typeof Comp !== "function") {
        return {
          error:
            "React 作品需要导出一个默认组件（例如 `export default function App() { ... }`）。",
          Component: null,
        };
      }
      return { error: null, Component: Comp };
    } catch (e) {
      return { error: String(e), Component: null };
    }
  }, [code]);

  const scopeCss = useMemo(
    () =>
      directionOverride
        ? buildReactScopeCss(directionOverride, scopeAttr)
        : null,
    [directionOverride, scopeAttr]
  );

  if (compiled.error) {
    const errText = compiled.error;
    return (
      <div className="p-5 h-full overflow-auto flex items-start justify-center bg-[var(--bg-main)]">
        <div className="w-full max-w-xl rounded-2xl border border-red-500/25 bg-red-500/8 p-4 space-y-3 text-xs">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold text-red-600 dark:text-red-400">
              <AlertTriangle className="w-4 h-4 shrink-0" />
              <span>JSX 编译错误</span>
            </div>
            {onFixError && (
              <button
                onClick={() => onFixError(errText)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium hover:bg-[var(--accent-hover)] transition-colors cursor-pointer shrink-0 shadow-xs"
              >
                <Sparkles className="w-3.5 h-3.5" />
                <span>让 AI 自动修复此报错</span>
              </button>
            )}
          </div>
          <pre className="font-code text-[11.5px] leading-relaxed whitespace-pre-wrap break-words p-3 rounded-xl bg-black/5 dark:bg-black/30 text-red-700 dark:text-red-300 border border-red-500/15">
            {errText}
          </pre>
        </div>
      </div>
    );
  }

  const Rendered = compiled.Component!;

  return (
    <div
      data-opendesign-scope={directionOverride ? scopeAttr : undefined}
      className="h-full overflow-auto bg-[var(--bg-main)] p-4"
    >
      {scopeCss && <style>{scopeCss}</style>}
      <ArtifactErrorBoundary resetKey={code} onFixError={onFixError}>
        <Rendered />
      </ArtifactErrorBoundary>
    </div>
  );
}

export const ArtifactPreview = memo(function ArtifactPreview({
  artifact,
  contentOverride,
  viewMode,
  directionOverride,
  onSurgicalEdit,
}: {
  artifact: Artifact;
  contentOverride?: string;
  viewMode: "preview" | "code";
  directionOverride?: DesignDirection | null;
  onSurgicalEdit?: (prompt: string) => void;
}) {
  const source = contentOverride ?? artifact.content;

  const htmlSrcDoc = useMemo(() => {
    if (!directionOverride) return source;
    return injectDirectionIntoHtml(source, directionOverride);
  }, [source, directionOverride]);

  const svgSrcDoc = useMemo(() => {
    if (artifact.kind !== "svg") return "";
    return `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;background:#faf9f5;">${source}</body></html>`;
  }, [artifact.kind, source]);

  const parsedBrowserSnap = useMemo<BrowserPageSnapshot | null>(() => {
    if (artifact.kind !== "browser" || viewMode === "code") return null;
    try {
      const parsed = JSON.parse(source) as Partial<BrowserPageSnapshot>;
      if (
        parsed &&
        typeof parsed === "object" &&
        (typeof parsed.url === "string" ||
          typeof parsed.title === "string" ||
          typeof parsed.text_excerpt === "string")
      ) {
        return {
          url: typeof parsed.url === "string" ? parsed.url : "",
          title:
            typeof parsed.title === "string" && parsed.title.trim()
              ? parsed.title
              : artifact.title,
          status: typeof parsed.status === "number" ? parsed.status : 200,
          text_excerpt:
            typeof parsed.text_excerpt === "string" ? parsed.text_excerpt : "",
          links: Array.isArray(parsed.links)
            ? parsed.links.filter(
                (l): l is { text: string; href: string } =>
                  Boolean(l) &&
                  typeof l.href === "string" &&
                  typeof l.text === "string"
              )
            : [],
        };
      }
    } catch {
      // fall back to plain text preview
    }
    return null;
  }, [artifact.kind, artifact.title, source, viewMode]);

  const highlightedCode = useMemo(() => {
    if (viewMode !== "code" && artifact.kind !== "code") return "";
    try {
      const lang =
        artifact.language || (artifact.kind === "react" ? "tsx" : artifact.kind);
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(source, { language: lang }).value;
      }
      return hljs.highlightAuto(source).value;
    } catch {
      return source
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    }
  }, [viewMode, artifact.kind, artifact.language, source]);

  const handleFixSandboxError = onSurgicalEdit
    ? (errorMessage: string) => {
        onSurgicalEdit(
          `请自动修复作品《${artifact.title}》（id=${artifact.id}）在 React 沙箱中的报错：\n\`\`\`\n${errorMessage}\n\`\`\`\n请通过 artifact_upsert 保留相同 id 更新修复后的完整代码，确保零报错且交互正常。`
        );
      }
    : undefined;

  if (viewMode === "code" || artifact.kind === "code") {
    return (
      <pre className="h-full overflow-auto p-4 font-code text-[12.5px] leading-relaxed bg-[var(--bg-sidebar)] text-[var(--text-primary)]">
        <code
          className="hljs"
          dangerouslySetInnerHTML={{ __html: highlightedCode }}
        />
      </pre>
    );
  }

  if (artifact.kind === "mermaid") {
    return (
      <div className="h-full overflow-auto p-4 bg-[var(--bg-main)]">
        <MermaidBlock code={source} />
      </div>
    );
  }

  if (artifact.kind === "react") {
    if (/^\s*<!doctype html|^\s*<html/i.test(source)) {
      return (
        <iframe
          title={artifact.title}
          srcDoc={htmlSrcDoc}
          sandbox="allow-scripts allow-forms allow-modals"
          className="w-full h-full border-0 bg-white"
        />
      );
    }
    return (
      <LiveReactSandbox
        code={source}
        directionOverride={directionOverride}
        onFixError={handleFixSandboxError}
      />
    );
  }

  if (artifact.kind === "svg") {
    return (
      <iframe
        title={artifact.title}
        srcDoc={svgSrcDoc}
        sandbox="allow-scripts"
        className="w-full h-full border-0 bg-[#faf9f5]"
      />
    );
  }

  if (artifact.kind === "html") {
    return (
      <iframe
        title={artifact.title}
        srcDoc={htmlSrcDoc}
        sandbox="allow-scripts allow-forms allow-modals"
        className="w-full h-full border-0 bg-white"
      />
    );
  }

  if (artifact.kind === "markdown") {
    return (
      <div className="h-full overflow-auto p-6 bg-[var(--bg-main)]">
        <MarkdownView content={source} />
      </div>
    );
  }

  if (artifact.kind === "browser" && parsedBrowserSnap) {
    const safeUrl = /^https?:\/\//i.test(parsedBrowserSnap.url)
      ? parsedBrowserSnap.url
      : null;
    return (
      <div className="h-full overflow-auto p-5 bg-[var(--bg-main)]">
        <article className="max-w-2xl mx-auto rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] p-5 space-y-4 shadow-2xs">
          <header className="pb-3 border-b border-[var(--border-subtle)] space-y-1.5">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 min-w-0">
                <Globe className="w-4 h-4 text-indigo-500 shrink-0" />
                <h3 className="font-editorial text-[17px] font-semibold leading-snug text-[var(--text-primary)] truncate">
                  {parsedBrowserSnap.title}
                </h3>
              </div>
              <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[11px] font-code text-[var(--text-muted)] shrink-0">
                HTTP {parsedBrowserSnap.status}
              </span>
            </div>
            {parsedBrowserSnap.url && (
              <div className="flex items-center gap-1.5 text-[11px] text-[var(--text-muted)] min-w-0">
                {safeUrl ? (
                  <a
                    href={safeUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={(e) => {
                      if (isTauriRuntime() && /^https?:\/\//i.test(safeUrl)) {
                        e.preventDefault();
                        api.openExternalUrl(safeUrl).catch(() => {});
                      }
                    }}
                    className="inline-flex items-center gap-1 text-[var(--accent)] hover:underline truncate"
                  >
                    <span className="truncate">{parsedBrowserSnap.url}</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                ) : (
                  <span className="truncate">{parsedBrowserSnap.url}</span>
                )}
              </div>
            )}
          </header>

          {parsedBrowserSnap.text_excerpt ? (
            <div className="text-[13px] leading-[1.72] text-[var(--text-primary)] whitespace-pre-wrap">
              {parsedBrowserSnap.text_excerpt}
            </div>
          ) : (
            <p className="text-xs text-[var(--text-muted)]">
              该网页快照未包含正文摘录。
            </p>
          )}

          {parsedBrowserSnap.links.length > 0 && (
            <section className="pt-3 border-t border-[var(--border-subtle)]">
              <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                提取到的页面链接（{parsedBrowserSnap.links.length}）
              </h4>
              <div className="space-y-1">
                {parsedBrowserSnap.links.slice(0, 25).map((l, i) => {
                  const safeHref = /^https?:\/\//i.test(l.href) ? l.href : null;
                  return safeHref ? (
                    <a
                      key={i}
                      href={safeHref}
                      target="_blank"
                      rel="noopener noreferrer"
                      onClick={(e) => {
                        if (isTauriRuntime() && /^https?:\/\//i.test(safeHref)) {
                          e.preventDefault();
                          api.openExternalUrl(safeHref).catch(() => {});
                        }
                      }}
                      className="block text-left text-xs text-[var(--accent)] hover:underline truncate max-w-full"
                    >
                      {l.text || l.href} → {l.href}
                    </a>
                  ) : (
                    <div
                      key={i}
                      className="text-xs text-[var(--text-secondary)] truncate"
                    >
                      {l.text || l.href} → {l.href}
                    </div>
                  );
                })}
              </div>
            </section>
          )}
        </article>
      </div>
    );
  }

  return (
    <div className="h-full overflow-auto p-6 bg-[var(--bg-main)]">
      <pre className="whitespace-pre-wrap text-sm leading-relaxed font-sans">
        {source}
      </pre>
    </div>
  );
});
