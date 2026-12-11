import { memo, useEffect, useId, useMemo, useRef, useState } from "react";
import hljs from "../utils/hljs";
import katex from "katex";
import mermaid from "mermaid";
import { Check, Copy, ExternalLink } from "lucide-react";
import { api, isTauriRuntime } from "../api";

mermaid.initialize({
  startOnLoad: false,
  theme: "neutral",
  securityLevel: "loose",
});

interface Props {
  content: string;
  isStreaming?: boolean;
  onOpenAsArtifact?: (lang: string, code: string) => void;
}

type Segment =
  | { kind: "text"; body: string }
  | { kind: "code"; lang: string; body: string; unclosed?: boolean }
  | { kind: "math_block"; body: string; unclosed?: boolean };

function splitBlocks(md: string, isStreaming = false): Segment[] {
  const segments: Segment[] = [];
  const lines = md.split("\n");
  let textBuf: string[] = [];
  let i = 0;

  const flushText = () => {
    if (textBuf.length > 0) {
      segments.push({ kind: "text", body: textBuf.join("\n") });
      textBuf = [];
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    // Fenced code block start (supports languages like c++, c#, or info strings like tsx title="App.tsx")
    const fenceMatch = line.match(/^\s{0,3}```([^\s`]*)(?:\s[^`]*)?$/);
    if (fenceMatch) {
      flushText();
      const lang = (fenceMatch[1] || "text").toLowerCase();
      i++;
      const codeLines: string[] = [];
      let closed = false;
      while (i < lines.length) {
        if (/^\s{0,3}```\s*$/.test(lines[i])) {
          closed = true;
          i++;
          break;
        }
        codeLines.push(lines[i]);
        i++;
      }
      segments.push({
        kind: "code",
        lang,
        body: codeLines.join("\n"),
        unclosed: !closed && isStreaming,
      });
      continue;
    }

    // Display math block ($$ ... $$)
    if (trimmed.startsWith("$$")) {
      if (
        trimmed.length >= 4 &&
        trimmed.endsWith("$$") &&
        !trimmed.slice(2, -2).includes("$$")
      ) {
        flushText();
        segments.push({
          kind: "math_block",
          body: trimmed.slice(2, -2).trim(),
          unclosed: false,
        });
        i++;
        continue;
      }

      flushText();
      const mathLines: string[] = [];
      const firstRest = trimmed.slice(2).trim();
      if (firstRest) mathLines.push(firstRest);
      i++;
      let closed = false;
      while (i < lines.length) {
        const curTrimmed = lines[i].trim();
        if (curTrimmed === "$$") {
          closed = true;
          i++;
          break;
        }
        if (curTrimmed.endsWith("$$")) {
          const before = curTrimmed.slice(0, -2).trim();
          if (before) mathLines.push(before);
          closed = true;
          i++;
          break;
        }
        mathLines.push(lines[i]);
        i++;
      }
      segments.push({
        kind: "math_block",
        body: mathLines.join("\n").trim(),
        unclosed: !closed && isStreaming,
      });
      continue;
    }

    textBuf.push(line);
    i++;
  }

  flushText();
  return segments;
}

