import { memo, useEffect, useRef, useState } from "react";
import {
  ChevronLeft,
  ChevronRight,
  Image as ImageIcon,
  Maximize2,
  Monitor,
  X,
} from "lucide-react";

interface Props {
  screenshots: { label: string; base64: string; mediaType?: string }[];
  activeStatus?: string;
  title?: string;
  variant?: "computer_use" | "images";
  onLightboxChange?: (open: boolean) => void;
}

/**
 * Compact thumbnail & horizontal scrollable image gallery with click-to-lightbox viewer.
 * Single image shows as a neat thumbnail; multiple images form a smooth horizontal gallery.
 */
export const ComputerUseCard = memo(function ComputerUseCard({
  screenshots,
  activeStatus,
  title = "计算机使用",
  variant = "computer_use",
  onLightboxChange,
}: Props) {
  const [lightboxIdx, setLightboxIdx] = useState<number | null>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const prevLenRef = useRef(screenshots.length);
  const lightboxOpenRef = useRef(false);

  useEffect(() => {
    const isOpen = lightboxIdx !== null;
    if (isOpen !== lightboxOpenRef.current) {
      lightboxOpenRef.current = isOpen;
      onLightboxChange?.(isOpen);
    }
  }, [lightboxIdx, onLightboxChange]);

  useEffect(() => {
    return () => {
      if (lightboxOpenRef.current) {
        lightboxOpenRef.current = false;
        onLightboxChange?.(false);
      }
    };
  }, [onLightboxChange]);

  // Smoothly scroll horizontal gallery to newest frame as screenshots stream in
  useEffect(() => {
    if (screenshots.length > prevLenRef.current && railRef.current) {
      railRef.current.scrollTo({
        left: railRef.current.scrollWidth,
        behavior: "smooth",
      });
    }
    prevLenRef.current = screenshots.length;
  }, [screenshots.length]);

  useEffect(() => {
    if (lightboxIdx === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIdx(null);
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIdx((i) => {
          if (i === null) return null;
          const cur = Math.min(i, Math.max(0, screenshots.length - 1));
          return Math.max(0, cur - 1);
        });
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        e.stopPropagation();
        setLightboxIdx((i) => {
          if (i === null) return null;
          const cur = Math.min(i, Math.max(0, screenshots.length - 1));
          return Math.min(screenshots.length - 1, cur + 1);
        });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [lightboxIdx, screenshots.length]);

  if (screenshots.length === 0) return null;

  const isMulti = screenshots.length > 1;
  const safeLightboxIdx =
    lightboxIdx !== null
      ? Math.min(lightboxIdx, Math.max(0, screenshots.length - 1))
      : null;
  const activeShot =
    safeLightboxIdx !== null ? screenshots[safeLightboxIdx] : null;

  const scrollRail = (delta: number) => {
    railRef.current?.scrollBy({ left: delta, behavior: "smooth" });
  };

  const toSrc = (shot: { base64: string; mediaType?: string }) =>
    shot.base64.startsWith("data:")
      ? shot.base64
      : `data:${shot.mediaType || "image/png"};base64,${shot.base64}`;

  const HeaderIcon = variant === "images" ? ImageIcon : Monitor;

  return (
    <>
      <div className="my-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-card)]/75 overflow-hidden">
        {/* Compact gallery header */}
        <div className="flex items-center justify-between px-3 py-1.5 text-[11.5px] text-[var(--text-secondary)]">
          <div className="flex items-center gap-1.5 min-w-0">
            <HeaderIcon className="w-3.5 h-3.5 text-[var(--text-muted)] shrink-0" />
            <span className="font-medium text-[var(--text-primary)] shrink-0">
              {title}
            </span>
            <span className="px-1.5 py-0.2 rounded-full bg-[var(--bg-subtle)] text-[10px] text-[var(--text-muted)] shrink-0">
              {screenshots.length} 张
            </span>
            {activeStatus && (
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10px] bg-[var(--accent-soft)] text-[var(--accent)] shrink-0">
                <span className="w-1.5 h-1.5 rounded-full bg-[var(--accent)] animate-pulse" />
                {activeStatus}
              </span>
            )}
          </div>
          <div className="flex items-center gap-1 shrink-0">
            {isMulti && (
              <>
                <button
                  type="button"
                  onClick={() => scrollRail(-220)}
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  title="向左滚动"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                </button>
                <button
                  type="button"
                  onClick={() => scrollRail(220)}
                  className="p-1 rounded-md hover:bg-[var(--bg-hover)] text-[var(--text-muted)] hover:text-[var(--text-primary)] cursor-pointer transition-colors"
                  title="向右滚动"
                >
                  <ChevronRight className="w-3.5 h-3.5" />
                </button>
              </>
            )}
            <button
              type="button"
              onClick={() => setLightboxIdx(screenshots.length - 1)}
              className="px-1.5 py-0.5 rounded-md hover:bg-[var(--bg-hover)] text-[10.5px] text-[var(--text-muted)] hover:text-[var(--text-primary)] inline-flex items-center gap-1 cursor-pointer transition-colors"
              title="查看大图"
            >
              <Maximize2 className="w-3 h-3" />
              <span>查看大图</span>
            </button>
          </div>
        </div>

        {/* Horizontal thumbnail gallery */}
        <div
          ref={railRef}
          className="px-3 pb-2.5 flex items-stretch gap-2 overflow-x-auto snap-x scroll-smooth"
        >
          {screenshots.map((shot, idx) => (
            <button
              key={idx}
              type="button"
              onClick={() => setLightboxIdx(idx)}
              className={`group/thumb relative shrink-0 snap-start rounded-lg overflow-hidden border border-[var(--border-subtle)] bg-[var(--bg-elevated)] hover:border-[var(--accent)]/70 transition-all cursor-zoom-in text-left ${
                isMulti ? "w-[184px]" : "w-[236px]"
              }`}
              title={`点击放大查看：${shot.label}`}
            >
              <div className="relative aspect-video w-full bg-black/5 dark:bg-black/30 overflow-hidden">
                <img
                  src={toSrc(shot)}
                  alt={shot.label}
                  loading="lazy"
                  className="w-full h-full object-cover group-hover/thumb:scale-[1.03] transition-transform duration-200"
                />
                {isMulti && (
                  <span className="absolute top-1.5 left-1.5 px-1.5 py-0.5 rounded bg-black/60 text-white text-[10px] font-code leading-none">
                    #{idx + 1}
                  </span>
                )}
                <span className="absolute top-1.5 right-1.5 p-1 rounded-md bg-black/55 text-white opacity-0 group-hover/thumb:opacity-100 transition-opacity">
                  <Maximize2 className="w-3 h-3" />
                </span>
              </div>
              <div className="px-2 py-1 text-[10.5px] text-[var(--text-secondary)] truncate bg-[var(--bg-elevated)]">
                {shot.label}
              </div>
            </button>
          ))}
        </div>
      </div>

      {/* Fullscreen Lightbox Gallery */}
      {safeLightboxIdx !== null && activeShot && (
        <div
          onClick={() => setLightboxIdx(null)}
          className="fixed inset-0 z-[60] bg-black/72 backdrop-blur-xs p-6 flex items-center justify-center"
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-5xl max-h-[90vh] rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-elevated)] overflow-hidden shadow-2xl flex flex-col"
          >
            {/* Lightbox header */}
            <div className="flex items-center justify-between px-4 py-2.5 border-b border-[var(--border-subtle)] text-xs">
              <div className="flex items-center gap-2 min-w-0">
                <HeaderIcon className="w-4 h-4 text-[var(--accent)] shrink-0" />
                <span className="font-medium text-[var(--text-primary)] truncate">
                  {activeShot.label}
                </span>
                {isMulti && (
                  <span className="text-[11px] font-code text-[var(--text-muted)] shrink-0">
                    {safeLightboxIdx + 1} / {screenshots.length}
                  </span>
                )}
              </div>
              <button
                type="button"
                onClick={() => setLightboxIdx(null)}
                className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
                title="关闭 (Esc)"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Lightbox viewport with prev/next arrows */}
            <div className="relative flex-1 min-h-0 p-5 bg-[#0F1115] flex items-center justify-center">
              {isMulti && safeLightboxIdx > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((i) => {
                      if (i === null) return null;
                      const cur = Math.min(i, Math.max(0, screenshots.length - 1));
                      return Math.max(0, cur - 1);
                    })
                  }
                  className="absolute left-3 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/15 cursor-pointer transition-colors"
                  title="上一张 (←)"
                >
                  <ChevronLeft className="w-5 h-5" />
                </button>
              )}
              <img
                src={toSrc(activeShot)}
                alt={activeShot.label}
                className="max-h-[70vh] max-w-full object-contain rounded-lg shadow-lg"
              />
              {isMulti && safeLightboxIdx < screenshots.length - 1 && (
                <button
                  type="button"
                  onClick={() =>
                    setLightboxIdx((i) => {
                      if (i === null) return null;
                      const cur = Math.min(i, Math.max(0, screenshots.length - 1));
                      return Math.min(screenshots.length - 1, cur + 1);
                    })
                  }
                  className="absolute right-3 z-10 p-2 rounded-full bg-black/60 hover:bg-black/80 text-white border border-white/15 cursor-pointer transition-colors"
                  title="下一张 (→)"
                >
                  <ChevronRight className="w-5 h-5" />
                </button>
              )}
            </div>

            {/* Lightbox bottom filmstrip */}
            {isMulti && (
              <div className="px-4 py-2.5 border-t border-[var(--border-subtle)] bg-[var(--bg-card)] overflow-x-auto">
                <div className="mx-auto w-fit flex items-center gap-2">
                  {screenshots.map((shot, idx) => (
                    <button
                      key={idx}
                      type="button"
                      onClick={() => setLightboxIdx(idx)}
                      title={shot.label}
                      className={`w-16 h-10 rounded-md overflow-hidden border transition-all cursor-pointer shrink-0 ${
                        idx === safeLightboxIdx
                          ? "border-[var(--accent)] ring-2 ring-[var(--accent)]/40"
                          : "border-[var(--border-subtle)] opacity-65 hover:opacity-100"
                      }`}
                    >
                      <img
                        src={toSrc(shot)}
                        alt={shot.label}
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </>
  );
});
