/**
 * Global input guard against stray macOS WKWebView control & AppKit function-key
 * Private-Use-Area characters (e.g. 0x1C-0x1F arrow key codes, 0xF700-0xF8FF
 * NSFunctionKey codes) that otherwise get inserted as tofu boxes (`□`) in
 * borderless / transparent Tauri windows or during IME transitions.
 */

// Strips C0 control chars except \t (0x09), \n (0x0A), \r (0x0D), plus DEL (0x7F)
// and macOS AppKit Function Key PUA block (0xF700-0xF8FF).
export const STRAY_CONTROL_CHAR_RE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\uF700-\uF8FF]/g;

export function hasStrayControlChars(text: string): boolean {
  if (!text) return false;
  STRAY_CONTROL_CHAR_RE.lastIndex = 0;
  return STRAY_CONTROL_CHAR_RE.test(text);
}

export function sanitizeInputText(text: string): string {
  if (!text) return text;
  STRAY_CONTROL_CHAR_RE.lastIndex = 0;
  if (!STRAY_CONTROL_CHAR_RE.test(text)) return text;
  STRAY_CONTROL_CHAR_RE.lastIndex = 0;
  return text.replace(STRAY_CONTROL_CHAR_RE, "");
}

type TextEntryElement = HTMLInputElement | HTMLTextAreaElement;

function isTextEntryElement(el: EventTarget | null): el is TextEntryElement {
  if (!(el instanceof HTMLElement)) return false;
  if (el instanceof HTMLTextAreaElement) return true;
  if (el instanceof HTMLInputElement) {
    const t = (el.type || "text").toLowerCase();
    return (
      t === "text" ||
      t === "search" ||
      t === "url" ||
      t === "email" ||
      t === "tel" ||
      t === "password"
    );
  }
  return false;
}

function setNativeInputValue(el: TextEntryElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, "value");
  if (descriptor?.set) {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function cleanElementValueInPlace(el: TextEntryElement): boolean {
  const raw = el.value;
  if (!hasStrayControlChars(raw)) return false;
  const start = el.selectionStart;
  const end = el.selectionEnd;
  const cleaned = sanitizeInputText(raw);
  const newStart =
    start !== null ? sanitizeInputText(raw.slice(0, start)).length : null;
  const newEnd =
    end !== null ? sanitizeInputText(raw.slice(0, end)).length : null;
  setNativeInputValue(el, cleaned);
  if (newStart !== null && newEnd !== null) {
    try {
      el.setSelectionRange(newStart, newEnd);
    } catch {
      // Some input types do not support selection ranges
    }
  }
  return true;
}

type ArrowDirection = "left" | "right" | "up" | "down" | "home" | "end";

function detectLeakedNavigationChar(data: string): ArrowDirection | null {
  if (data.length !== 1) return null;
  const code = data.charCodeAt(0);
  switch (code) {
    case 0x1c:
    case 0xf702:
      return "left";
    case 0x1d:
    case 0xf703:
      return "right";
    case 0x1e:
    case 0xf700:
      return "up";
    case 0x1f:
    case 0xf701:
      return "down";
    case 0xf729:
      return "home";
    case 0xf72b:
      return "end";
    default:
      return null;
  }
}

function moveCaretForFallback(
  el: TextEntryElement,
  dir: ArrowDirection,
  shiftKey: boolean
): void {
  const start = el.selectionStart;
  const end = el.selectionEnd;
  if (start === null || end === null) return;
  const len = el.value.length;
  let nextPos = start;

  if (dir === "left") {
    nextPos = !shiftKey && start !== end ? start : Math.max(0, start - 1);
  } else if (dir === "right") {
    nextPos = !shiftKey && start !== end ? end : Math.min(len, end + 1);
  } else if (dir === "home") {
    nextPos = 0;
  } else if (dir === "end") {
    nextPos = len;
  } else if (dir === "up") {
    if (el instanceof HTMLInputElement) {
      nextPos = 0;
    } else {
      const prevNl = el.value.lastIndexOf("\n", Math.max(0, start - 1));
      nextPos = prevNl >= 0 ? prevNl : 0;
    }
  } else if (dir === "down") {
    if (el instanceof HTMLInputElement) {
      nextPos = len;
    } else {
      const nextNl = el.value.indexOf("\n", end);
      nextPos = nextNl >= 0 ? Math.min(len, nextNl + 1) : len;
    }
  }

  try {
    if (shiftKey) {
      const anchor = dir === "left" || dir === "up" || dir === "home" ? end : start;
      const lo = Math.min(anchor, nextPos);
      const hi = Math.max(anchor, nextPos);
      el.setSelectionRange(lo, hi, nextPos < anchor ? "backward" : "forward");
    } else {
      el.setSelectionRange(nextPos, nextPos);
    }
  } catch {
    // Ignore unsupported selection operations
  }
}

let installed = false;

export function installGlobalInputSanitizer(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;

  let lastNavKey: {
    el: TextEntryElement;
    start: number | null;
    end: number | null;
    shiftKey: boolean;
    ts: number;
  } | null = null;

  document.addEventListener(
    "keydown",
    (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (
        e.key === "ArrowLeft" ||
        e.key === "ArrowRight" ||
        e.key === "ArrowUp" ||
        e.key === "ArrowDown" ||
        e.key === "Home" ||
        e.key === "End"
      ) {
        if (isTextEntryElement(e.target)) {
          lastNavKey = {
            el: e.target,
            start: e.target.selectionStart,
            end: e.target.selectionEnd,
            shiftKey: e.shiftKey,
            ts: performance.now(),
          };
        }
      }
    },
    true
  );

  document.addEventListener(
    "beforeinput",
    (e: Event) => {
      const ie = e as InputEvent;
      if (!ie.data || !hasStrayControlChars(ie.data)) return;

      const cleaned = sanitizeInputText(ie.data);
      const leakedDir = detectLeakedNavigationChar(ie.data);

      // Pure stray control/function-key character (e.g. macOS WKWebView \x1c-\x1f arrow leak)
      if (cleaned.length === 0) {
        if (ie.cancelable) {
          ie.preventDefault();
        }
        if (leakedDir && !ie.isComposing && isTextEntryElement(ie.target)) {
          const el = ie.target;
          const now = performance.now();
          const matchedSnap =
            lastNavKey && lastNavKey.el === el && now - lastNavKey.ts < 80
              ? lastNavKey
              : null;
          // Only move caret if WebKit didn't already move it on keydown
          const caretUnchanged =
            !matchedSnap ||
            (el.selectionStart === matchedSnap.start &&
              el.selectionEnd === matchedSnap.end);
          if (caretUnchanged) {
            moveCaretForFallback(el, leakedDir, matchedSnap?.shiftKey ?? false);
          }
          lastNavKey = null;
        }
        return;
      }

      // Mixed string containing stray control chars (e.g. dirty paste): let input cleanup strip it
      if (isTextEntryElement(ie.target)) {
        queueMicrotask(() => {
          cleanElementValueInPlace(ie.target as TextEntryElement);
        });
      }
    },
    true
  );

  // Belt-and-suspenders: if WebKit bypassed beforeinput or fired a non-cancelable event,
  // strip stray control chars immediately in capture phase before React's onChange runs.
  document.addEventListener(
    "input",
    (e: Event) => {
      if (isTextEntryElement(e.target)) {
        cleanElementValueInPlace(e.target);
      }
    },
    true
  );

  document.addEventListener(
    "compositionend",
    (e: Event) => {
      if (isTextEntryElement(e.target)) {
        cleanElementValueInPlace(e.target);
      }
    },
    true
  );
}
