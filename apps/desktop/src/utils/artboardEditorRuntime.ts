/**
 * Lightweight, zero-dependency in-artboard DOM editor runtime injected ONLY
 * into live interactive DesignStudio iframes (never included in PNG/HTML exports).
 *
 * Capabilities when activated by parent via postMessage:
 * - Hover outline + tag/dimension HUD badge
 * - Click to select any leaf or container element inside the artboard
 * - Double-click any text element for inline contentEditable editing (with stray control-char guard)
 * - Pointer drag to smoothly reposition any element (stored cleanly via CSS translate/scale)
 * - Arrow-key nudging, style patching (fontSize, color, backgroundColor, fontWeight, textAlign,
 *   opacity, borderRadius, scale, resetPos), duplicate, delete, image src swap
 * - Clean HTML serialization back to parent (strips all editor markers & injected nodes)
 */

export interface SelectedArtboardElementInfo {
  artboardId: string;
  elId: string;
  tagName: string;
  isImage: boolean;
  imageSrc?: string;
  textPreview: string;
  selector: string;
  outerHtmlSnippet: string;
  width: number;
  height: number;
  fontSizePx: number;
  fontWeight: string;
  textAlign: string;
  colorHex: string;
  bgColorHex: string;
  opacity: number;
  borderRadiusPx: number;
  translateX: number;
  translateY: number;
  scale: number;
}

export type ElementStylePatch = Partial<{
  fontSizePx: number;
  fontWeight: string;
  textAlign: string;
  color: string;
  backgroundColor: string;
  opacity: number;
  borderRadiusPx: number;
  scale: number;
  dx: number;
  dy: number;
  resetTransform: boolean;
  imageSrc: string;
}>;

