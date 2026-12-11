import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ArrowUpRight,
  Download,
  Hand,
  MousePointer2,
  Pencil,
  Plus,
  Redo2,
  Save,
  Trash2,
  Undo2,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { saveTextWithDialog } from "../utils/exportHelper";

export interface WbNode {
  id: string;
  type?: "rect" | "sticky" | "pill" | "diamond" | "text";
  x: number;
  y: number;
  w?: number;
  h?: number;
  label: string;
  color?: string;
}

export interface WbEdge {
  from: string;
  to: string;
  label?: string;
}

export interface WbStroke {
  id: string;
  points: [number, number][];
  color: string;
}

export interface WhiteboardData {
  nodes: WbNode[];
  edges: WbEdge[];
  strokes?: WbStroke[];
}

export function buildWhiteboardSvg(data: WhiteboardData): string {
  const esc = (s: string) =>
    s
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  const nodeLookup = new Map(data.nodes.map((n) => [n.id, n]));
  const rects = data.nodes
    .map(
      (n) =>
        `<g transform="translate(${n.x},${n.y})"><rect width="${n.w ?? 190}" height="${n.h ?? 64}" rx="${n.type === "pill" ? 32 : 12}" fill="${n.color || "#fff"}" stroke="#d4d1c7"/><text x="12" y="28" font-size="13" font-family="-apple-system,sans-serif" fill="${n.color === "#D97757" ? "#fff" : "#1f1e1d"}">${esc(n.label)}</text></g>`
    )
    .join("");
  const lines = data.edges
    .map((e) => {
      const a = nodeLookup.get(e.from);
      const b = nodeLookup.get(e.to);
      if (!a || !b) return "";
      const x1 = a.x + (a.w ?? 190) / 2;
      const y1 = a.y + (a.h ?? 64) / 2;
      const x2 = b.x + (b.w ?? 190) / 2;
      const y2 = b.y + (b.h ?? 64) / 2;
      const label = e.label
        ? `<text x="${(x1 + x2) / 2}" y="${(y1 + y2) / 2 - 7}" font-size="11" text-anchor="middle" fill="#6B6A65">${esc(e.label)}</text>`
        : "";
      return `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#93918A" stroke-width="2" marker-end="url(#wb-arrow)"/>${label}`;
    })
    .join("");
  const paths = (data.strokes ?? [])
    .map((st) => {
      const d = st.points
        .map((p, i) => `${i === 0 ? "M" : "L"}${p[0]},${p[1]}`)
        .join(" ");
      return `<path d="${d}" fill="none" stroke="${st.color}" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/>`;
    })
    .join("");
  const defs = `<defs><marker id="wb-arrow" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto"><path d="M0,0 L8,3 L0,6 Z" fill="#93918A"/></marker></defs>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800" style="background:#FAF9F5">${defs}${lines}${paths}${rects}</svg>`;
}

interface Props {
  data: WhiteboardData;
  onChange: (next: WhiteboardData) => void;
  onSave: () => void;
}

const SWATCHES = [
  "#FFFFFF",
  "#D97757",
  "#FEF3C7",
  "#DCFCE7",
  "#DBEAFE",
  "#F3E8FF",
  "#F4F3EE",
];

type ToolMode = "select" | "pan" | "connect" | "pen";

