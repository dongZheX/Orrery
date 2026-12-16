import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";
import type { CursorOverlayVisualState } from "../types";

interface CursorState {
  x: number;
  y: number;
  action: string;
  label: string;
  visible: boolean;
  state?: CursorOverlayVisualState | string;
  mode?: string;
  via?: string | null;
  latency_ms?: number | null;
}

const MODE_BADGE: Record<string, { label: string; dot: string; ring: string }> = {
  dry_run: {
    label: "预演",
    dot: "bg-amber-400",
    ring: "border-amber-400/60",
  },
  background: {
    label: "后台",
    dot: "bg-sky-400",
    ring: "border-sky-400/60",
  },
  drive: {
    label: "接管",
    dot: "bg-[#D97757]",
    ring: "border-[#D97757]/70",
  },
};

/**
 * Freefall-grade 7-state floating click-through macOS companion cursor overlay:
 * - idle / listening (voice rings) / thinking (shimmer) / working (gliding cursor + reticle + ripple)
 * - paused (amber hold / confirmation / user takeover) / error (shake + plain reason) / done (emerald check)
 */
export function CursorOverlay() {
  const [state, setState] = useState<CursorState>({
    x: 0,
    y: 0,
    action: "move",
    label: "Orrery",
    visible: false,
    state: "idle",
    mode: "background",
    via: null,
    latency_ms: null,
  });
  const [pulseSeq, setPulseSeq] = useState(0);
  const autoHideTimerRef = useRef<number | null>(null);

  useEffect(() => {
    document.documentElement.classList.add("cursor-overlay-mode");
    document.body.classList.add("cursor-overlay-mode");
    const unlistenPromise = listen<CursorState>(
      "cursor-overlay-state",
      (ev) => {
        if (autoHideTimerRef.current !== null) {
          window.clearTimeout(autoHideTimerRef.current);
          autoHideTimerRef.current = null;
        }
        setState(ev.payload);
        setPulseSeq((n) => n + 1);
        if (ev.payload.visible) {
          const ttl =
            ev.payload.state === "listening" || ev.payload.state === "paused"
              ? 30000
              : 2600;
          autoHideTimerRef.current = window.setTimeout(() => {
            setState((prev) => ({ ...prev, visible: false }));
            autoHideTimerRef.current = null;
          }, ttl);
        }
      }
    );
    return () => {
      if (autoHideTimerRef.current !== null) {
        window.clearTimeout(autoHideTimerRef.current);
        autoHideTimerRef.current = null;
      }
      document.documentElement.classList.remove("cursor-overlay-mode");
      document.body.classList.remove("cursor-overlay-mode");
      unlistenPromise.then((u) => u());
    };
  }, []);

  if (!state.visible) return null;

  const visualState = (state.state || "working") as CursorOverlayVisualState;
  const isClick =
    state.action.includes("click") ||
    state.action === "drag" ||
    state.action === "left_click";
  const modeInfo = state.mode ? MODE_BADGE[state.mode] : undefined;
  const isDryRun = state.mode === "dry_run";

  const pointerFill =
    visualState === "error"
      ? "#EF4444"
      : visualState === "paused"
        ? "#F59E0B"
        : visualState === "done"
          ? "#10B981"
          : visualState === "listening"
            ? "#10B981"
            : isDryRun
              ? "#F59E0B"
              : "#D97757";

  const pillBorder =
    visualState === "error"
      ? "border-red-400/75"
      : visualState === "paused"
        ? "border-amber-400/75"
        : visualState === "done"
          ? "border-emerald-400/75"
          : visualState === "listening"
            ? "border-emerald-400/70"
            : modeInfo?.ring || "border-[#D97757]/55";

  return (
    <div
      key={visualState === "error" ? `err-${pulseSeq}` : "cursor-root"}
      className={`pointer-events-none select-none relative p-3 ${
        visualState === "error" ? "cursor-shake" : ""
      }`}
    >
      {/* Target reticle / ripple / voice listening rings anchored at cursor tip */}
      {visualState === "listening" && (
        <>
          <span className="cursor-voice-ring absolute left-1 top-1 h-7 w-7 rounded-full border-2 border-emerald-400/75" />
          <span
            className="cursor-voice-ring absolute left-1 top-1 h-7 w-7 rounded-full border-2 border-emerald-300/50"
            style={{ animationDelay: "0.45s" }}
          />
        </>
      )}
      {visualState === "thinking" && (
        <span className="cursor-shimmer-ring absolute left-1.5 top-1.5 h-6 w-6 rounded-full border-2 border-[#D97757]/75" />
      )}
      {visualState === "working" && isClick && (
        <span
          key={`rip-${pulseSeq}`}
          className={`cursor-ripple absolute left-1.5 top-1.5 h-6 w-6 rounded-full border-2 ${
            isDryRun ? "border-amber-400" : "border-[#D97757]"
          }`}
        />
      )}

      <div className="flex items-start gap-1.5">
        {/* Expressive state badge / gliding pointer icon */}
        {visualState === "listening" ? (
          <div className="w-6 h-6 rounded-full bg-emerald-500 text-white shadow-md flex items-center justify-center border border-white/80">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
              <path d="M12 2a3 3 0 0 0-3 3v7a3 3 0 0 0 6 0V5a3 3 0 0 0-3-3Z" />
              <path d="M19 10v2a7 7 0 0 1-14 0v-2" />
            </svg>
          </div>
        ) : visualState === "done" ? (
          <div className="w-6 h-6 rounded-full bg-emerald-500 text-white shadow-md flex items-center justify-center border border-white/80">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round" strokeLinejoin="round">
              <polyline points="20 6 9 17 4 12" />
            </svg>
          </div>
        ) : visualState === "paused" ? (
          <div className="w-6 h-6 rounded-full bg-amber-500 text-white shadow-md flex items-center justify-center border border-white/80">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
              <rect x="6" y="5" width="4" height="14" rx="1" />
              <rect x="14" y="5" width="4" height="14" rx="1" />
            </svg>
          </div>
        ) : visualState === "error" ? (
          <div className="w-6 h-6 rounded-full bg-red-500 text-white shadow-md flex items-center justify-center border border-white/80">
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.8" strokeLinecap="round">
              <line x1="18" y1="6" x2="6" y2="18" />
              <line x1="6" y1="6" x2="18" y2="18" />
            </svg>
          </div>
        ) : (
          <svg
            width="24"
            height="24"
            viewBox="0 0 24 24"
            className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.34)] shrink-0"
          >
            <path
              d="M4 2.5L20 11.2L12.6 13.4L9.2 20.5L4 2.5Z"
              fill={pointerFill}
              stroke="#FAF9F5"
              strokeWidth="1.6"
              strokeLinejoin="round"
            />
          </svg>
        )}

        {/* Compact status & telemetry pill */}
        <div
          className={`mt-2.5 rounded-full bg-[#1C1B1A]/92 px-2.5 py-1 text-[11px] font-medium text-[#FAF9F5] shadow-lg backdrop-blur-md border ${pillBorder} flex items-center gap-1.5 max-w-[235px]`}
        >
          <span
            className={`inline-block w-1.5 h-1.5 rounded-full shrink-0 ${
              visualState === "error"
                ? "bg-red-400"
                : visualState === "paused"
                  ? "bg-amber-400"
                  : visualState === "done" || visualState === "listening"
                    ? "bg-emerald-400 animate-pulse"
                    : modeInfo?.dot || "bg-[#D97757]"
            }`}
          />
          {modeInfo && visualState === "working" && (
            <span className="text-[9.5px] px-1.5 py-0.2 rounded-full bg-white/12 text-white/90 shrink-0">
              {modeInfo.label}
            </span>
          )}
          <span className="truncate">
            {state.label ||
              (visualState === "listening"
                ? "正在倾听…"
                : visualState === "thinking"
                  ? "正在规划…"
                  : visualState === "done"
                    ? "已完成"
                    : "Orrery")}
          </span>
          {typeof state.latency_ms === "number" && state.latency_ms > 0 && (
            <span className="text-[9.5px] font-code text-white/65 shrink-0">
              {state.latency_ms}ms
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
