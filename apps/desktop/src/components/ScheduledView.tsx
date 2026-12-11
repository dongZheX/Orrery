import { useState } from "react";
import { Clock, Pause, Play, Plus, Trash2 } from "lucide-react";
import type { ProviderKind, ScheduledTask } from "../types";

interface Props {
  tasks: ScheduledTask[];
  defaultProvider: ProviderKind;
  defaultModel: string;
  defaultWorkspace: string | null;
  onSave: (task: ScheduledTask) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
  onRunNow: (task: ScheduledTask) => Promise<void>;
}

function formatIntervalLabel(minutes: number): string {
  if (minutes === 15) return "每 15 分钟";
  if (minutes === 60) return "每小时";
  if (minutes === 360) return "每 6 小时";
  if (minutes === 1440) return "每天";
  if (minutes % 60 === 0) return `每 ${minutes / 60} 小时`;
  return `每 ${minutes} 分钟`;
}

export function ScheduledView({
  tasks,
  defaultProvider,
  defaultModel,
  defaultWorkspace,
  onSave,
  onDelete,
  onRunNow,
}: Props) {
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState("");
  const [prompt, setPrompt] = useState("");
  const [intervalMinutes, setIntervalMinutes] = useState(60);

  const handleCreate = async () => {
    if (!name.trim() || !prompt.trim()) return;
    await onSave({
      id: `sched-${Date.now()}`,
      name: name.trim(),
      prompt: prompt.trim(),
      interval_minutes: Math.max(5, intervalMinutes),
      provider: defaultProvider,
      model: defaultModel,
      workspace_dir: defaultWorkspace,
      enabled: true,
      last_run_at: null,
      last_status: null,
      created_at: new Date().toISOString(),
    });
    setCreating(false);
    setName("");
    setPrompt("");
  };

  return (
    <div className="flex-1 overflow-y-auto px-8 py-8">
      <div className="max-w-3xl mx-auto space-y-6">
        <div className="flex items-center justify-between">
          <div>
            <h1 className="font-editorial text-3xl font-normal">定时任务</h1>
            <p className="text-xs text-[var(--text-secondary)] mt-1">
              配置周期性 Co-work 自动化任务，按计划在本地工作区自动执行巡检、汇报或整理。
            </p>
          </div>
          <button
            onClick={() => setCreating(!creating)}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[var(--text-primary)] text-[var(--bg-main)] text-xs font-medium hover:opacity-90 cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>新建任务</span>
          </button>
        </div>

        {creating && (
          <div className="p-5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <input
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="任务名称（例如：每日代码仓库巡检）"
                className="sm:col-span-2 px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
              />
              <select
                value={intervalMinutes}
                onChange={(e) => setIntervalMinutes(Number(e.target.value))}
                aria-label="执行间隔"
                className="px-3 py-2 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)]"
              >
                <option value={15}>每 15 分钟</option>
                <option value={60}>每小时</option>
                <option value={360}>每 6 小时</option>
                <option value={1440}>每天</option>
              </select>
            </div>
            <textarea
              rows={3}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              placeholder="输入需要 Co-work Agent 按计划自动执行的任务指令..."
              className="w-full p-3 rounded-lg bg-[var(--bg-main)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
            />
            <div className="flex justify-end gap-2">
              <button
                onClick={() => setCreating(false)}
                className="px-3 py-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer"
              >
                取消
              </button>
              <button
                onClick={handleCreate}
                disabled={!name.trim() || !prompt.trim()}
                className="px-4 py-1.5 rounded-lg bg-[var(--accent)] text-white font-medium disabled:opacity-40 cursor-pointer"
              >
                保存任务
              </button>
            </div>
          </div>
        )}

        {tasks.length === 0 ? (
          <div className="py-16 text-center rounded-2xl border border-dashed border-[var(--border-strong)]">
            <Clock className="w-8 h-8 mx-auto text-[var(--text-muted)] mb-2" />
            <p className="text-sm text-[var(--text-secondary)]">
              暂无定时任务，点击右上角「新建任务」创建你的第一个自动化工作流。
            </p>
          </div>
        ) : (
          <div className="space-y-2.5">
            {tasks.map((t) => (
              <div
                key={t.id}
                className="p-4 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] flex items-start justify-between gap-4"
              >
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-sm">{t.name}</span>
                    <span className="text-[11px] px-2 py-0.5 rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)]">
                      {formatIntervalLabel(t.interval_minutes)}
                    </span>
                    <span
                      className={`text-[10px] px-2 py-0.5 rounded-full ${
                        t.enabled
                          ? "bg-emerald-500/12 text-emerald-600 dark:text-emerald-400"
                          : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                      }`}
                    >
                      {t.enabled ? "已启用" : "已暂停"}
                    </span>
                    <span className="text-[11px] text-[var(--text-muted)]">
                      {t.model}
                    </span>
                  </div>
                  <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
                    {t.prompt}
                  </p>
                  {t.last_status && (
                    <p className="text-[11px] text-[var(--text-muted)]">
                      最近状态：{t.last_status}
                    </p>
                  )}
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    onClick={() => onRunNow(t)}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs cursor-pointer"
                    title="立即在对话中执行"
                  >
                    <Play className="w-3 h-3 text-[var(--accent)]" />
                    <span>立即运行</span>
                  </button>
                  <button
                    onClick={() => onSave({ ...t, enabled: !t.enabled })}
                    className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] cursor-pointer"
                    title={t.enabled ? "暂停该定时任务" : "启用该定时任务"}
                  >
                    {t.enabled ? (
                      <>
                        <Pause className="w-3 h-3" />
                        <span>暂停</span>
                      </>
                    ) : (
                      <>
                        <Play className="w-3 h-3" />
                        <span>启用</span>
                      </>
                    )}
                  </button>
                  <button
                    onClick={() => onDelete(t.id)}
                    className="p-1.5 text-[var(--text-muted)] hover:text-red-500 cursor-pointer"
                    title="删除任务"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