export function WhiteboardStudio({ data, onChange, onSave }: Props) {
  const [tool, setTool] = useState<ToolMode>("select");
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [connectFrom, setConnectFrom] = useState<string | null>(null);

  const [draggingNode, setDraggingNode] = useState<{
    id: string;
    ox: number;
    oy: number;
    x: number;
    y: number;
    moved: boolean;
  } | null>(null);
  const [panning, setPanning] = useState<{ sx: number; sy: number } | null>(
    null
  );
  const [drawingStroke, setDrawingStroke] = useState<WbStroke | null>(null);

  const [undoStack, setUndoStack] = useState<WhiteboardData[]>([]);
  const [redoStack, setRedoStack] = useState<WhiteboardData[]>([]);

  const nodeMap = useMemo(
    () => new Map(data.nodes.map((n) => [n.id, n])),
    [data.nodes]
  );

  const commit = useCallback(
    (next: WhiteboardData) => {
      setUndoStack((prev) => [...prev.slice(-29), data]);
      setRedoStack([]);
      onChange(next);
    },
    [data, onChange]
  );

  const undo = useCallback(() => {
    if (undoStack.length === 0) return;
    const prev = undoStack[undoStack.length - 1];
    setUndoStack((s) => s.slice(0, -1));
    setRedoStack((r) => [...r, data]);
    onChange(prev);
  }, [undoStack, data, onChange]);

  const redo = useCallback(() => {
    if (redoStack.length === 0) return;
    const next = redoStack[redoStack.length - 1];
    setRedoStack((r) => r.slice(0, -1));
    setUndoStack((u) => [...u, data]);
    onChange(next);
  }, [redoStack, data, onChange]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "z") {
        if (
          document.activeElement?.tagName === "TEXTAREA" ||
          document.activeElement?.tagName === "INPUT"
        ) {
          return;
        }
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      }
      if (e.key === "Escape") {
        setConnectFrom(null);
        setSelectedId(null);
      }
      if (
        (e.key === "Delete" || e.key === "Backspace") &&
        selectedId &&
        document.activeElement?.tagName !== "TEXTAREA" &&
        document.activeElement?.tagName !== "INPUT"
      ) {
        commit({
          ...data,
          nodes: data.nodes.filter((n) => n.id !== selectedId),
          edges: data.edges.filter(
            (ed) => ed.from !== selectedId && ed.to !== selectedId
          ),
        });
        setSelectedId(null);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commit, data, redo, selectedId, undo]);

  const addNode = (kind: WbNode["type"]) => {
    const idx = data.nodes.length;
    const color =
      kind === "sticky" ? "#FEF3C7" : kind === "pill" ? "#D97757" : "#FFFFFF";
    const node: WbNode = {
      id: `n-${Date.now()}`,
      type: kind,
      x: (100 - pan.x) / zoom + (idx % 4) * 45,
      y: (100 - pan.y) / zoom + (idx % 4) * 35,
      w: kind === "diamond" ? 130 : 195,
      h: kind === "sticky" ? 90 : kind === "diamond" ? 90 : 66,
      label:
        kind === "sticky"
          ? "便签笔记"
          : kind === "pill"
          ? "起点 / 终点"
          : kind === "diamond"
          ? "条件判断"
          : "矩形卡片",
      color,
    };
    commit({ ...data, nodes: [...data.nodes, node] });
    setSelectedId(node.id);
    setTool("select");
  };

  const exportSvg = () => {
    const svg = buildWhiteboardSvg(data);
    void saveTextWithDialog({
      suggestedName: "whiteboard",
      extension: "svg",
      filterLabel: "SVG 矢量图 (.svg)",
      content: svg,
      mime: "image/svg+xml;charset=utf-8",
    });
  };

  const selectedNode = selectedId ? nodeMap.get(selectedId) ?? null : null;
  const strokes = data.strokes ?? [];

  return (
    <div className="h-full flex flex-col">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 border-b border-[var(--border-subtle)] bg-[var(--bg-main)]">
        <div className="flex items-center gap-1">
          {(
            [
              { id: "select", icon: MousePointer2, title: "选择与拖拽" },
              { id: "pan", icon: Hand, title: "拖动画布" },
              { id: "connect", icon: ArrowUpRight, title: "连线" },
              { id: "pen", icon: Pencil, title: "画笔" },
            ] as const
          ).map((t) => {
            const Icon = t.icon;
            return (
              <button
                key={t.id}
                onClick={() => {
                  setTool(t.id);
                  setConnectFrom(null);
                }}
                title={t.title}
                className={`p-1.5 rounded-md cursor-pointer ${
                  tool === t.id
                    ? "bg-[var(--accent)] text-white"
                    : "text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
              </button>
            );
          })}

          <span className="w-px h-4 bg-[var(--border-subtle)] mx-1" />

          <button
            onClick={() => addNode("rect")}
            title="新建矩形卡片"
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-[var(--bg-elevated)] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] cursor-pointer"
          >
            <Plus className="w-3 h-3" /> 矩形卡片
          </button>
          <button
            onClick={() => addNode("sticky")}
            title="新建便签"
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-amber-100/80 text-amber-950 border border-amber-300/60 hover:bg-amber-100 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> 便签
          </button>
          <button
            onClick={() => addNode("pill")}
            title="新建胶囊节点"
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] bg-[var(--accent-soft)] text-[var(--accent)] border border-[var(--accent)]/30 cursor-pointer"
          >
            <Plus className="w-3 h-3" /> 胶囊
          </button>
        </div>

        <div className="flex items-center gap-1">
          <button
            onClick={undo}
            disabled={undoStack.length === 0}
            className="p-1.5 rounded-md disabled:opacity-30 hover:bg-[var(--bg-hover)] cursor-pointer"
            title="撤销 (Cmd+Z)"
          >
            <Undo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={redo}
            disabled={redoStack.length === 0}
            className="p-1.5 rounded-md disabled:opacity-30 hover:bg-[var(--bg-hover)] cursor-pointer"
            title="重做 (Cmd+Shift+Z)"
          >
            <Redo2 className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() =>
              setZoom((z) => Math.max(0.4, +(z - 0.15).toFixed(2)))
            }
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
            title="缩小画布"
          >
            <ZoomOut className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={() => {
              setZoom(1);
              setPan({ x: 0, y: 0 });
            }}
            className="px-1.5 text-[11px] font-code text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="重置缩放与视角"
          >
            {Math.round(zoom * 100)}%
          </button>
          <button
            onClick={() => setZoom((z) => Math.min(2, +(z + 0.15).toFixed(2)))}
            className="p-1.5 rounded-md hover:bg-[var(--bg-hover)] cursor-pointer"
            title="放大画布"
          >
            <ZoomIn className="w-3.5 h-3.5" />
          </button>
          <button
            onClick={exportSvg}
            className="flex items-center gap-1 px-2 py-1 rounded-md text-[11px] border border-[var(--border-subtle)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] cursor-pointer"
            title="导出 SVG"
          >
            <Download className="w-3.5 h-3.5" />
            <span>导出 SVG</span>
          </button>
          <button
            onClick={onSave}
            className="flex items-center gap-1 px-2.5 py-1 rounded-md text-xs bg-[var(--accent)] text-white hover:bg-[var(--accent-hover)] cursor-pointer"
          >
            <Save className="w-3.5 h-3.5" /> 保存
          </button>
        </div>
      </div>

      {/* Selected Node Inspector / Connect Hint */}
      {(selectedNode || tool === "connect") && (
        <div className="flex items-center justify-between px-3 py-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sidebar)] text-xs">
          {tool === "connect" ? (
            <span className="text-[var(--accent)]">
              {connectFrom
                ? "请点击目标节点以创建连线..."
                : "请先点击起始节点以开始连线"}
            </span>
          ) : (
            selectedNode && (
              <div className="flex items-center gap-2">
                <span className="text-[var(--text-secondary)]">节点颜色：</span>
                {SWATCHES.map((c) => (
                  <button
                    key={c}
                    onClick={() =>
                      commit({
                        ...data,
                        nodes: data.nodes.map((n) =>
                          n.id === selectedNode.id ? { ...n, color: c } : n
                        ),
                      })
                    }
                    style={{ background: c }}
                    title={`切换颜色 ${c}`}
                    className={`w-4 h-4 rounded-full border cursor-pointer ${
                      selectedNode.color === c
                        ? "border-[var(--accent)] scale-110"
                        : "border-black/20"
                    }`}
                  />
                ))}
                <button
                  onClick={() => {
                    commit({
                      ...data,
                      nodes: data.nodes.filter((n) => n.id !== selectedNode.id),
                      edges: data.edges.filter(
                        (e) =>
                          e.from !== selectedNode.id && e.to !== selectedNode.id
                      ),
                    });
                    setSelectedId(null);
                  }}
                  className="ml-2 flex items-center gap-1 text-red-500 hover:underline cursor-pointer"
                >
                  <Trash2 className="w-3 h-3" /> 删除节点
                </button>
              </div>
            )
          )}
        </div>
      )}

      {/* Infinite Canvas */}
      <div
        className={`flex-1 relative overflow-hidden select-none ${
          tool === "pan"
            ? "cursor-grab active:cursor-grabbing"
            : tool === "pen"
            ? "cursor-crosshair"
            : "cursor-default"
        }`}
        style={{
          backgroundImage:
            "radial-gradient(var(--border-strong) 1px, transparent 1px)",
          backgroundSize: `${20 * zoom}px ${20 * zoom}px`,
          backgroundPosition: `${pan.x}px ${pan.y}px`,
        }}
        onWheel={(e) => {
          if (e.ctrlKey || e.metaKey) {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.08 : -0.08;
            setZoom((z) =>
              Math.max(0.4, Math.min(2, +(z + delta).toFixed(2)))
            );
          } else {
            setPan((p) => ({ x: p.x - e.deltaX, y: p.y - e.deltaY }));
          }
        }}
        onMouseDown={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (tool === "pan" || e.button === 1) {
            setPanning({ sx: e.clientX - pan.x, sy: e.clientY - pan.y });
            return;
          }
          if (tool === "pen") {
            const x = (e.clientX - rect.left - pan.x) / zoom;
            const y = (e.clientY - rect.top - pan.y) / zoom;
            setDrawingStroke({
              id: `st-${Date.now()}`,
              points: [[x, y]],
              color: "#D97757",
            });
            return;
          }
          if (e.target === e.currentTarget) {
            setSelectedId(null);
          }
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          if (panning) {
            setPan({ x: e.clientX - panning.sx, y: e.clientY - panning.sy });
            return;
          }
          if (drawingStroke) {
            const x = (e.clientX - rect.left - pan.x) / zoom;
            const y = (e.clientY - rect.top - pan.y) / zoom;
            setDrawingStroke({
              ...drawingStroke,
              points: [...drawingStroke.points, [x, y]],
            });
            return;
          }
          if (draggingNode) {
            const nx = (e.clientX - rect.left - pan.x) / zoom - draggingNode.ox;
            const ny = (e.clientY - rect.top - pan.y) / zoom - draggingNode.oy;
            setDraggingNode((prev) =>
              prev ? { ...prev, x: nx, y: ny, moved: true } : null
            );
          }
        }}
        onMouseUp={() => {
          setPanning(null);
          if (draggingNode) {
            if (draggingNode.moved) {
              const { id, x, y } = draggingNode;
              commit({
                ...data,
                nodes: data.nodes.map((n) =>
                  n.id === id ? { ...n, x, y } : n
                ),
              });
            }
            setDraggingNode(null);
          }
          if (drawingStroke) {
            commit({ ...data, strokes: [...strokes, drawingStroke] });
            setDrawingStroke(null);
          }
        }}
      >
        <div
          style={{
            transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`,
            transformOrigin: "0 0",
          }}
          className="absolute inset-0"
        >
          {/* Edges & Freehand Strokes SVG Layer */}
          <svg className="absolute inset-0 w-[3000px] h-[3000px] pointer-events-none overflow-visible">
            <defs>
              <marker
                id="wb-arrow-pro"
                markerWidth="8"
                markerHeight="8"
                refX="7"
                refY="3"
                orient="auto"
              >
                <path d="M0,0 L8,3 L0,6 Z" fill="#93918A" />
              </marker>
            </defs>
            {data.edges.map((edge, idx) => {
              const a = nodeMap.get(edge.from);
              const b = nodeMap.get(edge.to);
              if (!a || !b) return null;
              const ax = draggingNode?.id === a.id ? draggingNode.x : a.x;
              const ay = draggingNode?.id === a.id ? draggingNode.y : a.y;
              const bx = draggingNode?.id === b.id ? draggingNode.x : b.x;
              const by = draggingNode?.id === b.id ? draggingNode.y : b.y;
              const x1 = ax + (a.w ?? 190) / 2;
              const y1 = ay + (a.h ?? 64) / 2;
              const x2 = bx + (b.w ?? 190) / 2;
              const y2 = by + (b.h ?? 64) / 2;
              return (
                <g key={idx}>
                  <line
                    x1={x1}
                    y1={y1}
                    x2={x2}
                    y2={y2}
                    stroke="#93918A"
                    strokeWidth="2"
                    markerEnd="url(#wb-arrow-pro)"
                  />
                  {edge.label && (
                    <text
                      x={(x1 + x2) / 2}
                      y={(y1 + y2) / 2 - 7}
                      fontSize="11"
                      textAnchor="middle"
                      fill="#6B6A65"
                    >
                      {edge.label}
                    </text>
                  )}
                </g>
              );
            })}
            {[...strokes, ...(drawingStroke ? [drawingStroke] : [])].map(
              (st) => {
                const d = st.points
                  .map((p, i) => `${i === 0 ? "M" : "L"}${p[0]},${p[1]}`)
                  .join(" ");
                return (
                  <path
                    key={st.id}
                    d={d}
                    fill="none"
                    stroke={st.color}
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                );
              }
            )}
          </svg>

          {/* Interactive Nodes */}
          {data.nodes.map((node) => {
            const isAccent = node.color === "#D97757";
            const isSelected = selectedId === node.id || connectFrom === node.id;
            const isDragged = draggingNode?.id === node.id;
            const nodeX = isDragged ? draggingNode.x : node.x;
            const nodeY = isDragged ? draggingNode.y : node.y;
            return (
              <div
                key={node.id}
                onMouseDown={(e) => {
                  e.stopPropagation();
                  if (tool === "connect") {
                    if (!connectFrom) {
                      setConnectFrom(node.id);
                    } else if (connectFrom !== node.id) {
                      commit({
                        ...data,
                        edges: [
                          ...data.edges,
                          { from: connectFrom, to: node.id },
                        ],
                      });
                      setConnectFrom(null);
                    }
                    return;
                  }
                  setSelectedId(node.id);
                  const parentRect =
                    e.currentTarget.parentElement!.parentElement!.getBoundingClientRect();
                  const pointerX = (e.clientX - parentRect.left - pan.x) / zoom;
                  const pointerY = (e.clientY - parentRect.top - pan.y) / zoom;
                  setDraggingNode({
                    id: node.id,
                    ox: pointerX - node.x,
                    oy: pointerY - node.y,
                    x: node.x,
                    y: node.y,
                    moved: false,
                  });
                }}
                style={{
                  left: nodeX,
                  top: nodeY,
                  width: node.w ?? 195,
                  minHeight: node.h ?? 64,
                  background: node.color || "#FFFFFF",
                }}
                className={`absolute p-2.5 shadow-sm transition-shadow cursor-grab active:cursor-grabbing ${
                  node.type === "pill"
                    ? "rounded-full text-center"
                    : "rounded-xl"
                } ${
                  isSelected
                    ? "ring-2 ring-[var(--accent)] border border-[var(--accent)]"
                    : "border border-black/10"
                }`}
              >
                <textarea
                  value={node.label}
                  onMouseDown={(e) => e.stopPropagation()}
                  onChange={(e) => {
                    const v = e.target.value;
                    onChange({
                      ...data,
                      nodes: data.nodes.map((n) =>
                        n.id === node.id ? { ...n, label: v } : n
                      ),
                    });
                  }}
                  rows={2}
                  className={`w-full bg-transparent resize-none outline-none text-xs font-medium leading-snug ${
                    isAccent ? "text-white text-center" : "text-[#1F1E1D]"
                  }`}
                />
              </div>
            );
          })}
        </div>
        {data.nodes.length === 0 && (data.strokes?.length ?? 0) === 0 && (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center p-6">
            <div className="text-center space-y-1.5 max-w-xs">
              <div className="text-sm font-medium text-[var(--text-secondary)]">
                空白协作白板
              </div>
              <div className="text-xs text-[var(--text-muted)] leading-relaxed">
                点击上方工具添加卡片、便签或自由画笔，也可以直接让 AI 为当前对话绘制架构图
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
