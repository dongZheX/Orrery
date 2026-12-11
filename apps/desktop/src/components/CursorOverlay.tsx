import { useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";

interface CursorState {
  x: number;
  y: number;
  action: string;
  label: string;
  visible: boolean;
}

/**
 * Floating click-through macOS virtual cursor overlay.
 * Gives Computer-Use an independent second pointer that never hijacks the user's real mouse.
 */
export function CursorOverlay() {
  const [state, setState] = useState<CursorState>({
    x: 0,
    y: 0,
    action: "move",
    label: "AI Autopilot",
    visible: false,
  });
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
        if (ev.payload.visible) {
          autoHideTimerRef.current = window.setTimeout(() => {
            setState((prev) => ({ ...prev, visible: false }));
            autoHideTimerRef.current = null;
          }, 2500);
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

  const isClick = state.action.includes("click");

  return (
    <div className="pointer-events-none select-none relative p-1">
      {isClick && (
        <span className="cursor-ripple absolute left-1.5 top-1.5 h-5 w-5 rounded-full border-2 border-[#D97757]" />
      )}
      <div className="flex items-start gap-1.5">
        <svg
          width="24"
          height="24"
          viewBox="0 0 24 24"
          className="drop-shadow-[0_2px_6px_rgba(0,0,0,0.32)]"
        >
          <path
            d="M4 2.5L20 11.2L12.6 13.4L9.2 20.5L4 2.5Z"
            fill="#D97757"
            stroke="#FAF9F5"
            strokeWidth="1.6"
            strokeLinejoin="round"
          />
        </svg>
        <div className="mt-3 rounded-full bg-[#1F1E1D]/92 px-2.5 py-0.5 text-[11px] font-medium text-[#FAF9F5] shadow-md backdrop-blur-md border border-[#D97757]/50 whitespace-nowrap">
          <span className="inline-block w-1.5 h-1.5 rounded-full bg-[#D97757] mr-1.5 align-middle" />
          Orrery · {state.label || "Active"}
        </div>
      </div>
    </div>
  );
}