function renderKatex(expr: string, displayMode: boolean): string {
  try {
    return katex.renderToString(expr, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return expr;
  }
}

function closeStreamingInline(text: string): string {
  let out = text;
  // Auto-close an unterminated inline code span on the active line
  const ticks = (out.match(/`/g) ?? []).length;
  if (ticks % 2 === 1 && !out.endsWith("`")) {
    out += "`";
  }
  // Auto-close an unterminated bold span on the active line
  const bolds = (out.match(/\*\*/g) ?? []).length;
  if (bolds % 2 === 1 && !out.endsWith("**")) {
    out += "**";
  }
  return out;
}

function renderInline(text: string, autoClose = false): React.ReactNode[] {
  const prepared = autoClose ? closeStreamingInline(text) : text;
  const parts = prepared.split(
    /(`[^`]+`|\$\$[^$\n]+\$\$|\$(?!\s)(?:[^$\n]*?[^\s$]|[^\s$])\$(?!\d)|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g
  );
  return parts.map((part, i) => {
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) {
      return (
        <code
          key={i}
          className="font-code text-[0.87em] px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-primary)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith("$$") && part.endsWith("$$") && part.length > 4) {
      const html = renderKatex(part.slice(2, -2).trim(), true);
      return (
        <span
          key={i}
          className="block my-2 overflow-x-auto text-center"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    if (part.startsWith("$") && part.endsWith("$") && part.length > 2) {
      const html = renderKatex(part.slice(1, -1), false);
      return (
        <span
          key={i}
          className="inline-block align-middle"
          dangerouslySetInnerHTML={{ __html: html }}
        />
      );
    }
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) {
      return (
        <strong key={i} className="font-semibold text-[var(--text-primary)]">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith("*") && part.endsWith("*") && part.length > 2) {
      return (
        <em key={i} className="italic">
          {part.slice(1, -1)}
        </em>
      );
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const rawHref = linkMatch[2].trim();
      const safeHref = /^(https?:|mailto:|#|\/)/i.test(rawHref)
        ? rawHref
        : null;
      if (!safeHref) {
        return <span key={i}>{linkMatch[1]}</span>;
      }
      return (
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
          className="text-[var(--accent)] underline decoration-[var(--accent)]/40 hover:decoration-[var(--accent)]"
        >
          {linkMatch[1]}
        </a>
      );
    }
    return <span key={i}>{part}</span>;
  });
}

let mermaidRenderSeq = 0;

export function MermaidBlock({ code }: { code: string }) {
  const uid = useId().replace(/:/g, "");
  const [svg, setSvg] = useState<string>("");
  const [err, setErr] = useState<string | null>(null);
  const [showSource, setShowSource] = useState(false);

  useEffect(() => {
    let active = true;
    const renderId = `mmd_${uid}_${++mermaidRenderSeq}`;
    mermaid
      .render(renderId, code)
      .then((res) => {
        if (active) {
          setSvg(res.svg);
          setErr(null);
        }
      })
      .catch((e) => {
        document.getElementById(`d${renderId}`)?.remove();
        if (active) setErr(String(e));
      });
    return () => {
      active = false;
    };
  }, [code, uid]);

  return (
    <div className="my-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px] text-[var(--text-secondary)]">
        <span className="font-code tracking-wide">Mermaid 图表</span>
        <button
          type="button"
          onClick={() => setShowSource(!showSource)}
          className="hover:text-[var(--text-primary)] cursor-pointer"
        >
          {showSource ? "查看图表" : "查看源码"}
        </button>
      </div>
      {showSource || err ? (
        <pre className="p-3.5 overflow-x-auto text-xs font-code">
          {err && <div className="text-red-500 mb-2">{err}</div>}
          <code>{code}</code>
        </pre>
      ) : (
        <div
          className="p-4 flex justify-center overflow-x-auto bg-white"
          dangerouslySetInnerHTML={{ __html: svg }}
        />
      )}
    </div>
  );
}

const CodeBlock = memo(function CodeBlock({
  lang,
  body,
  unclosed = false,
  onOpenAsArtifact,
}: {
  lang: string;
  body: string;
  unclosed?: boolean;
  onOpenAsArtifact?: (lang: string, code: string) => void;
}) {
  const [copied, setCopied] = useState(false);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const highlighted = useMemo(() => {
    if (!body || unclosed) return "";
    try {
      if (lang && hljs.getLanguage(lang)) {
        return hljs.highlight(body, { language: lang }).value;
      }
      return hljs.highlightAuto(body).value;
    } catch {
      return body
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;");
    }
  }, [lang, body, unclosed]);

  if (lang === "mermaid" && !unclosed) {
    return <MermaidBlock code={body} />;
  }

  const canPreview =
    !unclosed &&
    ["html", "svg", "jsx", "tsx", "react"].includes(lang) &&
    body.length > 10;

  return (
    <div className="my-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-sidebar)] overflow-hidden">
      <div className="flex items-center justify-between px-3.5 py-1.5 border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-secondary)]">
        <div className="flex items-center gap-2">
          <span className="font-code uppercase tracking-wide">
            {lang || "code"}
          </span>
          {unclosed && (
            <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium">
              <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
              生成中…
            </span>
          )}
        </div>
        <div className="flex items-center gap-3">
          {canPreview && onOpenAsArtifact && (
            <button
              type="button"
              onClick={() => onOpenAsArtifact(lang, body)}
              className="flex items-center gap-1 text-[var(--accent)] hover:underline cursor-pointer"
            >
              <ExternalLink className="w-3 h-3" />
              <span>在工作台预览</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(body).catch(() => {});
              setCopied(true);
              if (copyTimerRef.current) {
                window.clearTimeout(copyTimerRef.current);
              }
              copyTimerRef.current = window.setTimeout(
                () => setCopied(false),
                1600
              );
            }}
            className="flex items-center gap-1 hover:text-[var(--text-primary)] transition-colors cursor-pointer"
          >
            {copied ? (
              <Check className="w-3.5 h-3.5 text-emerald-600" />
            ) : (
              <Copy className="w-3.5 h-3.5" />
            )}
            <span>{copied ? "已复制" : "复制"}</span>
          </button>
        </div>
      </div>
      <pre className="p-3.5 overflow-x-auto text-[13px] leading-relaxed font-code">
        {body ? (
          unclosed ? (
            <code className="hljs">{body}</code>
          ) : (
            <code
              className="hljs"
              dangerouslySetInnerHTML={{ __html: highlighted }}
            />
          )
        ) : (
          <code className="text-[var(--text-muted)]">…</code>
        )}
      </pre>
    </div>
  );
});

function renderTextBlock(body: string, isTrailingStream = false) {
  const lines = body.split("\n");
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const trimmed = lines[i].trim();
    if (!trimmed) {
      i++;
      continue;
    }

    const isLastLine = isTrailingStream && i === lines.length - 1;

    // GFM Table detection
    if (
      trimmed.startsWith("|") &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|[\s|:-]+$/.test(lines[i + 1].trim())
    ) {
      const splitRow = (r: string) =>
        r
          .trim()
          .replace(/^\|/, "")
          .replace(/\|$/, "")
          .split("|")
          .map((c) => c.trim());
      const headers = splitRow(lines[i]);
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      elements.push(
        <div
          key={`tbl-${i}`}
          className="my-3 overflow-x-auto rounded-xl border border-[var(--border-subtle)]"
        >
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[var(--bg-sidebar)] border-b border-[var(--border-subtle)]">
                {headers.map((h, hi) => (
                  <th
                    key={hi}
                    className="px-3 py-2 text-left font-semibold text-[var(--text-primary)]"
                  >
                    {renderInline(h)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r, ri) => (
                <tr
                  key={ri}
                  className="border-b last:border-b-0 border-[var(--border-subtle)]"
                >
                  {r.map((c, ci) => (
                    <td key={ci} className="px-3 py-2">
                      {renderInline(c)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
      continue;
    }

    if (trimmed === "---" || trimmed === "***") {
      elements.push(
        <hr key={i} className="my-4 border-[var(--border-subtle)]" />
      );
    } else if (trimmed.startsWith("#### ")) {
      elements.push(
        <h4 key={i} className="text-[13px] font-semibold tracking-[-0.005em] mt-2">
          {renderInline(trimmed.slice(5), isLastLine)}
        </h4>
      );
    } else if (trimmed.startsWith("### ")) {
      elements.push(
        <h3 key={i} className="text-[13.5px] font-semibold tracking-[-0.01em] mt-2.5">
          {renderInline(trimmed.slice(4), isLastLine)}
        </h3>
      );
    } else if (trimmed.startsWith("## ")) {
      elements.push(
        <h2 key={i} className="text-[14.5px] font-semibold tracking-[-0.015em] mt-3.5">
          {renderInline(trimmed.slice(3), isLastLine)}
        </h2>
      );
    } else if (trimmed.startsWith("# ")) {
      elements.push(
        <h1 key={i} className="text-[16px] font-semibold tracking-[-0.02em] mt-3.5">
          {renderInline(trimmed.slice(2), isLastLine)}
        </h1>
      );
    } else if (trimmed.startsWith("> ")) {
      elements.push(
        <blockquote
          key={i}
          className="border-l-2 border-[var(--accent)] pl-3.5 italic text-[var(--text-secondary)]"
        >
          {renderInline(trimmed.slice(2), isLastLine)}
        </blockquote>
      );
    } else if (trimmed.startsWith("- ") || trimmed.startsWith("* ")) {
      elements.push(
        <div key={i} className="flex gap-2 pl-2">
          <span className="text-[var(--accent)] select-none">•</span>
          <span className="flex-1">
            {renderInline(trimmed.slice(2), isLastLine)}
          </span>
        </div>
      );
    } else if (/^\d+\.\s/.test(trimmed)) {
      const m = trimmed.match(/^(\d+\.)\s(.*)$/);
      if (m) {
        elements.push(
          <div key={i} className="flex gap-2 pl-2">
            <span className="text-[var(--text-secondary)] font-medium min-w-[1.2rem]">
              {m[1]}
            </span>
            <span className="flex-1">{renderInline(m[2], isLastLine)}</span>
          </div>
        );
      }
    } else {
      elements.push(<p key={i}>{renderInline(lines[i], isLastLine)}</p>);
    }
    i++;
  }

  return elements;
}

const MathBlock = memo(function MathBlock({
  body,
  unclosed = false,
}: {
  body: string;
  unclosed?: boolean;
}) {
  const html = useMemo(() => {
    if (!body || unclosed) return "";
    return renderKatex(body, true);
  }, [body, unclosed]);

  return (
    <div className="my-3 overflow-x-auto py-2 px-3 rounded-xl bg-[var(--bg-card)]/60 text-center relative">
      {unclosed && (
        <span className="inline-flex items-center gap-1 px-1.5 py-0.5 mb-1.5 rounded-full bg-[var(--accent-soft)] text-[var(--accent)] text-[10px] font-medium">
          <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
          公式生成中…
        </span>
      )}
      {body ? (
        unclosed ? (
          <pre className="text-left text-xs font-code text-[var(--text-secondary)] whitespace-pre-wrap break-words">
            {body}
          </pre>
        ) : (
          <div dangerouslySetInnerHTML={{ __html: html }} />
        )
      ) : (
        <div className="text-xs text-[var(--text-muted)]">…</div>
      )}
    </div>
  );
});

const TextBlock = memo(function TextBlock({
  body,
  isTrailingStream = false,
}: {
  body: string;
  isTrailingStream?: boolean;
}) {
  const rendered = useMemo(
    () => renderTextBlock(body, isTrailingStream),
    [body, isTrailingStream]
  );
  return <div className="space-y-2">{rendered}</div>;
});

export const MarkdownView = memo(function MarkdownView({
  content,
  isStreaming = false,
  onOpenAsArtifact,
}: Props) {
  const segments = useMemo(
    () => splitBlocks(content, isStreaming),
    [content, isStreaming]
  );

  return (
    <div
      style={{
        fontSize: "var(--chat-font-size)",
        fontFamily: "var(--chat-font-family)",
      }}
      className="space-y-1.5 leading-[1.6] text-[var(--text-primary)]"
    >
      {segments.map((seg, idx) => {
        const isLast = idx === segments.length - 1;
        if (seg.kind === "code") {
          return (
            <CodeBlock
              key={idx}
              lang={seg.lang}
              body={seg.body}
              unclosed={seg.unclosed}
              onOpenAsArtifact={onOpenAsArtifact}
            />
          );
        }
        if (seg.kind === "math_block") {
          return (
            <MathBlock key={idx} body={seg.body} unclosed={seg.unclosed} />
          );
        }
        return (
          <TextBlock
            key={idx}
            body={seg.body}
            isTrailingStream={isStreaming && isLast}
          />
        );
      })}
    </div>
  );
});
