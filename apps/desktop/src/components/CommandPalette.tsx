import { useEffect, useMemo, useState } from "react";
import { FolderKanban, MessageSquare, Search, Sparkles } from "lucide-react";
import type { Artifact, Project, Session } from "../types";

interface Props {
  sessions: Session[];
  projects: Project[];
  artifacts: Artifact[];
  onSelectSession: (id: string) => void;
  onSelectProjects: () => void;
  onSelectArtifact: (a: Artifact) => void;
  onClose: () => void;
}

type GroupKey = "对话" | "项目" | "Artifacts";

interface PaletteEntry {
  key: string;
  group: GroupKey;
  title: string;
  meta?: string;
  onSelect: () => void;
}

function artifactShortLabel(kind: Artifact["kind"]): string {
  switch (kind) {
    case "react":
      return "React 应用";
    case "html":
      return "网页原型";
    case "svg":
      return "SVG 矢量";
    case "mermaid":
      return "Mermaid 图表";
    case "whiteboard":
      return "协作白板";
    case "design":
      return "Design 画布";
    case "docx":
      return "Word 文档";
    case "xlsx":
      return "Excel 表格";
    case "pptx":
      return "PPT 演示";
    case "browser":
      return "浏览器";
    case "markdown":
      return "Markdown";
    default:
      return "代码";
  }
}

export function CommandPalette({
  sessions,
  projects,
  artifacts,
  onSelectSession,
  onSelectProjects,
  onSelectArtifact,
  onClose,
}: Props) {
  const [q, setQ] = useState("");
  const [selectedIdx, setSelectedIdx] = useState(0);
  const lower = q.trim().toLowerCase();

  const entries = useMemo<PaletteEntry[]>(() => {
    const list: PaletteEntry[] = [];
    sessions
      .filter((s) => !lower || s.title.toLowerCase().includes(lower))
      .slice(0, 6)
      .forEach((s) => {
        list.push({
          key: `chat-${s.id}`,
          group: "对话",
          title: s.title,
          meta: s.model,
          onSelect: () => onSelectSession(s.id),
        });
      });
    projects
      .filter((p) => !lower || p.name.toLowerCase().includes(lower))
      .slice(0, 4)
      .forEach((p) => {
        list.push({
          key: `proj-${p.id}`,
          group: "项目",
          title: p.name,
          meta: p.workspace_dir?.split("/").pop() || undefined,
          onSelect: () => onSelectProjects(),
        });
      });
    artifacts
      .filter(
        (a) =>
          !lower ||
          a.title.toLowerCase().includes(lower) ||
          artifactShortLabel(a.kind).toLowerCase().includes(lower)
      )
      .slice(0, 4)
      .forEach((a) => {
        list.push({
          key: `art-${a.id}`,
          group: "Artifacts",
          title: a.title,
          meta: artifactShortLabel(a.kind),
          onSelect: () => onSelectArtifact(a),
        });
      });
    return list;
  }, [
    sessions,
    projects,
    artifacts,
    lower,
    onSelectSession,
    onSelectProjects,
    onSelectArtifact,
  ]);

  useEffect(() => {
    setSelectedIdx(0);
  }, [q]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const safeIdx =
    entries.length > 0 ? Math.min(selectedIdx, entries.length - 1) : -1;

  const activateEntry = (entry: PaletteEntry) => {
    entry.onSelect();
    onClose();
  };

  const groups: GroupKey[] = ["对话", "项目", "Artifacts"];

  return (
    <div
      onClick={onClose}
      className="fixed inset-0 z-50 flex items-start justify-center pt-24 bg-black/35 backdrop-blur-xs p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-lg rounded-2xl bg-[var(--bg-elevated)] border border-[var(--border-subtle)] shadow-2xl overflow-hidden"
      >
        <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--border-subtle)]">
          <Search className="w-4 h-4 text-[var(--text-muted)]" />
          <input
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                onClose();
              } else if (e.key === "ArrowDown" && entries.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i + 1) % entries.length);
              } else if (e.key === "ArrowUp" && entries.length > 0) {
                e.preventDefault();
                setSelectedIdx((i) => (i - 1 + entries.length) % entries.length);
              } else if (e.key === "Enter" && safeIdx >= 0 && entries[safeIdx]) {
                e.preventDefault();
                activateEntry(entries[safeIdx]);
              }
            }}
            placeholder="搜索对话、项目或 Artifacts..."
            className="flex-1 bg-transparent text-sm outline-none"
          />
          <kbd className="text-[10px] font-code px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] text-[var(--text-muted)]">
            ESC
          </kbd>
        </div>

        <div className="max-h-80 overflow-y-auto p-2 space-y-3 text-xs">
          {entries.length === 0 ? (
            <div className="py-10 text-center text-[var(--text-muted)]">
              未找到匹配结果
            </div>
          ) : (
            groups.map((grp) => {
              const items = entries
                .map((entry, idx) => ({ entry, idx }))
                .filter((x) => x.entry.group === grp);
              if (items.length === 0) return null;
              return (
                <div key={grp}>
                  <div className="px-2.5 py-1 text-[10px] font-semibold tracking-wider text-[var(--text-muted)]">
                    {grp}
                  </div>
                  {items.map(({ entry, idx }) => {
                    const isSelected = idx === safeIdx;
                    return (
                      <button
                        key={entry.key}
                        onMouseEnter={() => setSelectedIdx(idx)}
                        onClick={() => activateEntry(entry)}
                        className={`w-full flex items-center gap-2.5 px-2.5 py-2 rounded-lg text-left cursor-pointer transition-colors ${
                          isSelected
                            ? "bg-[var(--bg-hover)] text-[var(--text-primary)]"
                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                        }`}
                      >
                        {grp === "对话" ? (
                          <MessageSquare className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
                        ) : grp === "项目" ? (
                          <FolderKanban className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        ) : (
                          <Sparkles className="w-3.5 h-3.5 text-[var(--accent)] shrink-0" />
                        )}
                        <span className="truncate flex-1">{entry.title}</span>
                        {entry.meta && (
                          <span className="text-[10px] text-[var(--text-muted)] shrink-0">
                            {entry.meta}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </div>

        <div className="px-4 py-2 border-t border-[var(--border-subtle)] bg-[var(--bg-sidebar)] flex items-center justify-between text-[10px] text-[var(--text-muted)]">
          <span>↑↓ 移动选择 · ↵ 打开 · ESC 关闭 · ⌘K 快速唤起</span>
          <span>共 {entries.length} 项</span>
        </div>
      </div>
    </div>
  );
}
