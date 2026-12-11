import { useState } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import {
  FileText,
  FolderKanban,
  FolderOpen,
  MessageSquarePlus,
  Plus,
  Trash2,
  X,
} from "lucide-react";
import { isTauriRuntime } from "../api";
import type { Project, Session } from "../types";

interface Props {
  projects: Project[];
  sessions: Session[];
  onSaveProject: (p: Project) => Promise<void>;
  onDeleteProject: (id: string) => Promise<void>;
  onStartProjectChat: (project: Project) => Promise<void>;
  onSelectSession: (id: string) => void;
}

export function ProjectsView({
  projects,
  sessions,
  onSaveProject,
  onDeleteProject,
  onStartProjectChat,
  onSelectSession,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [instructions, setInstructions] = useState("");
  const [workspaceDir, setWorkspaceDir] = useState<string | null>(null);
  const [knowledgeFiles, setKnowledgeFiles] = useState<string[]>([]);
  const [desktopNotice, setDesktopNotice] = useState<string | null>(null);

  const selected = projects.find((p) => p.id === activeId) ?? null;

  const submitNew = async () => {
    if (!name.trim()) return;
    const now = new Date().toISOString();
    const proj: Project = {
      id: `proj-${Date.now()}`,
      name: name.trim(),
      description: description.trim(),
      instructions: instructions.trim(),
      workspace_dir: workspaceDir,
      knowledge_files: knowledgeFiles,
      created_at: now,
      updated_at: now,
    };
    await onSaveProject(proj);
    setCreating(false);
    setName("");
    setDescription("");
    setInstructions("");
    setWorkspaceDir(null);
    setKnowledgeFiles([]);
    setActiveId(proj.id);
  };

  const pickKnowledgeFiles = async (current: string[]): Promise<string[]> => {
    if (!isTauriRuntime()) {
      setDesktopNotice("本地文件与目录选择器仅在桌面端运行时可用。");
      return current;
    }
    setDesktopNotice(null);
    const picked = await open({ multiple: true, directory: false });
    if (!picked) return current;
    const added = Array.isArray(picked) ? picked : [picked];
    return Array.from(new Set([...current, ...added]));
  };

  if (selected) {
    const scoped = sessions.filter((s) => s.project_id === selected.id);
    const files = selected.knowledge_files ?? [];
    return (
      <div className="flex-1 overflow-y-auto px-8 py-8">
        <div className="max-w-3xl mx-auto space-y-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex-1 min-w-0">
              <button
                onClick={() => setActiveId(null)}
                className="text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] mb-2 cursor-pointer"
              >
                ← 返回全部项目
              </button>
              <input
                value={selected.name}
                onChange={(e) =>
                  onSaveProject({
                    ...selected,
                    name: e.target.value,
                    updated_at: new Date().toISOString(),
                  })
                }
                placeholder="项目名称"
                className="w-full font-editorial text-3xl font-normal bg-transparent outline-none focus:underline"
              />
              <input
                value={selected.description}
                placeholder="添加简短的项目说明..."
                onChange={(e) =>
                  onSaveProject({
                    ...selected,
                    description: e.target.value,
                    updated_at: new Date().toISOString(),
                  })
                }
                className="w-full text-sm text-[var(--text-secondary)] mt-1 bg-transparent outline-none"
              />
            </div>
            <button
              onClick={() => onStartProjectChat(selected)}
              className="flex items-center gap-2 px-3.5 py-2 rounded-xl bg-[var(--accent)] hover:bg-[var(--accent-hover)] text-white text-xs font-medium cursor-pointer shrink-0"
            >
              <MessageSquarePlus className="w-3.5 h-3.5" />
              <span>开始项目对话</span>
            </button>
          </div>

          {/* 系统指令 */}
          <div className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              系统指令（自动应用于该项目下所有模型的对话）
            </div>
            <textarea
              rows={4}
              value={selected.instructions}
              onChange={(e) =>
                onSaveProject({
                  ...selected,
                  instructions: e.target.value,
                  updated_at: new Date().toISOString(),
                })
              }
              placeholder="设置本项目的背景规范、编码风格、回答语气或核心目标..."
              className="w-full text-sm bg-transparent outline-none resize-y leading-relaxed"
            />
          </div>

          {/* 本地工作区目录 & 知识文件 */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5 text-xs">
            <div className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                  <FolderOpen className="w-3.5 h-3.5 text-[var(--accent)]" />
                  本地工作区目录
                </span>
                <button
                  onClick={async () => {
                    if (!isTauriRuntime()) {
                      setDesktopNotice("本地文件与目录选择器仅在桌面端运行时可用。");
                      return;
                    }
                    setDesktopNotice(null);
                    const dir = await open({ directory: true, multiple: false });
                    if (typeof dir === "string") {
                      await onSaveProject({
                        ...selected,
                        workspace_dir: dir,
                        updated_at: new Date().toISOString(),
                      });
                    }
                  }}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  {selected.workspace_dir ? "更改目录" : "绑定目录"}
                </button>
              </div>
              {selected.workspace_dir ? (
                <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]">
                  <span
                    className="font-code text-[11px] truncate text-[var(--text-primary)]"
                    title={selected.workspace_dir}
                  >
                    {selected.workspace_dir}
                  </span>
                  <button
                    onClick={() =>
                      onSaveProject({
                        ...selected,
                        workspace_dir: null,
                        updated_at: new Date().toISOString(),
                      })
                    }
                    className="p-0.5 text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                    title="解除绑定"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <p className="text-[var(--text-muted)] leading-relaxed">
                  尚未绑定目录。绑定后，项目对话将默认挂载该本地工作区。
                </p>
              )}
            </div>

            <div className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[var(--text-secondary)] flex items-center gap-1.5">
                  <FileText className="w-3.5 h-3.5 text-[var(--accent)]" />
                  知识文件 ({files.length})
                </span>
                <button
                  onClick={async () => {
                    const next = await pickKnowledgeFiles(files);
                    if (next.length !== files.length) {
                      await onSaveProject({
                        ...selected,
                        knowledge_files: next,
                        updated_at: new Date().toISOString(),
                      });
                    }
                  }}
                  className="text-[var(--accent)] hover:underline cursor-pointer"
                >
                  + 添加文件
                </button>
              </div>
              {files.length === 0 ? (
                <p className="text-[var(--text-muted)] leading-relaxed">
                  暂无知识文件。添加本地参考文档供项目内对话检索参考。
                </p>
              ) : (
                <div className="space-y-1.5 max-h-28 overflow-y-auto">
                  {files.map((fp) => (
                    <div
                      key={fp}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-[var(--bg-card)] border border-[var(--border-subtle)]"
                    >
                      <span
                        className="font-code text-[11px] truncate"
                        title={fp}
                      >
                        {fp.split("/").pop() || fp}
                      </span>
                      <button
                        onClick={() =>
                          onSaveProject({
                            ...selected,
                            knowledge_files: files.filter((x) => x !== fp),
                            updated_at: new Date().toISOString(),
                          })
                        }
                        className="p-0.5 text-[var(--text-muted)] hover:text-red-500 cursor-pointer shrink-0"
                        title="移除文件"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>

          {desktopNotice && (
            <div className="px-3.5 py-2 rounded-xl bg-[var(--bg-subtle)] text-xs text-[var(--text-secondary)] flex items-center justify-between gap-2">
              <span>{desktopNotice}</span>
              <button
                onClick={() => setDesktopNotice(null)}
                className="p-0.5 hover:text-[var(--text-primary)] cursor-pointer"
                title="关闭提示"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {/* 项目对话 */}
          <div className="space-y-2">
            <div className="text-xs font-semibold text-[var(--text-secondary)]">
              项目对话 ({scoped.length})
            </div>
            {scoped.length === 0 ? (
              <p className="text-xs text-[var(--text-muted)] py-4">
                该项目下暂无对话，点击右上角「开始项目对话」即可发起新对话。
              </p>
            ) : (
              scoped.map((s) => (
                <button
                  key={s.id}
                  onClick={() => onSelectSession(s.id)}
                  className="w-full text-left px-4 py-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] text-sm cursor-pointer flex items-center justify-between"
                >
                  <span className="truncate">{s.title}</span>
                  <span className="text-xs text-[var(--text-muted)] shrink-0 ml-3">
                    {s.model}
                  </span>
                </button>
              ))
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-4xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-editorial text-3xl font-normal">项目</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              统一整理系统指令、本地工作区目录、知识文件与专属对话上下文。
            </p>
          </div>
          <button
            onClick={() => setCreating(!creating)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] text-xs font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建项目</span>
          </button>
        </div>

        {creating && (
          <div className="p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-3 text-xs">
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="项目名称（例如：Q4 产品发布、Rust 架构重构）"
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] text-sm outline-none focus:border-[var(--accent)]"
            />
            <input
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="项目说明（选填）..."
              className="w-full px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
            />
            <textarea
              rows={3}
              value={instructions}
              onChange={(e) => setInstructions(e.target.value)}
              placeholder="系统指令（将自动注入该项目下的每一轮对话）..."
              className="w-full p-3 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none"
            />
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  onClick={async () => {
                    if (!isTauriRuntime()) {
                      setDesktopNotice("本地文件与目录选择器仅在桌面端运行时可用。");
                      return;
                    }
                    setDesktopNotice(null);
                    const dir = await open({ directory: true, multiple: false });
                    if (typeof dir === "string") setWorkspaceDir(dir);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <FolderOpen className="w-3.5 h-3.5" />
                  <span className="truncate max-w-[200px]">
                    {workspaceDir || "绑定本地工作区目录（选填）"}
                  </span>
                </button>
                <button
                  onClick={async () => {
                    const next = await pickKnowledgeFiles(knowledgeFiles);
                    setKnowledgeFiles(next);
                  }}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>
                    {knowledgeFiles.length > 0
                      ? `已选 ${knowledgeFiles.length} 个知识文件`
                      : "添加知识文件（选填）"}
                  </span>
                </button>
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => setCreating(false)}
                  className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
                >
                  取消
                </button>
                <button
                  onClick={submitNew}
                  disabled={!name.trim()}
                  className="px-4 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium disabled:opacity-40 cursor-pointer"
                >
                  创建项目
                </button>
              </div>
            </div>
            {desktopNotice && (
              <div className="px-3 py-1.5 rounded-lg bg-[var(--bg-subtle)] text-[11px] text-[var(--text-secondary)] flex items-center justify-between gap-2">
                <span>{desktopNotice}</span>
                <button
                  onClick={() => setDesktopNotice(null)}
                  className="p-0.5 hover:text-[var(--text-primary)] cursor-pointer"
                  title="关闭提示"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}
          </div>
        )}

        {projects.length === 0 ? (
          <div className="py-16 text-center rounded-2xl border border-dashed border-[var(--border-strong)]">
            <FolderKanban className="w-8 h-8 mx-auto text-[var(--text-muted)] mb-2" />
            <p className="text-sm text-[var(--text-secondary)]">
              创建你的第一个项目，统一管理系统指令、知识文件与本地工作区对话。
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
            {projects.map((p) => {
              const chatCount = sessions.filter(
                (s) => s.project_id === p.id
              ).length;
              const fileCount = p.knowledge_files?.length ?? 0;
              return (
                <div
                  key={p.id}
                  onClick={() => setActiveId(p.id)}
                  className="group p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--border-strong)] transition-all cursor-pointer flex flex-col justify-between min-h-[124px]"
                >
                  <div>
                    <div className="flex items-start justify-between gap-2">
                      <h3 className="font-medium text-sm">{p.name}</h3>
                      <button
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteProject(p.id);
                        }}
                        className="opacity-0 group-hover:opacity-100 p-1 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                        title="删除项目"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                    <p className="text-xs text-[var(--text-secondary)] mt-1 line-clamp-2">
                      {p.description || p.instructions || "暂无项目说明"}
                    </p>
                  </div>
                  <div className="text-[11px] text-[var(--text-muted)] mt-3 flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <span>{chatCount} 个对话</span>
                      {fileCount > 0 && <span>{fileCount} 个知识文件</span>}
                    </div>
                    {p.workspace_dir && (
                      <span
                        className="truncate max-w-[150px] font-code"
                        title={p.workspace_dir}
                      >
                        {p.workspace_dir.split("/").pop()}
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
