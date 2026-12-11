import { useEffect, useRef, useState } from "react";
import {
  ArrowLeft,
  ArrowRight,
  ExternalLink,
  Globe,
  Minus,
  Plus,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from "lucide-react";
import { api, isTauriRuntime } from "../api";
import type { BrowserPageSnapshot } from "../types";

interface Props {
  url: string;
  snapshot: BrowserPageSnapshot | null;
  active: boolean;
  forceNativeNonce?: number;
  obscuredByModal: boolean;
  workspaceDir?: string | null;
  onUrlChange: (url: string) => void;
  onSnapshotChange: (snap: BrowserPageSnapshot | null) => void;
  onSurgicalEdit?: (prompt: string) => void;
}

const QUICK_BOOKMARKS = [
  { label: "GitHub", url: "https://github.com" },
  { label: "Hacker News", url: "https://news.ycombinator.com" },
  { label: "MDN", url: "https://developer.mozilla.org" },
  { label: "百度", url: "https://www.baidu.com" },
] as const;

/** Safe on-demand popup/ad overlay cleaner for cluttered Chinese/marketing sites */
const CLEAN_OVERLAYS_SCRIPT = `(() => {
  try {
    let removed = 0;
    const vw = window.innerWidth || 600;
    const vh = window.innerHeight || 700;
    for (const el of Array.from(document.querySelectorAll('*'))) {
      const st = getComputedStyle(el);
      if (st.position !== 'fixed' && st.position !== 'sticky') continue;
      const z = parseInt(st.zIndex, 10) || 0;
      const r = el.getBoundingClientRect();
      const isBackdrop = r.width >= vw * 0.7 && r.height >= vh * 0.55;
      const isFloatingModal = st.position === 'fixed' && z >= 50 && r.width >= 200 && r.height >= 160 && r.top > 20 && r.bottom < vh - 10;
      const isBottomPromo = st.position === 'fixed' && r.bottom >= vh - 8 && r.height <= 96 && /咨询|客服|下载|App|登录|领取/i.test(el.textContent || '');
      if (isBackdrop || isFloatingModal || isBottomPromo) {
        el.style.setProperty('display', 'none', 'important');
        removed++;
      }
    }
    document.documentElement.style.setProperty('overflow', 'auto', 'important');
    document.body.style.setProperty('overflow', 'auto', 'important');
    return removed;
  } catch (e) { return 0; }
})();`;

/**
 * 右侧原生嵌入式浏览器。
 * 在 macOS Tauri v2 中挂载原生子 WKWebView 并精准对齐容器坐标，
 * 默认 80% 缩放以完美适配侧栏阅读宽度，支持缩放调节、一键去弹窗、外部打开与 AI 精读模式。
 */
export function BrowserStudio({
  url,
  snapshot,
  active,
  forceNativeNonce = 0,
  obscuredByModal,
  workspaceDir = null,
  onUrlChange,
  onSnapshotChange,
  onSurgicalEdit,
}: Props) {
  const [mode, setMode] = useState<"native" | "reader">("native");
  const [loading, setLoading] = useState(false);
  const [deadLocalNotice, setDeadLocalNotice] = useState(false);
  const [draftUrl, setDraftUrl] = useState(url);
  const [reloadTick, setReloadTick] = useState(0);
  const [zoom, setZoom] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem("cr_browser_zoom"));
      if (Number.isFinite(saved) && saved >= 0.5 && saved <= 1.4) return saved;
    } catch {
      // ignore
    }
    return 0.8;
  });
  const [cleanedHint, setCleanedHint] = useState(false);
  const [history, setHistory] = useState<string[]>(() => (url ? [url] : []));
  const [historyIdx, setHistoryIdx] = useState(0);
  const stageRef = useRef<HTMLDivElement>(null);
  const fetchSeqRef = useRef(0);

  useEffect(() => {
    setDraftUrl(url);
    setDeadLocalNotice(false);
    const trimmed = url.trim();
    if (
      !trimmed ||
      !isTauriRuntime() ||
      !/^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
        trimmed
      )
    ) {
      return;
    }
    let activeFlag = true;
    api
      .resolveLocalPreviewUrl(trimmed, workspaceDir)
      .then((resolved) => {
        if (!activeFlag) return;
        if (resolved && resolved !== trimmed) {
          setDraftUrl(resolved);
          onUrlChange(resolved);
          return;
        }
        // Check if the local dev server is actually reachable (e.g. dynamic Vite/Node server after app restart)
        api.browserFetch(trimmed).catch(() => {
          if (activeFlag) setDeadLocalNotice(true);
        });
      })
      .catch(() => {});
    return () => {
      activeFlag = false;
    };
  }, [url, workspaceDir]);

  useEffect(() => {
    try {
      localStorage.setItem("cr_browser_zoom", String(zoom));
    } catch {
      // ignore
    }
    if (isTauriRuntime() && active && mode === "native" && !obscuredByModal) {
      api.browserWebviewSetZoom(zoom).catch(() => {});
    }
  }, [zoom, active, mode, obscuredByModal]);

  const shouldShowNative =
    active &&
    mode === "native" &&
    !obscuredByModal &&
    isTauriRuntime() &&
    Boolean(url.trim());

  const lastForceNativeRef = useRef<number>(forceNativeNonce);
  useEffect(() => {
    if (forceNativeNonce === lastForceNativeRef.current) return;
    lastForceNativeRef.current = forceNativeNonce;
    setMode("native");
    setReloadTick((t) => t + 1);
    if (shouldShowNative && isTauriRuntime() && url.trim()) {
      const el = stageRef.current;
      if (el) {
        const r = el.getBoundingClientRect();
        if (r.width >= 40 && r.height >= 40) {
          api
            .browserWebviewOpen(url, r.left, r.top, r.width, r.height, zoom)
            .catch(() => {});
        }
      }
    }
  }, [forceNativeNonce, shouldShowNative, url, zoom]);

  // Mount / reposition / hide the real macOS WKWebView child
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (!shouldShowNative) {
      api.browserWebviewHide().catch(() => {});
      return;
    }

    let resizeRafId: number | null = null;

    const syncRect = (openIfNeeded: boolean) => {
      const el = stageRef.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      if (r.width < 40 || r.height < 40) return;
      if (openIfNeeded) {
        api
          .browserWebviewOpen(url, r.left, r.top, r.width, r.height, zoom)
          .catch(() => {});
      } else {
        api
          .browserWebviewResize(r.left, r.top, r.width, r.height)
          .catch(() => {});
      }
    };

    const scheduleResize = () => {
      if (resizeRafId !== null) return;
      resizeRafId = requestAnimationFrame(() => {
        resizeRafId = null;
        syncRect(false);
      });
    };

    syncRect(true);
    const ro = new ResizeObserver(scheduleResize);
    if (stageRef.current) ro.observe(stageRef.current);
    const onWinResize = () => scheduleResize();
    window.addEventListener("resize", onWinResize);

    return () => {
      if (resizeRafId !== null) {
        cancelAnimationFrame(resizeRafId);
        resizeRafId = null;
      }
      ro.disconnect();
      window.removeEventListener("resize", onWinResize);
      api.browserWebviewHide().catch(() => {});
    };
  }, [shouldShowNative, url]);

  const buildPreviewSnapshot = (normalized: string): BrowserPageSnapshot => ({
    url: normalized,
    title: normalized.replace(/^https?:\/\//, "").split("/")[0] || normalized,
    status: 200,
    text_excerpt:
      "当前运行在浏览器预览模式（非 Tauri 原生窗口），AI 阅读模式在桌面端运行时会自动抓取正文与全部链接。",
    links: [{ text: "在新标签页中直接打开目标网址", href: normalized }],
  });

  const navigate = async (target?: string, pushHistory = true) => {
    const raw = (target ?? draftUrl).trim();
    if (!raw) return;
    let normalized =
      raw.startsWith("http://") || raw.startsWith("https://")
        ? raw
        : `https://${raw}`;
    if (
      isTauriRuntime() &&
      /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?(?:\/|$)/i.test(
        normalized
      )
    ) {
      try {
        normalized = await api.resolveLocalPreviewUrl(normalized, workspaceDir);
      } catch {
        // Keep original URL on fallback
      }
    }
    const isSameUrl = normalized === url;
    setDraftUrl(normalized);
    onUrlChange(normalized);
    setReloadTick((t) => t + 1);
    if (isTauriRuntime() && mode === "native" && isSameUrl) {
      api.browserWebviewEval("location.reload()").catch(() => {});
    }
    if (pushHistory && history[historyIdx] !== normalized) {
      const nextHist = [...history.slice(0, historyIdx + 1), normalized];
      setHistory(nextHist);
      setHistoryIdx(nextHist.length - 1);
    }

    if (isTauriRuntime()) {
      const seq = ++fetchSeqRef.current;
      setLoading(true);
      try {
        const snap = await api.browserFetch(normalized);
        if (seq === fetchSeqRef.current) {
          onSnapshotChange(snap);
        }
      } catch {
        // 原生 WKWebView 仍可独立渲染动态站点
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    } else if (mode === "reader") {
      onSnapshotChange(buildPreviewSnapshot(normalized));
    }
  };

  const handleBack = () => {
    if (isTauriRuntime()) {
      api.browserWebviewEval("history.back()").catch(() => {});
      return;
    }
    if (historyIdx > 0) {
      const nextIdx = historyIdx - 1;
      setHistoryIdx(nextIdx);
      void navigate(history[nextIdx], false);
    }
  };

  const handleForward = () => {
    if (isTauriRuntime()) {
      api.browserWebviewEval("history.forward()").catch(() => {});
      return;
    }
    if (historyIdx < history.length - 1) {
      const nextIdx = historyIdx + 1;
      setHistoryIdx(nextIdx);
      void navigate(history[nextIdx], false);
    }
  };

  const handleCleanOverlays = () => {
    if (!isTauriRuntime()) return;
    api
      .browserWebviewEval(CLEAN_OVERLAYS_SCRIPT)
      .then(() => {
        setCleanedHint(true);
        setTimeout(() => setCleanedHint(false), 1800);
      })
      .catch(() => {});
  };

  const handleOpenExternal = () => {
    const targetUrl = (url || draftUrl).trim();
    if (!targetUrl) return;
    if (isTauriRuntime()) {
      api.openExternalUrl(targetUrl).catch(() => {});
    } else {
      window.open(targetUrl, "_blank", "noopener,noreferrer");
    }
  };

  const handleSwitchReader = async () => {
    setMode("reader");
    const targetUrl = (url || draftUrl).trim();
    if (!targetUrl) return;
    if (!snapshot || snapshot.url !== targetUrl) {
      if (isTauriRuntime()) {
        const seq = ++fetchSeqRef.current;
        setLoading(true);
        try {
          const snap = await api.browserFetch(targetUrl);
          if (seq === fetchSeqRef.current) {
            onSnapshotChange(snap);
          }
        } catch {
          // ignore
        } finally {
          if (seq === fetchSeqRef.current) {
            setLoading(false);
          }
        }
      } else {
        onSnapshotChange(buildPreviewSnapshot(targetUrl));
      }
    }
  };

  const handleInspectEffect = () => {
    if (!onSurgicalEdit) return;
    const targetUrl = (url || draftUrl).trim();
    if (!targetUrl) return;
    const excerptHint = snapshot?.text_excerpt
      ? `\n\n当前页面正文摘录：\n${snapshot.text_excerpt.slice(0, 800)}`
      : "";
    onSurgicalEdit(
      `请用 browser_open / browser_interact 查看内置浏览器当前打开的网页（${targetUrl}），检查页面内容、信息层次与制作效果，指出视觉或交互可改进之处，并直接优化网页源码。${excerptHint}`
    );
  };

  const handleSummarizePage = () => {
    if (!onSurgicalEdit) return;
    const targetUrl = (url || draftUrl).trim();
    if (!targetUrl) return;
    const titleHint = snapshot?.title ? `（页面标题：${snapshot.title}）` : "";
    onSurgicalEdit(
      `请打开并总结当前网页：${targetUrl}${titleHint}。请提炼核心内容、关键要点和结论。`
    );
  };

  const adjustZoom = (delta: number) => {
    setZoom((z) => {
      const next = Math.round((z + delta) * 100) / 100;
      return Math.max(0.5, Math.min(1.4, next));
    });
  };

  return (
    <div className="h-full flex flex-col">
      {/* Address & Navigation Bar */}
      <div className="flex items-center gap-1.5 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]">
        <button
          onClick={handleBack}
          disabled={!isTauriRuntime() && historyIdx <= 0}
          className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer disabled:opacity-35 shrink-0"
          title="后退"
        >
          <ArrowLeft className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={handleForward}
          disabled={!isTauriRuntime() && historyIdx >= history.length - 1}
          className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer disabled:opacity-35 shrink-0"
          title="前进"
        >
          <ArrowRight className="w-3.5 h-3.5" />
        </button>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            navigate();
          }}
          className="flex-1 flex items-center gap-1 min-w-0"
        >
          <input
            value={draftUrl}
            onChange={(e) => setDraftUrl(e.target.value)}
            placeholder="输入网址或本地服务（如 http://localhost:3000）..."
            className="flex-1 min-w-0 px-2.5 py-1 rounded-lg text-xs bg-[var(--bg-elevated)] border border-[var(--border-subtle)] outline-none focus:border-[var(--accent)]"
          />
          <button
            type="submit"
            className="p-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer shrink-0"
            title="前往 / 刷新"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
            />
          </button>
        </form>

        <div className="flex items-center rounded-lg border border-[var(--border-subtle)] p-0.5 text-[11px] shrink-0">
          <button
            onClick={() => setMode("native")}
            className={`px-2 py-0.5 rounded-md cursor-pointer ${
              mode === "native"
                ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            原生网页
          </button>
          <button
            onClick={() => void handleSwitchReader()}
            className={`px-2 py-0.5 rounded-md cursor-pointer ${
              mode === "reader"
                ? "bg-[var(--bg-subtle)] font-medium text-[var(--text-primary)]"
                : "text-[var(--text-secondary)]"
            }`}
          >
            AI 精读
          </button>
        </div>

        <button
          onClick={handleOpenExternal}
          className="p-1.5 rounded-lg border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer shrink-0"
          title="在系统默认浏览器中打开"
        >
          <ExternalLink className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Bookmarks, Side-Panel Zoom, Popup Cleaner & AI Summarize Strip */}
      <div className="flex items-center justify-between gap-2 px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-[11px]">
        <div className="flex items-center gap-1.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden min-w-0">
          {QUICK_BOOKMARKS.map((bm) => {
            const isCurrent = url.startsWith(bm.url);
            return (
              <button
                key={bm.url}
                onClick={() => navigate(bm.url)}
                className={`px-2 py-0.5 rounded-full border transition-colors whitespace-nowrap cursor-pointer shrink-0 ${
                  isCurrent
                    ? "bg-[var(--accent-soft)] border-[var(--accent)]/40 text-[var(--accent)] font-medium"
                    : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                {bm.label}
              </button>
            );
          })}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          {mode === "native" && (
            <>
              <div
                className="flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-elevated)] text-[10.5px]"
                title="调节侧栏网页缩放比例（默认 80% 适配窄屏阅读）"
              >
                <button
                  type="button"
                  onClick={() => adjustZoom(-0.1)}
                  className="px-1.5 py-0.5 hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="缩小网页"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  onClick={() => setZoom(0.8)}
                  className="px-1 py-0.5 font-code text-[var(--text-primary)] hover:bg-[var(--bg-hover)] cursor-pointer min-w-[34px] text-center"
                  title="重置为 80% 推荐缩放"
                >
                  {Math.round(zoom * 100)}%
                </button>
                <button
                  type="button"
                  onClick={() => adjustZoom(0.1)}
                  className="px-1.5 py-0.5 hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] cursor-pointer"
                  title="放大网页"
                >
                  <Plus className="w-3 h-3" />
                </button>
              </div>

              {isTauriRuntime() && (
                <button
                  type="button"
                  onClick={handleCleanOverlays}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                    cleanedHint
                      ? "bg-emerald-500/12 border-emerald-500/30 text-emerald-700 dark:text-emerald-300"
                      : "bg-[var(--bg-elevated)] border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                  }`}
                  title="一键隐藏广告遮罩、登录弹窗与底部悬浮客服条"
                >
                  <ShieldCheck className="w-3 h-3" />
                  <span>{cleanedHint ? "已净化" : "去弹窗"}</span>
                </button>
              )}
            </>
          )}

          {onSurgicalEdit && (
            <>
              <button
                onClick={handleInspectEffect}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--bg-elevated)] text-[var(--text-primary)] border border-[var(--border-subtle)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)] transition-colors font-medium whitespace-nowrap cursor-pointer"
                title="让 AI 查看当前内置浏览器的网页内容与制作效果，并直接优化网页"
              >
                <Globe className="w-3 h-3 text-sky-500" />
                <span>检查效果</span>
              </button>
              <button
                onClick={handleSummarizePage}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/25 hover:bg-[var(--accent)] hover:text-white transition-colors font-medium whitespace-nowrap cursor-pointer"
                title="让 AI 打开并提炼当前页面核心内容"
              >
                <Sparkles className="w-3 h-3" />
                <span>总结此页</span>
              </button>
            </>
          )}
        </div>
      </div>

      {deadLocalNotice && (
        <div className="flex items-center justify-between gap-2 px-3 py-1.5 bg-amber-500/12 border-b border-amber-500/25 text-[11.5px] text-amber-800 dark:text-amber-300 shrink-0">
          <span className="truncate">
            本地开发服务未运行（应用重启后原后台进程已退出）：<code className="font-code">{url}</code>
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            {onSurgicalEdit && (
              <button
                type="button"
                onClick={() => {
                  setDeadLocalNotice(false);
                  onSurgicalEdit(
                    `本地预览地址 ${url} 在应用重启后服务已停止，请检查工作区并帮我重新启动本地预览服务（或直接用 browser_open 打开对应的本地 HTML 文件），再用 browser_interact(action="inspect") 确认页面正常渲染。`
                  );
                }}
                className="px-2 py-0.5 rounded-md bg-[var(--accent)] text-white text-[11px] font-medium hover:opacity-90 cursor-pointer"
              >
                让 AI 重启预览
              </button>
            )}
            <button
              type="button"
              onClick={() => setDeadLocalNotice(false)}
              className="px-1.5 py-0.5 rounded hover:bg-black/10 text-[11px] cursor-pointer"
            >
              忽略
            </button>
          </div>
        </div>
      )}

      {/* Stage */}
      {mode === "native" ? (
        <div
          ref={stageRef}
          className="flex-1 relative bg-[var(--bg-sidebar)] flex items-center justify-center overflow-hidden"
        >
          {!url.trim() ? (
            <div className="text-center text-xs text-[var(--text-muted)] space-y-2 px-6 max-w-xs">
              <Globe className="w-7 h-7 mx-auto opacity-45" />
              <div className="text-sm font-medium text-[var(--text-secondary)]">
                空白内置浏览器
              </div>
              <div className="leading-relaxed">
                在上方地址栏输入网址、点击快捷书签，或在作品生成后点击「内置浏览器打开」实时预览。
              </div>
            </div>
          ) : isTauriRuntime() ? (
            <div className="text-center text-xs text-[var(--text-muted)] space-y-1.5 px-6">
              <Globe className="w-6 h-6 mx-auto opacity-50" />
              <div>原生 macOS WKWebView 已挂载（{Math.round(zoom * 100)}% 缩放）</div>
              <div className="text-[11px] opacity-75 truncate max-w-sm">
                {url}
              </div>
            </div>
          ) : (
            <iframe
              key={`${url}-${reloadTick}`}
              title="内置浏览器预览"
              src={url}
              style={{
                width: `${100 / zoom}%`,
                height: `${100 / zoom}%`,
                transform: `scale(${zoom})`,
                transformOrigin: "top left",
              }}
              className="border-0 bg-white absolute top-0 left-0"
            />
          )}
        </div>
      ) : (
        <div className="flex-1 overflow-auto p-5 bg-[var(--bg-main)]">
          {snapshot ? (
            <article className="max-w-2xl mx-auto space-y-4">
              <header className="pb-3 border-b border-[var(--border-subtle)] space-y-1">
                <h3 className="font-editorial text-[17px] font-semibold leading-snug text-[var(--text-primary)]">
                  {snapshot.title}
                </h3>
                <div className="flex items-center justify-between gap-2 text-[11px] text-[var(--text-muted)]">
                  <span className="truncate">{snapshot.url}</span>
                  <span className="px-1.5 py-0.5 rounded bg-[var(--bg-subtle)] shrink-0">
                    HTTP {snapshot.status}
                  </span>
                </div>
              </header>
              <div className="text-[13px] leading-[1.72] text-[var(--text-primary)] whitespace-pre-wrap">
                {snapshot.text_excerpt}
              </div>
              {snapshot.links.length > 0 && (
                <section className="pt-3 border-t border-[var(--border-subtle)]">
                  <h4 className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] mb-2">
                    提取到的页面链接（{snapshot.links.length}）
                  </h4>
                  <div className="space-y-1">
                    {snapshot.links.slice(0, 25).map((l, i) => (
                      <button
                        key={i}
                        onClick={() => navigate(l.href)}
                        className="block text-left text-xs text-[var(--accent)] hover:underline truncate max-w-full cursor-pointer"
                      >
                        {l.text} → {l.href}
                      </button>
                    ))}
                  </div>
                </section>
              )}
            </article>
          ) : (
            <p className="text-xs text-[var(--text-secondary)] leading-relaxed">
              请在上方输入任意网址，或让 AI 调用{" "}
              <code className="font-code px-1 py-0.5 rounded bg-[var(--bg-subtle)]">
                browser_open
              </code>{" "}
              打开网页并提取干净正文（零广告、零弹窗）。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