export function buildArtboardEditorScript(artboardId: string): string {
  const safeId = JSON.stringify(artboardId);
  return `
<style data-orrery-editor-internal="1">
  [data-orrery-hover="1"] {
    outline: 2px dashed #7C5CFC !important;
    outline-offset: 2px !important;
    cursor: move !important;
  }
  [data-orrery-selected="1"] {
    outline: 3px solid #7C5CFC !important;
    outline-offset: 2px !important;
    cursor: move !important;
  }
  [data-orrery-editing="1"] {
    outline: 3px solid #D97757 !important;
    outline-offset: 3px !important;
    cursor: text !important;
    user-select: text !important;
    -webkit-user-select: text !important;
  }
  #__orrery_el_hud {
    position: fixed;
    z-index: 2147483647;
    pointer-events: none;
    padding: 4px 10px;
    border-radius: 8px;
    background: #7C5CFC;
    color: #fff;
    font: 600 18px/1.2 -apple-system, "PingFang SC", sans-serif;
    white-space: nowrap;
    box-shadow: 0 6px 18px rgba(0,0,0,0.22);
    display: none;
  }
</style>
<script data-orrery-editor-internal="1">
(function() {
  var ARTBOARD_ID = ${safeId};
  var active = false;
  var selectedEl = null;
  var hoveredEl = null;
  var editingEl = null;
  var dragState = null;
  var elSeq = 1;
  var hud = null;
  var STRAY_RE = /[\\u0000-\\u0008\\u000B\\u000C\\u000E-\\u001F\\u007F\\uF700-\\uF8FF]/g;

  function ensureHud() {
    if (!hud) {
      hud = document.createElement("div");
      hud.id = "__orrery_el_hud";
      hud.setAttribute("data-orrery-editor-internal", "1");
      document.documentElement.appendChild(hud);
    }
    return hud;
  }

  function rgbToHex(rgb) {
    if (!rgb || rgb === "transparent" || rgb === "rgba(0, 0, 0, 0)") return "";
    var m = rgb.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)/i);
    if (!m) return rgb.startsWith("#") ? rgb : "";
    var r = parseInt(m[1], 10).toString(16).padStart(2, "0");
    var g = parseInt(m[2], 10).toString(16).padStart(2, "0");
    var b = parseInt(m[3], 10).toString(16).padStart(2, "0");
    return "#" + r + g + b;
  }

  function ensureElId(el) {
    var id = el.getAttribute("data-orrery-el");
    if (!id) {
      id = "el-" + Date.now().toString(36) + "-" + (elSeq++);
      el.setAttribute("data-orrery-el", id);
    }
    return id;
  }

  function isSelectable(el) {
    if (!el || el.nodeType !== 1) return false;
    if (el === document.documentElement || el === document.body) return false;
    if (el.hasAttribute("data-orrery-editor-internal")) return false;
    var tag = el.tagName;
    if (tag === "STYLE" || tag === "SCRIPT" || tag === "LINK" || tag === "META" || tag === "HEAD") return false;
    // Avoid selecting the single full-bleed root canvas wrapper unless nothing else matches
    if (el.parentElement === document.body && el.children.length > 0) {
      var rect = el.getBoundingClientRect();
      if (rect.width >= window.innerWidth * 0.96 && rect.height >= window.innerHeight * 0.96) {
        return false;
      }
    }
    return true;
  }

  function resolveTarget(raw) {
    var el = raw;
    while (el && el.nodeType !== 1) el = el.parentElement;
    // Walk up out of inline SVG primitives to the <svg> container
    while (el && el instanceof SVGElement && el.tagName.toLowerCase() !== "svg") {
      el = el.parentElement;
    }
    if (el && isSelectable(el)) return el;
    return null;
  }

  function readTransformVars(el) {
    var tx = parseFloat(el.getAttribute("data-orrery-tx") || "0") || 0;
    var ty = parseFloat(el.getAttribute("data-orrery-ty") || "0") || 0;
    var sc = parseFloat(el.getAttribute("data-orrery-sc") || "1") || 1;
    return { tx: tx, ty: ty, sc: sc };
  }

  function applyTransformVars(el, tx, ty, sc) {
    el.setAttribute("data-orrery-tx", String(Math.round(tx)));
    el.setAttribute("data-orrery-ty", String(Math.round(ty)));
    el.setAttribute("data-orrery-sc", String(Number(sc.toFixed(2))));
    if (Math.round(tx) === 0 && Math.round(ty) === 0 && Math.abs(sc - 1) < 0.005) {
      el.style.transform = "";
      el.removeAttribute("data-orrery-tx");
      el.removeAttribute("data-orrery-ty");
      el.removeAttribute("data-orrery-sc");
    } else {
      el.style.transform = "translate(" + Math.round(tx) + "px, " + Math.round(ty) + "px)" + (Math.abs(sc - 1) >= 0.005 ? " scale(" + Number(sc.toFixed(2)) + ")" : "");
    }
  }

  function buildSelector(el) {
    var parts = [];
    var cur = el;
    var depth = 0;
    while (cur && cur !== document.body && depth < 4) {
      var tag = cur.tagName.toLowerCase();
      var idx = 1;
      var sib = cur.previousElementSibling;
      while (sib) {
        if (sib.tagName === cur.tagName) idx++;
        sib = sib.previousElementSibling;
      }
      parts.unshift(tag + ":nth-of-type(" + idx + ")");
      cur = cur.parentElement;
      depth++;
    }
    return parts.join(" > ");
  }

  function positionHud(el) {
    var h = ensureHud();
    if (!el || !active) {
      h.style.display = "none";
      return;
    }
    var r = el.getBoundingClientRect();
    h.textContent = el.tagName.toLowerCase() + " · " + Math.round(r.width) + "×" + Math.round(r.height);
    h.style.display = "block";
    var top = Math.max(8, r.top - 34);
    var left = Math.max(8, Math.min(window.innerWidth - 180, r.left));
    h.style.top = top + "px";
    h.style.left = left + "px";
  }

  function serializeCleanBodyHtml() {
    var clone = document.body.cloneNode(true);
    var internals = clone.querySelectorAll("[data-orrery-editor-internal]");
    for (var i = 0; i < internals.length; i++) internals[i].remove();
    var all = clone.querySelectorAll("*");
    for (var j = 0; j < all.length; j++) {
      var node = all[j];
      node.removeAttribute("data-orrery-hover");
      node.removeAttribute("data-orrery-selected");
      node.removeAttribute("data-orrery-editing");
      node.removeAttribute("contenteditable");
    }
    return clone.innerHTML;
  }

  function emitHtmlCommit() {
    window.parent.postMessage({
      type: "orrery-design-html-changed",
      artboardId: ARTBOARD_ID,
      html: serializeCleanBodyHtml()
    }, "*");
  }

  function emitSelection(el) {
    if (!el) {
      window.parent.postMessage({
        type: "orrery-design-el-selected",
        artboardId: ARTBOARD_ID,
        info: null
      }, "*");
      return;
    }
    var cs = window.getComputedStyle(el);
    var r = el.getBoundingClientRect();
    var tv = readTransformVars(el);
    var clone = el.cloneNode(true);
    clone.removeAttribute("data-orrery-hover");
    clone.removeAttribute("data-orrery-selected");
    clone.removeAttribute("data-orrery-editing");
    clone.removeAttribute("contenteditable");
    var snippet = clone.outerHTML || "";
    if (snippet.length > 500) snippet = snippet.slice(0, 500) + "...";

    window.parent.postMessage({
      type: "orrery-design-el-selected",
      artboardId: ARTBOARD_ID,
      info: {
        artboardId: ARTBOARD_ID,
        elId: ensureElId(el),
        tagName: el.tagName.toLowerCase(),
        isImage: el.tagName === "IMG",
        imageSrc: el.tagName === "IMG" ? (el.getAttribute("src") || "") : undefined,
        textPreview: (el.innerText || el.textContent || "").trim().replace(/\\s+/g, " ").slice(0, 80),
        selector: buildSelector(el),
        outerHtmlSnippet: snippet,
        width: Math.round(r.width),
        height: Math.round(r.height),
        fontSizePx: Math.round(parseFloat(cs.fontSize) || 24),
        fontWeight: cs.fontWeight || "400",
        textAlign: cs.textAlign || "left",
        colorHex: rgbToHex(cs.color) || "#ffffff",
        bgColorHex: rgbToHex(cs.backgroundColor) || "",
        opacity: Number((parseFloat(cs.opacity) || 1).toFixed(2)),
        borderRadiusPx: Math.round(parseFloat(cs.borderRadius) || 0),
        translateX: tv.tx,
        translateY: tv.ty,
        scale: tv.sc
      }
    }, "*");
  }

  function clearHover() {
    if (hoveredEl) {
      hoveredEl.removeAttribute("data-orrery-hover");
      hoveredEl = null;
    }
  }

  function finishEditing(commit) {
    if (!editingEl) return;
    var el = editingEl;
    editingEl = null;
    el.removeAttribute("contenteditable");
    el.removeAttribute("data-orrery-editing");
    // Strip any stray macOS control chars before committing
    var walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    var n;
    while ((n = walker.nextNode())) {
      if (n.nodeValue && STRAY_RE.test(n.nodeValue)) {
        STRAY_RE.lastIndex = 0;
        n.nodeValue = n.nodeValue.replace(STRAY_RE, "");
      }
    }
    if (commit) {
      emitHtmlCommit();
      emitSelection(selectedEl);
    }
  }

  function selectElement(el) {
    if (editingEl && editingEl !== el) finishEditing(true);
    if (selectedEl && selectedEl !== el) {
      selectedEl.removeAttribute("data-orrery-selected");
    }
    selectedEl = el;
    if (selectedEl) {
      ensureElId(selectedEl);
      selectedEl.setAttribute("data-orrery-selected", "1");
      positionHud(selectedEl);
      emitSelection(selectedEl);
    } else {
      positionHud(null);
      emitSelection(null);
    }
  }

  function startInlineTextEdit(el) {
    if (!el || el.tagName === "IMG" || el.tagName === "SVG") return;
    selectElement(el);
    editingEl = el;
    el.setAttribute("data-orrery-editing", "1");
    el.setAttribute("contenteditable", "true");
    el.focus();
  }

  document.addEventListener("mousemove", function(e) {
    if (!active || dragState || editingEl) return;
    var target = resolveTarget(e.target);
    if (target !== hoveredEl) {
      clearHover();
      if (target && target !== selectedEl) {
        hoveredEl = target;
        hoveredEl.setAttribute("data-orrery-hover", "1");
      }
    }
    positionHud(selectedEl || hoveredEl);
  }, true);

  document.addEventListener("mouseleave", function() {
    clearHover();
    if (!selectedEl) positionHud(null);
  });

  document.addEventListener("mousedown", function(e) {
    if (!active || e.button !== 0) return;
    if (editingEl && editingEl.contains(e.target)) {
      return; // allow cursor selection inside contentEditable
    }
    var target = resolveTarget(e.target);
    if (!target) {
      selectElement(null);
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    clearHover();
    selectElement(target);
    var tv = readTransformVars(target);
    dragState = {
      el: target,
      startX: e.clientX,
      startY: e.clientY,
      origTx: tv.tx,
      origTy: tv.ty,
      sc: tv.sc,
      moved: false
    };
  }, true);

  window.addEventListener("mousemove", function(e) {
    if (!dragState) return;
    var dx = e.clientX - dragState.startX;
    var dy = e.clientY - dragState.startY;
    if (!dragState.moved && Math.hypot(dx, dy) < 3) return;
    dragState.moved = true;
    applyTransformVars(dragState.el, dragState.origTx + dx, dragState.origTy + dy, dragState.sc);
    positionHud(dragState.el);
  }, true);

  window.addEventListener("mouseup", function() {
    if (!dragState) return;
    var finished = dragState;
    dragState = null;
    if (finished.moved) {
      emitHtmlCommit();
      emitSelection(finished.el);
    }
  }, true);

  document.addEventListener("dblclick", function(e) {
    if (!active) return;
    var target = resolveTarget(e.target);
    if (!target) return;
    e.preventDefault();
    e.stopPropagation();
    startInlineTextEdit(target);
  }, true);

  document.addEventListener("beforeinput", function(e) {
    if (e.data && STRAY_RE.test(e.data)) {
      STRAY_RE.lastIndex = 0;
      if (e.data.replace(STRAY_RE, "").length === 0 && e.cancelable) {
        e.preventDefault();
      }
    }
  }, true);

  document.addEventListener("keydown", function(e) {
    if (!active) return;
    if (editingEl) {
      if (e.key === "Escape") {
        e.preventDefault();
        finishEditing(true);
      }
      return;
    }
    if (e.key === "Escape") {
      selectElement(null);
      window.parent.postMessage({ type: "orrery-design-exit-edit", artboardId: ARTBOARD_ID }, "*");
      return;
    }
    if (!selectedEl) return;
    if (e.key === "Backspace" || e.key === "Delete") {
      e.preventDefault();
      var toRemove = selectedEl;
      selectElement(null);
      toRemove.remove();
      emitHtmlCommit();
      return;
    }
    var step = e.shiftKey ? 16 : 4;
    if (e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "ArrowDown") {
      e.preventDefault();
      var tv = readTransformVars(selectedEl);
      var nx = tv.tx + (e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0);
      var ny = tv.ty + (e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0);
      applyTransformVars(selectedEl, nx, ny, tv.sc);
      positionHud(selectedEl);
      emitHtmlCommit();
      emitSelection(selectedEl);
    }
  }, true);

  document.addEventListener("blur", function(e) {
    if (editingEl && e.target === editingEl) {
      finishEditing(true);
    }
  }, true);

  window.addEventListener("message", function(e) {
    var msg = e.data;
    if (!msg || typeof msg !== "object") return;
    if (msg.type === "orrery-design-edit-mode" && msg.artboardId === ARTBOARD_ID) {
      active = Boolean(msg.active);
      if (!active) {
        finishEditing(true);
        clearHover();
        selectElement(null);
      }
      return;
    }
    if (!selectedEl || msg.artboardId !== ARTBOARD_ID) return;

    if (msg.type === "orrery-design-start-text-edit") {
      startInlineTextEdit(selectedEl);
      return;
    }
    if (msg.type === "orrery-design-delete-el") {
      var target = selectedEl;
      selectElement(null);
      target.remove();
      emitHtmlCommit();
      return;
    }
    if (msg.type === "orrery-design-duplicate-el") {
      var dup = selectedEl.cloneNode(true);
      dup.removeAttribute("data-orrery-el");
      dup.removeAttribute("data-orrery-selected");
      dup.removeAttribute("data-orrery-hover");
      var tv = readTransformVars(selectedEl);
      applyTransformVars(dup, tv.tx + 24, tv.ty + 24, tv.sc);
      if (selectedEl.parentElement) {
        selectedEl.parentElement.insertBefore(dup, selectedEl.nextSibling);
        selectElement(dup);
        emitHtmlCommit();
      }
      return;
    }
    if (msg.type === "orrery-design-patch-el" && msg.patch) {
      var p = msg.patch;
      if (typeof p.fontSizePx === "number") selectedEl.style.fontSize = p.fontSizePx + "px";
      if (typeof p.fontWeight === "string") selectedEl.style.fontWeight = p.fontWeight;
      if (typeof p.textAlign === "string") selectedEl.style.textAlign = p.textAlign;
      if (typeof p.color === "string") selectedEl.style.color = p.color;
      if (typeof p.backgroundColor === "string") selectedEl.style.backgroundColor = p.backgroundColor;
      if (typeof p.opacity === "number") selectedEl.style.opacity = String(p.opacity);
      if (typeof p.borderRadiusPx === "number") selectedEl.style.borderRadius = p.borderRadiusPx + "px";
      if (typeof p.imageSrc === "string" && selectedEl.tagName === "IMG") {
        selectedEl.setAttribute("src", p.imageSrc);
      }
      if (p.resetTransform) {
        applyTransformVars(selectedEl, 0, 0, 1);
      } else if (typeof p.scale === "number" || typeof p.dx === "number" || typeof p.dy === "number") {
        var cur = readTransformVars(selectedEl);
        applyTransformVars(
          selectedEl,
          cur.tx + (typeof p.dx === "number" ? p.dx : 0),
          cur.ty + (typeof p.dy === "number" ? p.dy : 0),
          typeof p.scale === "number" ? p.scale : cur.sc
        );
      }
      positionHud(selectedEl);
      emitHtmlCommit();
      emitSelection(selectedEl);
    }
  });
})();
</script>`;
}
