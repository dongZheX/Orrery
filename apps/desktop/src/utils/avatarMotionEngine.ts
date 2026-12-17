import * as THREE from "three";
import {
  createNeutralMotionPose,
  type ActionFxCue,
  type ActionFxKind,
  type ExpressionOverride,
  type NormalizedMotionPose,
  type UniversalRigAdapter,
} from "./avatarRigAdapter";

export type { ActionFxCue, ActionFxKind, ExpressionOverride, NormalizedMotionPose };

export type MotionPackId = "daily" | "cute" | "stage" | "work";

export type ThreeAvatarAction =
  | "wave"
  | "nod"
  | "bow"
  | "stretch"
  | "sleepy"
  | "petted"
  | "shy"
  | "wink"
  | "tsundere"
  | "blow_kiss"
  | "surprised"
  | "cheer"
  | "dance"
  | "spin"
  | "encourage"
  | "think"
  | "typing"
  | "casting";

export interface MotionPackMeta {
  id: MotionPackId;
  label: string;
  emoji: string;
  description: string;
}

export const MOTION_PACKS: MotionPackMeta[] = [
  {
    id: "daily",
    label: "日常问候",
    emoji: "👋",
    description: "挥手、点头、鞠躬、伸懒腰与打盹",
  },
  {
    id: "cute",
    label: "互动傲娇",
    emoji: "😤",
    description: "摸头蹭蹭、傲娇叉腰、俏皮飞吻、眨眼害羞",
  },
  {
    id: "stage",
    label: "活力舞蹈",
    emoji: "💃",
    description: "轻快律动、开心转圈、欢呼雀跃与加油打气",
  },
  {
    id: "work",
    label: "工作伴侣",
    emoji: "⚡",
    description: "托腮思考、专注敲码与屏控魔法指挥（随工具执行联动）",
  },
];

export interface ThreeAvatarActionMeta {
  id: ThreeAvatarAction;
  pack: MotionPackId;
  label: string;
  emoji: string;
  durationSec: number;
  description: string;
}

export const THREE_AVATAR_ACTIONS: ThreeAvatarActionMeta[] = [
  // Daily Pack
  { id: "wave", pack: "daily", label: "挥手问好", emoji: "👋", durationSec: 2.8, description: "高举右手元气挥手打招呼" },
  { id: "nod", pack: "daily", label: "点头赞同", emoji: "✨", durationSec: 2.0, description: "暖心连点两下头表示赞同" },
  { id: "bow", pack: "daily", label: "优雅鞠躬", emoji: "🙇", durationSec: 2.4, description: "礼貌弯腰点头致意" },
  { id: "stretch", pack: "daily", label: "伸个懒腰", emoji: "🙆", durationSec: 2.9, description: "高举双臂仰头舒展放松" },
  { id: "sleepy", pack: "daily", label: "犯困打盹", emoji: "😴", durationSec: 3.4, description: "小鸡啄米困倦点瞌睡" },
  // Cute & Interactive Pack
  { id: "tsundere", pack: "cute", label: "傲娇叉腰", emoji: "😤", durationSec: 2.9, description: "双手叉腰傲娇歪头轻哼" },
  { id: "blow_kiss", pack: "cute", label: "俏皮飞吻", emoji: "😘", durationSec: 3.1, description: "右手轻贴唇边再向前送出爱心飞吻" },
  { id: "wink", pack: "cute", label: "俏皮眨眼", emoji: "😉", durationSec: 2.4, description: "俏皮歪头单眼眨眼挥手" },
  { id: "petted", pack: "cute", label: "摸头蹭蹭", emoji: "🥰", durationSec: 2.8, description: "幸福歪头蹭蹭手心" },
  { id: "shy", pack: "cute", label: "害羞扭捏", emoji: "😳", durationSec: 2.8, description: "双手胸前微收害羞扭腰" },
  { id: "surprised", pack: "cute", label: "惊喜一跳", emoji: "😮", durationSec: 2.0, description: "惊喜后仰小跳张开双臂" },
  // Stage & Energy Pack
  { id: "cheer", pack: "stage", label: "欢呼雀跃", emoji: "🙌", durationSec: 2.6, description: "高举双臂开心连续蹦跳" },
  { id: "dance", pack: "stage", label: "轻快律动", emoji: "💃", durationSec: 4.0, description: "全身节拍摇摆开心小舞" },
  { id: "spin", pack: "stage", label: "开心转圈", emoji: "🌀", durationSec: 1.9, description: "360° 轻盈展臂转圈" },
  { id: "encourage", pack: "stage", label: "加油打气", emoji: "💪", durationSec: 2.7, description: "双拳交替挥舞全力应援" },
  // Work Companion Pack
  { id: "think", pack: "work", label: "托腮思考", emoji: "🤔", durationSec: 3.2, description: "右手托腮歪头认真琢磨" },
  { id: "typing", pack: "work", label: "专注敲码", emoji: "⌨️", durationSec: 3.6, description: "双臂前抬高效敲击键盘" },
  { id: "casting", pack: "work", label: "屏控指挥", emoji: "🪄", durationSec: 3.2, description: "优雅挥手操控桌面与工具" },
];

export const ACTION_DURATION_MAP: Record<string, number> =
  THREE_AVATAR_ACTIONS.reduce(
    (acc, item) => {
      acc[item.id] = item.durationSec;
      return acc;
    },
    {} as Record<string, number>
  );

// ============================================================================
// Portable Declarative Motion Clip Registry (Write Once -> Migrate Everywhere)
// ============================================================================

export type MotionPosePatch = {
  [K in keyof NormalizedMotionPose]?: NormalizedMotionPose[K] extends object
    ? Partial<NormalizedMotionPose[K]>
    : NormalizedMotionPose[K];
};

export interface PortableMotionKeyframe {
  /** Normalized progress in [0, 1] */
  t: number;
  pose: MotionPosePatch;
}

export interface PortableMotionClipDef {
  id: string;
  pack: MotionPackId;
  label: string;
  emoji: string;
  durationSec: number;
  description?: string;
  keyframes: PortableMotionKeyframe[];
}

const customMotionClips = new Map<string, PortableMotionClipDef>();

/**
 * Registers a portable keyframe-based motion clip that automatically works across
 * VRM, pre-rigged GLB, 13-bone auto-rigged figurines, and 3D animal pets.
 */
export function registerPortableMotionClip(clip: PortableMotionClipDef): void {
  const sorted = [...clip.keyframes].sort((a, b) => a.t - b.t);
  customMotionClips.set(clip.id, { ...clip, keyframes: sorted });
  ACTION_DURATION_MAP[clip.id] = Math.max(0.4, clip.durationSec || 2.4);
}

export function listCustomMotionClips(): PortableMotionClipDef[] {
  return Array.from(customMotionClips.values());
}

export function importPortableMotionPackJson(rawJson: string): number {
  const parsed = JSON.parse(rawJson) as unknown;
  const items = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as { clips?: unknown[] }).clips)
    ? (parsed as { clips: unknown[] }).clips
    : [];
  let loaded = 0;
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const c = item as Partial<PortableMotionClipDef>;
    if (typeof c.id === "string" && c.id.trim() && Array.isArray(c.keyframes) && c.keyframes.length > 0) {
      registerPortableMotionClip({
        id: c.id.trim(),
        pack: c.pack ?? "daily",
        label: c.label || c.id.trim(),
        emoji: c.emoji || "✨",
        durationSec: typeof c.durationSec === "number" ? c.durationSec : 2.5,
        description: c.description,
        keyframes: c.keyframes,
      });
      loaded += 1;
    }
  }
  return loaded;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function envelope(u: number, fadeIn = 0.15, fadeOut = 0.2): number {
  if (u <= 0 || u >= 1) return 0;
  if (u < fadeIn) {
    const t = u / fadeIn;
    return t * t * (3 - 2 * t);
  }
  if (u > 1 - fadeOut) {
    const t = (1 - u) / fadeOut;
    return t * t * (3 - 2 * t);
  }
  return 1;
}

function smoothPulse(t: number): number {
  const c = clamp(t, 0, 1);
  return c * c * (3 - 2 * c);
}

function blendNumber(base: number, patch: number | undefined, weight: number): number {
  return typeof patch === "number" ? base + patch * weight : base;
}

function applyPosePatch(
  target: NormalizedMotionPose,
  patch: MotionPosePatch,
  weight: number
): void {
  if (weight <= 1e-4) return;
  for (const key of ["hips", "spine", "chest", "neck", "head"] as const) {
    const p = patch[key];
    if (!p) continue;
    target[key].pitch = blendNumber(target[key].pitch, p.pitch, weight);
    target[key].yaw = blendNumber(target[key].yaw, p.yaw, weight);
    target[key].roll = blendNumber(target[key].roll, p.roll, weight);
  }
  for (const key of ["leftArm", "rightArm"] as const) {
    const p = patch[key];
    if (!p) continue;
    target[key].raise = blendNumber(target[key].raise, p.raise, weight);
    target[key].forward = blendNumber(target[key].forward, p.forward, weight);
    target[key].inward = blendNumber(target[key].inward, p.inward, weight);
    target[key].twist = blendNumber(target[key].twist, p.twist, weight);
    target[key].elbowBend = blendNumber(target[key].elbowBend, p.elbowBend, weight);
    target[key].forearmPitch = blendNumber(target[key].forearmPitch, p.forearmPitch, weight);
    target[key].elbowWave = blendNumber(target[key].elbowWave, p.elbowWave, weight);
    target[key].handTilt = blendNumber(target[key].handTilt, p.handTilt, weight);
  }
  for (const key of ["leftLeg", "rightLeg"] as const) {
    const p = patch[key];
    if (!p) continue;
    target[key].raise = blendNumber(target[key].raise, p.raise, weight);
    target[key].spread = blendNumber(target[key].spread, p.spread, weight);
    target[key].kneeBend = blendNumber(target[key].kneeBend, p.kneeBend, weight);
    target[key].twist = blendNumber(target[key].twist, p.twist, weight);
    target[key].footPitch = blendNumber(target[key].footPitch, p.footPitch, weight);
  }
  target.rootPosY = blendNumber(target.rootPosY, patch.rootPosY, weight);
  target.rootPosX = blendNumber(target.rootPosX, patch.rootPosX, weight);
  target.rootRotY = blendNumber(target.rootRotY, patch.rootRotY, weight);
  target.rootPitch = blendNumber(target.rootPitch, patch.rootPitch, weight);
  target.rootRoll = blendNumber(target.rootRoll, patch.rootRoll, weight);
  target.squashY = blendNumber(target.squashY, patch.squashY, weight);
  if (patch.expressionOverride && weight > 0.3) {
    target.expressionOverride = patch.expressionOverride;
  }
}

function evaluateKeyframeClip(
  clip: PortableMotionClipDef,
  u: number,
  target: NormalizedMotionPose
): void {
  const frames = clip.keyframes;
  if (frames.length === 0) return;
  if (frames.length === 1) {
    applyPosePatch(target, frames[0].pose, envelope(u));
    return;
  }
  let a = frames[0];
  let b = frames[frames.length - 1];
  for (let i = 0; i < frames.length - 1; i++) {
    if (u >= frames[i].t && u <= frames[i + 1].t) {
      a = frames[i];
      b = frames[i + 1];
      break;
    }
  }
  const span = Math.max(1e-4, b.t - a.t);
  const localT = smoothPulse((u - a.t) / span);
  const env = envelope(u, 0.1, 0.14);
  applyPosePatch(target, a.pose, (1 - localT) * env);
  applyPosePatch(target, b.pose, localT * env);
}

/**
 * Maps PetInteractionAction to rich 3D actions.
 */
export function mapPetInteractionToAction(
  interaction: string
): ThreeAvatarAction {
  switch (interaction) {
    case "pet":
      return "petted";
    case "greet":
      return "wave";
    case "praise":
      return "shy";
    case "play":
      return "dance";
    case "gift":
      return "cheer";
    case "poke":
      return "tsundere";
    case "feed":
      return "nod";
    case "nap":
      return "sleepy";
    default:
      return "wave";
  }
}

/**
 * Maps live Agent tool execution to an expressive, context-aware 3D action.
 */
export function mapToolToAvatarAction(
  toolName: string,
  input?: Record<string, unknown>
): ThreeAvatarAction {
  const lower = toolName.toLowerCase();
  if (lower === "computer_use") {
    const act = typeof input?.action === "string" ? input.action : "";
    if (act === "type_text" || act === "key_press") return "typing";
    if (act === "list_windows" || act === "screenshot" || act === "inspect_region") {
      return "think";
    }
    return "casting";
  }
  if (lower.startsWith("workspace_") || lower === "shell_exec") {
    return "typing";
  }
  if (
    lower.startsWith("artifact_") ||
    lower.startsWith("office_") ||
    lower.startsWith("whiteboard_") ||
    lower.startsWith("design_")
  ) {
    return "casting";
  }
  if (lower === "web_search" || lower.startsWith("browser_") || lower.startsWith("memory_")) {
    return "think";
  }
  return "nod";
}

export type AutonomousMotionCadence = "off" | "calm" | "lively" | "playful";

export interface AutonomousCadenceMeta {
  id: AutonomousMotionCadence;
  label: string;
  hint: string;
  minSec: number;
  maxSec: number;
}

export const AUTONOMOUS_MOTION_CADENCES: AutonomousCadenceMeta[] = [
  { id: "playful", label: "频繁", hint: "每 6~11 秒随机互动", minSec: 6, maxSec: 11 },
  { id: "lively", label: "活泼", hint: "每 10~18 秒随机互动", minSec: 10, maxSec: 18 },
  { id: "calm", label: "轻柔", hint: "每 22~36 秒偶发动作", minSec: 22, maxSec: 36 },
  { id: "off", label: "关闭", hint: "仅保留自然呼吸与视线", minSec: 99999, maxSec: 99999 },
];

const AUTO_CADENCE_STORAGE_KEY = "orrery.auto_motion_cadence";

export function loadAutonomousMotionCadence(): AutonomousMotionCadence {
  if (typeof window === "undefined") return "lively";
  try {
    const raw = window.localStorage.getItem(AUTO_CADENCE_STORAGE_KEY);
    if (raw === "off" || raw === "calm" || raw === "lively" || raw === "playful") {
      return raw;
    }
  } catch {
    // ignore storage errors
  }
  return "lively";
}

export function saveAutonomousMotionCadence(cadence: AutonomousMotionCadence): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(AUTO_CADENCE_STORAGE_KEY, cadence);
  } catch {
    // ignore storage errors
  }
}

function nextAutonomousDelaySec(
  cadence: AutonomousMotionCadence,
  isSleepy: boolean
): number {
  const meta =
    AUTONOMOUS_MOTION_CADENCES.find((c) => c.id === cadence) ??
    AUTONOMOUS_MOTION_CADENCES[1];
  const base = meta.minSec + Math.random() * (meta.maxSec - meta.minSec);
  return isSleepy ? base * 1.35 : base;
}

const CLICK_REACTION_POOL: ThreeAvatarAction[] = [
  "wave",
  "wink",
  "tsundere",
  "blow_kiss",
  "cheer",
  "shy",
  "spin",
  "petted",
  "dance",
  "encourage",
];

let clickReactionCounter = 0;

export function nextClickReactionAction(): ThreeAvatarAction {
  const action =
    CLICK_REACTION_POOL[clickReactionCounter % CLICK_REACTION_POOL.length];
  clickReactionCounter += 1;
  return action;
}

/**
 * Mood- & time-of-day weighted non-repeating random action selector so autonomous
 * companion behavior feels alive, varied, and naturally in character.
 */
export function pickRandomAutonomousAction(opts: {
  emotion: string;
  pose: string;
  recentHistory: ThreeAvatarAction[];
}): ThreeAvatarAction {
  const { emotion, pose, recentHistory } = opts;
  const hour = new Date().getHours();
  const isLateNight = hour >= 23 || hour < 6;
  const isMorning = hour >= 6 && hour < 11;

  const weights: Partial<Record<ThreeAvatarAction, number>> =
    pose === "sleeping" || emotion === "sleepy"
      ? {
          sleepy: 4.0,
          stretch: 2.5,
          shy: 1.5,
          petted: 1.4,
          nod: 1.0,
        }
      : {
          wave: isMorning ? 3.2 : 2.0,
          wink: 2.4,
          blow_kiss: emotion === "affectionate" || emotion === "ecstatic" ? 2.6 : 1.8,
          tsundere: emotion === "pouty" ? 3.6 : 2.1,
          dance: emotion === "ecstatic" || emotion === "happy" ? 2.2 : 1.3,
          spin: emotion === "ecstatic" || emotion === "happy" ? 1.8 : 1.1,
          cheer: isMorning || emotion === "ecstatic" ? 2.0 : 1.2,
          encourage: 1.9,
          stretch: isMorning || isLateNight ? 2.8 : 1.7,
          shy: emotion === "shy" ? 3.2 : 1.7,
          petted: emotion === "affectionate" ? 2.5 : 1.4,
          think: 1.5,
          bow: 0.9,
          nod: 1.1,
          ...(isLateNight ? { sleepy: 2.4 } : {}),
        };

  const entries = (Object.entries(weights) as [ThreeAvatarAction, number][]).filter(
    ([, w]) => w > 0
  );
  // Strongly avoid repeating any of the last 4 actions
  const fresh = entries.filter(([act]) => !recentHistory.includes(act));
  const candidates = fresh.length > 0 ? fresh : entries;

  let total = 0;
  for (const [, w] of candidates) total += w;
  let r = Math.random() * total;
  for (const [act, w] of candidates) {
    r -= w;
    if (r <= 0) return act;
  }
  return candidates[candidates.length - 1]?.[0] ?? "wave";
}

const AUTONOMOUS_ACTION_LINES: Record<
  ThreeAvatarAction,
  { default: string[]; tsundere?: string[] }
> = {
  wave: {
    default: ["嗨～还在忙吗？抬头看看我呀 👋", "挥挥手～我一直在这里陪着你喔 👋"],
    tsundere: ["喂，别光顾着盯屏幕，好歹回应本学姐一下呀 👋"],
  },
  wink: {
    default: ["偷偷朝你眨个眼，被发现啦 😉", "Biu～给你一个元气 Wink ✨"],
    tsundere: ["才不是特意对你眨眼的，刚、刚好进了沙子而已 😉"],
  },
  blow_kiss: {
    default: ["接好啦，偷偷送你一个飞吻 😘", "Mua～补充一点今日份心动能量 💕"],
    tsundere: ["别误会，只是顺手送你个飞吻犒劳一下…不许躲开喔 😘"],
  },
  tsundere: {
    default: ["哼～这么久都不理我，小心我叉腰生气啦 😤", "哼！忙归忙，可别忘了还有我在旁边看着你 😤"],
    tsundere: ["哼，这么久不跟学姐说话，你是打算被吐槽了吗 😤"],
  },
  dance: {
    default: ["趁你不注意偷偷跳一小段，心情变好了没？💃", "踩着节拍晃一晃，帮你赶走疲惫 ✨"],
  },
  spin: {
    default: ["转个圈圈给你看～今天状态满分 ✨", "哒啦～优雅转圈登场 🌀"],
  },
  cheer: {
    default: ["耶！今天也要元气满满地推进下去 🎉", "给你欢呼打气，你超棒的 ✨"],
  },
  encourage: {
    default: ["加油加油！这一段马上就能搞定 💪", "握拳打气～需要帮忙随时叫我 💪"],
    tsundere: ["快打起精神来！这点小事对我们来说还不是手到擒来 💪"],
  },
  stretch: {
    default: ["坐了好一会儿啦，跟我一起伸个懒腰吧～ 🙆", "活动一下肩膀和脖子，别久坐僵住啦 🙆"],
  },
  shy: {
    default: ["哎呀，一直盯着我看会不好意思的啦 😳", "唔…突然有点害羞呢 😳"],
    tsundere: ["看、看什么看啦，专心做你的事去 😳"],
  },
  petted: {
    default: ["感觉今天很想被摸摸头呢 🥰", "蹭蹭～点我一下就会更开心喔 🥰"],
  },
  think: {
    default: ["唔…在想等会儿怎么帮你把事情做得更漂亮 🤔", "托腮思考中…有什么新点子随时跟我聊 🤔"],
  },
  bow: {
    default: ["辛苦啦，随时吩咐我都可以哟 🙇"],
  },
  nod: {
    default: ["嗯嗯，我觉得你现在的节奏很稳喔 ✨"],
  },
  sleepy: {
    default: ["哈啊…有点犯困了，你也要记得休息呀 😴", "困困的…别熬太晚喔 💤"],
  },
  surprised: {
    default: ["咦？！刚刚好像灵光一闪 😮"],
  },
  typing: {
    default: ["进入专注模式，随时待命敲代码 💻"],
  },
  casting: {
    default: ["屏控魔导回路就绪，开口就能帮你操作 ⚡"],
  },
};

export function getAutonomousActionLine(
  action: ThreeAvatarAction,
  personality?: string
): string {
  const bank = AUTONOMOUS_ACTION_LINES[action];
  if (!bank) return "我在这里陪你呢 ✨";
  const list =
    (personality === "tsundere" || personality === "custom") && bank.tsundere && Math.random() < 0.65
      ? bank.tsundere
      : bank.default;
  return list[Math.floor(Math.random() * list.length)] ?? list[0];
}

/**
 * Picks a fitting 3D companion action from the assistant's reply text/tone.
 */
export function inferReplyAvatarAction(text: string): ThreeAvatarAction {
  const t = text.trim();
  if (!t) return Math.random() < 0.5 ? "cheer" : "wink";
  if (/飞吻|亲亲|mua|么么/i.test(t)) return "blow_kiss";
  if (/哼|才不是|笨蛋|别误会|骄傲|叉腰/.test(t)) return "tsundere";
  if (/害羞|脸红|不好意思|羞/.test(t)) return "shy";
  if (/晚安|早点睡|犯困|打盹|休息|睡觉/.test(t)) return "sleepy";
  if (/拉伸|伸懒腰|活动一下|久坐/.test(t)) return "stretch";
  if (/早安|早上好|你好|哈喽|嗨|欢迎/.test(t)) return "wave";
  if (/加油|冲呀|一定可以|相信你|打气/.test(t)) return "encourage";
  if (/谢谢|不客气|荣幸|效劳|收到/.test(t)) return "bow";
  if (/哇|居然|没想到|惊喜|太棒/.test(t)) return "cheer";
  if (/跳舞|转圈|开心|快乐|哈哈/.test(t)) return Math.random() < 0.5 ? "dance" : "spin";
  return Math.random() < 0.5 ? "wink" : "nod";
}

/**
 * Universal Portable 3D Motion Controller.
 * Evaluates model-agnostic normalized poses (living breathing + weight shift +
 * gaze tracking + context poses + 18 portable actions + custom JSON clips) and
 * delegates execution to any UniversalRigAdapter (VRM / Skinned GLB / Auto-Rigged GLB / 3D Pet).
 */
export class VrmMotionController {
  private initialized = false;
  private activeAction: string | null = null;
  private actionElapsed = 0;
  private actionDuration = 2.6;

  // Trigger first autonomous interaction quickly so the 3D companion feels alive right away
  private nextAutoIdleIn = 4.2;
  private recentAutonomous: ThreeAvatarAction[] = [];
  private pendingAutonomousAction: ThreeAvatarAction | null = null;
  private lastCadence: AutonomousMotionCadence = "lively";

  // Timed 3D action FX cue emitter (e.g. floating hearts on blow_kiss release, sparkles on cheer)
  private fxSeq = 0;
  private fxStage = 0;
  private pendingFxCue: ActionFxCue | null = null;

  public triggerAction(action: ThreeAvatarAction | string): void {
    this.activeAction = action;
    this.actionElapsed = 0;
    this.actionDuration = ACTION_DURATION_MAP[action] ?? 2.6;
    this.fxStage = 0;
    this.nextAutoIdleIn = nextAutonomousDelaySec(this.lastCadence, false);
  }

  public consumeFxCue(): ActionFxCue | null {
    const cue = this.pendingFxCue;
    this.pendingFxCue = null;
    return cue;
  }

  public consumeAutonomousAction(): ThreeAvatarAction | null {
    const act = this.pendingAutonomousAction;
    this.pendingAutonomousAction = null;
    return act;
  }

  private emitFxOnce(stage: number, kind: ActionFxKind): void {
    if (this.fxStage >= stage) return;
    this.fxStage = stage;
    this.fxSeq += 1;
    this.pendingFxCue = { id: this.fxSeq, kind };
  }

  public getActiveAction(): string | null {
    return this.activeAction;
  }

  /**
   * Unified per-frame step for ANY 3D model via its UniversalRigAdapter.
   */
  public step(params: {
    adapter: UniversalRigAdapter;
    rootGroup: THREE.Group;
    baseRootY: number;
    delta: number;
    elapsed: number;
    isAnim: boolean;
    pose: string;
    emotion: string;
    smoothYaw: number;
    smoothPitch: number;
    voiceLevel: number;
    userOrbitYaw: number;
    autoMotionCadence?: AutonomousMotionCadence;
  }): ExpressionOverride | null {
    const {
      adapter,
      rootGroup,
      baseRootY,
      delta,
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
      userOrbitYaw,
      autoMotionCadence = "lively",
    } = params;

    if (autoMotionCadence !== this.lastCadence) {
      this.lastCadence = autoMotionCadence;
      if (autoMotionCadence !== "off") {
        // Reschedule promptly when the user changes cadence so they feel the new tempo immediately
        const meta =
          AUTONOMOUS_MOTION_CADENCES.find((c) => c.id === autoMotionCadence) ??
          AUTONOMOUS_MOTION_CADENCES[1];
        this.nextAutoIdleIn = Math.min(this.nextAutoIdleIn, meta.minSec * 0.75);
      }
    }

    // 1. Advance active one-shot action
    if (isAnim && this.activeAction) {
      this.actionElapsed += delta;
      if (this.actionElapsed >= this.actionDuration) {
        this.activeAction = null;
        this.actionElapsed = 0;
      }
    }

    // 2. Autonomous randomized idle life (mood & time-of-day weighted, non-repeating across all 3D models!)
    const isIdleEligible =
      pose === "idle" || pose === "happy" || pose === "sleeping" || pose === "hungry";
    if (
      isAnim &&
      autoMotionCadence !== "off" &&
      !this.activeAction &&
      voiceLevel < 0.05 &&
      isIdleEligible
    ) {
      this.nextAutoIdleIn -= delta;
      if (this.nextAutoIdleIn <= 0) {
        const picked = pickRandomAutonomousAction({
          emotion,
          pose,
          recentHistory: this.recentAutonomous,
        });
        this.recentAutonomous = [...this.recentAutonomous.slice(-3), picked];
        this.activeAction = picked;
        this.actionElapsed = 0;
        this.actionDuration = ACTION_DURATION_MAP[picked] ?? 2.6;
        this.fxStage = 0;
        this.pendingAutonomousAction = picked;
        this.nextAutoIdleIn = nextAutonomousDelaySec(
          autoMotionCadence,
          pose === "sleeping" || emotion === "sleepy"
        );
      }
    }

    // 3. Evaluate universal normalized motion frame
    const target = this.evaluatePose({
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
    });

    const smoothFactor =
      !this.initialized || !isAnim ? 1 : 1 - Math.exp(-delta * 10.5);
    const rotSmoothFactor =
      this.activeAction === "spin"
        ? 1 - Math.exp(-delta * 18)
        : smoothFactor;
    this.initialized = true;

    return adapter.applyPose({
      pose: target,
      rootGroup,
      baseRootY,
      userOrbitYaw,
      delta,
      elapsed,
      isAnim,
      smoothFactor,
      rotSmoothFactor,
    });
  }

  private evaluatePose(params: {
    elapsed: number;
    isAnim: boolean;
    pose: string;
    emotion: string;
    smoothYaw: number;
    smoothPitch: number;
    voiceLevel: number;
  }): NormalizedMotionPose {
    const {
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
    } = params;

    const out = createNeutralMotionPose();

    // ---- Layer 1: Living Breathing, Weight-Shift & Gaze Baseline ----
    const breath = isAnim ? Math.sin(elapsed * 1.65) : 0;
    const breath2 = isAnim ? Math.cos(elapsed * 0.82) : 0;
    const sway = isAnim ? Math.sin(elapsed * 0.78) : 0;
    const lookWanderYaw = isAnim ? Math.sin(elapsed * 0.43) * 0.09 : 0;
    const lookWanderPitch = isAnim ? Math.sin(elapsed * 0.58 + 1.1) * 0.04 : 0;
    const talk = isAnim ? voiceLevel : 0;

    // Gentle living weight shift so nobody ever stands rigidly still
    out.rootPosY = breath * 0.011 + talk * 0.016;
    out.rootPosX = sway * 0.011;
    out.squashY = breath * 0.012 + talk * 0.025;

    out.hips.roll = -sway * 0.045;
    out.hips.yaw = sway * 0.04;

    out.spine.pitch = breath * 0.022 + 0.015;
    out.spine.roll = sway * 0.042;
    out.spine.yaw = sway * 0.032;

    out.chest.pitch = breath * 0.028 - talk * 0.03;
    out.chest.roll = sway * 0.028;
    out.chest.yaw = breath2 * 0.025;

    // Natural head gaze + soft organic head tilt
    const headYaw = smoothYaw * 0.34 + lookWanderYaw + sway * 0.045;
    const headPitch =
      smoothPitch * 0.2 +
      lookWanderPitch +
      (pose === "sleeping" || emotion === "sleepy" ? 0.14 : 0) -
      talk * 0.06;
    out.neck.yaw = headYaw * 0.34;
    out.neck.pitch = headPitch * 0.34;
    out.neck.roll = -sway * 0.035;

    out.head.yaw = headYaw * 0.66;
    out.head.pitch = headPitch * 0.66;
    out.head.roll = -sway * 0.065 + smoothYaw * 0.075;

    // Living resting arms + natural talking hand gestures
    const talkWave = talk > 0.05 ? Math.sin(elapsed * 8.5) * talk : 0;
    out.leftArm.raise = 0.05 + breath * 0.035 + talk * 0.14;
    out.leftArm.forward = 0.06 + talk * 0.22 + Math.max(0, talkWave) * 0.12;
    out.leftArm.elbowBend = 0.1 + talk * 0.28 + Math.abs(talkWave) * 0.15;

    out.rightArm.raise = 0.05 + breath * 0.035 + talk * 0.16;
    out.rightArm.forward = 0.06 + talk * 0.24 + Math.max(0, -talkWave) * 0.12;
    out.rightArm.elbowBend = 0.1 + talk * 0.3 + Math.abs(talkWave) * 0.15;

    // Subtle graceful idle contrapposto & knee relaxation synced with weight shift
    out.leftLeg.spread = 0.08;
    out.rightLeg.spread = 0.08;
    out.leftLeg.kneeBend = 0.04 + Math.max(0, sway) * 0.1;
    out.rightLeg.kneeBend = 0.04 + Math.max(0, -sway) * 0.1;
    out.leftArm.forearmPitch = 0.08;
    out.rightArm.forearmPitch = 0.08;

    out.tailWagSpeed = emotion === "ecstatic" || pose === "celebrate" ? 4.8 : 2.1;
    out.tailWagAmp = emotion === "ecstatic" || pose === "celebrate" ? 0.3 : 0.18;

    // ---- Layer 2: Continuous Context Poses (when no explicit one-shot action) ----
    if (isAnim && !this.activeAction) {
      if (pose === "coding") {
        const tapL = Math.sin(elapsed * 13) * 0.12;
        const tapR = Math.sin(elapsed * 13 + 1.8) * 0.12;
        out.spine.pitch += 0.1;
        out.head.pitch += 0.16 + Math.sin(elapsed * 2.4) * 0.04;
        out.leftArm.raise = 0.16;
        out.leftArm.forward = 0.62;
        out.leftArm.inward = 0.24;
        out.leftArm.elbowBend = 0.84;
        out.leftArm.forearmPitch = 0.02 + tapL;
        out.rightArm.raise = 0.16;
        out.rightArm.forward = 0.62;
        out.rightArm.inward = 0.24;
        out.rightArm.elbowBend = 0.84;
        out.rightArm.forearmPitch = 0.02 + tapR;
        out.leftLeg.spread = 0.14;
        out.rightLeg.spread = 0.14;
        out.leftLeg.kneeBend = 0.12;
        out.rightLeg.kneeBend = 0.12;
      } else if (pose === "automating" || pose === "designing") {
        const sweep = Math.sin(elapsed * 3.8);
        out.hips.yaw = -0.14;
        out.chest.yaw = sweep * 0.16;
        out.head.yaw += sweep * 0.14;
        out.head.roll -= 0.08;
        out.rightArm.raise = 0.62;
        out.rightArm.forward = 0.8;
        out.rightArm.inward = 0.12;
        out.rightArm.elbowBend = 0.36;
        out.rightArm.forearmPitch = 0.44;
        out.rightArm.elbowWave = sweep * 0.55;
        out.leftArm.raise = 0.32;
        out.leftArm.forward = 0.56;
        out.leftArm.inward = 0.34;
        out.leftArm.elbowBend = 0.78;
        out.leftArm.forearmPitch = 0.14;
        out.leftLeg.raise = 0.14;
        out.leftLeg.kneeBend = 0.2;
        out.rightLeg.spread = 0.16;
      } else if (pose === "thinking" || pose === "browsing") {
        out.hips.roll = -0.09;
        out.rightArm.raise = 0.36;
        out.rightArm.forward = 0.74;
        out.rightArm.inward = 0.48;
        out.rightArm.elbowBend = 0.9;
        out.rightArm.forearmPitch = 0.3;
        out.leftArm.raise = 0.22;
        out.leftArm.forward = 0.52;
        out.leftArm.inward = 0.56;
        out.leftArm.elbowBend = 0.84;
        out.leftArm.forearmPitch = 0.02;
        out.rightLeg.raise = 0.06;
        out.rightLeg.kneeBend = 0.22;
        out.rightLeg.twist = 0.16;
        out.head.roll += 0.16;
        out.head.pitch -= 0.04;
        out.head.yaw += -0.12 + Math.sin(elapsed * 1.4) * 0.08;
      } else if (pose === "celebrate") {
        const hop = Math.abs(Math.sin(elapsed * 5.4));
        const wave = Math.sin(elapsed * 5.4);
        out.rootPosY += hop * 0.045;
        out.squashY += (hop - 0.35) * 0.06;
        out.leftArm.raise = 0.86 + wave * 0.1;
        out.leftArm.forward = 0.18;
        out.leftArm.elbowBend = 0.34;
        out.leftArm.forearmPitch = 0.88;
        out.rightArm.raise = 0.86 - wave * 0.1;
        out.rightArm.forward = 0.18;
        out.rightArm.elbowBend = 0.34;
        out.rightArm.forearmPitch = 0.88;
        out.leftLeg.spread = 0.16;
        out.rightLeg.spread = 0.16;
        out.leftLeg.kneeBend = (1 - hop) * 0.28 + hop * 0.2;
        out.rightLeg.kneeBend = (1 - hop) * 0.28 + hop * 0.2;
      } else if (pose === "approval") {
        out.head.roll += 0.14;
        out.rightArm.raise = 0.44;
        out.rightArm.forward = 0.58;
        out.rightArm.inward = 0.22;
        out.rightArm.elbowBend = 0.72;
        out.rightArm.forearmPitch = 0.38;
      } else if (pose === "error") {
        out.spine.pitch += 0.09;
        out.head.pitch += 0.14;
        out.head.roll -= 0.12;
      } else if (pose === "sleeping" || emotion === "sleepy") {
        const bob = Math.max(0, Math.sin(elapsed * 1.2));
        out.spine.pitch += 0.1 + bob * 0.04;
        out.head.pitch += 0.18 + bob * 0.12;
        out.head.roll -= 0.12;
        out.leftLeg.kneeBend = 0.14;
        out.rightLeg.kneeBend = 0.14;
      }
    }

    // ---- Layer 3: Full-Body Coordinated Portable 18-Action Choreography + Custom Clips ----
    if (isAnim && this.activeAction) {
      const u = clamp(
        this.actionElapsed / Math.max(0.1, this.actionDuration),
        0,
        1
      );
      const env = envelope(u, 0.15, 0.2);

      // Check custom portable JSON clips first so users can override or extend any action
      const customClip = customMotionClips.get(this.activeAction);
      if (customClip) {
        evaluateKeyframeClip(customClip, u, out);
        return out;
      }

      switch (this.activeAction) {
        case "wave": {
          // Friendly cheek/ear-height anime wave + contrapposto hip shift + relaxed popped right knee!
          const osc = Math.sin(this.actionElapsed * 9.8);
          out.hips.roll = -0.1 * env;
          out.hips.yaw = -0.08 * env;
          out.rootPosX += 0.014 * env;
          out.rootPosY += Math.abs(osc) * 0.018 * env;
          out.squashY += Math.abs(osc) * 0.028 * env;
          out.chest.roll = 0.08 * env;
          out.chest.yaw = 0.08 * env;

          out.rightArm.raise = 0.68 * env;
          out.rightArm.forward = 0.26 * env;
          out.rightArm.inward = -0.04 * env;
          out.rightArm.elbowBend = 0.74 * env;
          out.rightArm.forearmPitch = 0.92;
          out.rightArm.elbowWave = osc * 0.85 * env;
          out.rightArm.handTilt = osc * 0.68 * env;

          out.leftArm.raise = 0.24 * env;
          out.leftArm.forward = 0.06 * env;
          out.leftArm.inward = -0.26 * env;
          out.leftArm.elbowBend = 0.68 * env;
          out.leftArm.forearmPitch = -0.62;

          out.leftLeg.spread = 0.14 * env;
          out.leftLeg.kneeBend = 0.04 * env;
          out.rightLeg.raise = -0.08 * env;
          out.rightLeg.spread = 0.12 * env;
          out.rightLeg.kneeBend = 0.36 * env;
          out.rightLeg.twist = 0.18 * env;
          out.rightLeg.footPitch = 0.42 * env;

          out.head.roll += 0.16 * env;
          out.head.yaw -= 0.08 * env;
          out.head.pitch -= 0.04 * env;
          out.tailWagSpeed = 5.4;
          out.tailWagAmp = 0.32;
          out.earPerk = 0.55 * env;
          out.expressionOverride = { happy: 0.95 * env };
          break;
        }
        case "cheer": {
          // Rhythmic double-hop cheer: dynamic knees + soft energetic V-curve arm pumps + radiant face!
          if (u >= 0.14) this.emitFxOnce(1, "sparkles");
          if (u >= 0.52) this.emitFxOnce(2, "sparkles");
          const hop = Math.abs(Math.sin(this.actionElapsed * 7.2));
          const swayArm = Math.sin(this.actionElapsed * 7.2);
          out.rootPosY += (hop * 0.062 - (1 - hop) * 0.018) * env;
          out.squashY += (hop - 0.35) * 0.075 * env;
          out.hips.roll = -swayArm * 0.08 * env;
          out.chest.pitch -= 0.12 * env;
          out.head.pitch -= 0.12 * env;
          out.head.roll += swayArm * 0.14 * env;

          out.leftArm.raise = (0.86 + swayArm * 0.1) * env;
          out.leftArm.forward = 0.18 * env;
          out.leftArm.elbowBend = 0.34 * env;
          out.leftArm.forearmPitch = 0.92;
          out.leftArm.elbowWave = swayArm * 0.45 * env;

          out.rightArm.raise = (0.86 - swayArm * 0.1) * env;
          out.rightArm.forward = 0.18 * env;
          out.rightArm.elbowBend = 0.34 * env;
          out.rightArm.forearmPitch = 0.92;
          out.rightArm.elbowWave = -swayArm * 0.45 * env;

          out.leftLeg.spread = 0.18 * env;
          out.rightLeg.spread = 0.18 * env;
          out.leftLeg.raise = hop * 0.24 * env;
          out.rightLeg.raise = hop * 0.24 * env;
          out.leftLeg.kneeBend = (0.28 + hop * 0.32) * env;
          out.rightLeg.kneeBend = (0.28 + hop * 0.32) * env;
          out.leftLeg.footPitch = hop * 0.55 * env;
          out.rightLeg.footPitch = hop * 0.55 * env;

          out.tailWagSpeed = 6.5;
          out.tailWagAmp = 0.38;
          out.earPerk = 0.8 * env;
          out.expressionOverride = {
            happy: 1.0 * env,
            surprised: 0.15 * env,
            aa: 0.45 * hop * env,
          };
          break;
        }
        case "wink": {
          // Idol cheek-frame pose: right hand frames beside right cheek/eye + left hand on hip + cute popped knee!
          if (u >= 0.2) this.emitFxOnce(1, "sparkles");
          out.hips.roll = -0.11 * env;
          out.hips.yaw = -0.12 * env;
          out.rootPosX += 0.016 * env;
          out.rootPosY += 0.012 * env;
          out.chest.yaw = 0.12 * env;
          out.chest.roll = 0.08 * env;

          out.rightArm.raise = 0.54 * env;
          out.rightArm.forward = 0.52 * env;
          out.rightArm.inward = 0.2 * env;
          out.rightArm.elbowBend = 0.86 * env;
          out.rightArm.forearmPitch = 0.62;
          out.rightArm.handTilt = 0.42 * env;

          out.leftArm.raise = 0.3 * env;
          out.leftArm.forward = 0.06 * env;
          out.leftArm.inward = -0.35 * env;
          out.leftArm.elbowBend = 0.84 * env;
          out.leftArm.forearmPitch = -0.74;

          out.leftLeg.spread = 0.12 * env;
          out.rightLeg.raise = -0.08 * env;
          out.rightLeg.spread = 0.12 * env;
          out.rightLeg.kneeBend = 0.48 * env;
          out.rightLeg.twist = 0.26 * env;
          out.rightLeg.footPitch = 0.56 * env;

          out.head.roll += 0.2 * env;
          out.head.yaw -= 0.12 * env;
          out.head.pitch -= 0.04 * env;
          out.earPerk = 0.6 * env;
          out.expressionOverride = {
            happy: 0.88 * env,
            blinkRight: clamp(env * 1.25, 0, 1),
            blinkLeft: 0,
          };
          break;
        }
        case "tsundere": {
          // Confident wide grounded stance + sassy hip pop + hands cleanly on hips + sharp defiant head turn ("哼！")
          if (u >= 0.16) this.emitFxOnce(1, "tsundere_puff");
          const huff = Math.sin(this.actionElapsed * 4.4);
          out.hips.roll = 0.13 * env;
          out.hips.yaw = 0.18 * env;
          out.rootPosX -= 0.018 * env;
          out.rootPosY += Math.abs(huff) * 0.012 * env;
          out.spine.roll = -0.1 * env;
          out.chest.yaw = 0.16 * env;
          out.chest.pitch -= 0.1 * env;

          out.leftArm.raise = 0.34 * env;
          out.leftArm.forward = 0.06 * env;
          out.leftArm.inward = -0.4 * env;
          out.leftArm.elbowBend = 0.88 * env;
          out.leftArm.forearmPitch = -0.78;

          out.rightArm.raise = 0.34 * env;
          out.rightArm.forward = 0.06 * env;
          out.rightArm.inward = -0.4 * env;
          out.rightArm.elbowBend = 0.88 * env;
          out.rightArm.forearmPitch = -0.78;

          out.leftLeg.spread = 0.22 * env;
          out.leftLeg.twist = -0.16 * env;
          out.leftLeg.kneeBend = 0.05 * env;
          out.rightLeg.raise = 0.1 * env;
          out.rightLeg.spread = 0.24 * env;
          out.rightLeg.kneeBend = 0.26 * env;
          out.rightLeg.twist = -0.18 * env;

          out.head.yaw = -0.44 * env;
          out.head.roll = 0.14 * env;
          out.head.pitch -= (0.12 + Math.abs(huff) * 0.05) * env;
          out.tailWagSpeed = 4.6;
          out.tailWagAmp = 0.28;
          out.expressionOverride = { angry: 0.78 * env, relaxed: 0.1 * env };
          break;
        }
        case "blow_kiss": {
          // Full-body idol blow-kiss:
          // Legs: grounded left leg + playful popped right heel (anime contrapposto!)
          // Phase 1 (0..0.46): right fingertips touch LIPS (not forehead!), head tilts lovingly in, wink + puckered 'ou' lips
          // Phase 2 (0.46..1): lean warmly forward & sweep right arm straight out toward camera -> burst 3D pink hearts!
          const bringIn =
            u < 0.44
              ? smoothPulse(u / 0.24)
              : Math.max(0, 1 - smoothPulse((u - 0.44) / 0.14));
          const pushOut =
            u >= 0.42
              ? smoothPulse((u - 0.42) / 0.16) * envelope(u, 0.04, 0.22)
              : 0;

          if (u >= 0.45) this.emitFxOnce(1, "kiss_hearts");
          if (u >= 0.62) this.emitFxOnce(2, "kiss_hearts");

          out.hips.roll = -0.12 * env;
          out.hips.yaw = (-0.14 * bringIn - 0.06 * pushOut) * env;
          out.rootPosX += 0.018 * env;
          out.rootPosY += (0.008 * bringIn + 0.024 * pushOut) * env;
          out.squashY += 0.042 * pushOut;
          out.spine.roll = 0.09 * env;
          out.spine.pitch += (-0.04 * bringIn + 0.14 * pushOut) * env;
          out.chest.yaw = (0.12 * bringIn - 0.06 * pushOut) * env;

          out.rightArm.raise = (0.48 * bringIn + 0.48 * pushOut) * env;
          out.rightArm.forward = (0.8 * bringIn + 1.08 * pushOut) * env;
          out.rightArm.inward = (0.58 * bringIn + 0.56 * pushOut) * env;
          out.rightArm.elbowBend = (0.9 * bringIn + 0.16 * pushOut) * env;
          out.rightArm.forearmPitch = 0.42 * bringIn + 0.24 * pushOut;
          out.rightArm.handTilt = (0.25 * bringIn - 0.58 * pushOut) * env;

          out.leftArm.raise = 0.3 * env;
          out.leftArm.forward = 0.06 * env;
          out.leftArm.inward = -0.36 * env;
          out.leftArm.elbowBend = 0.85 * env;
          out.leftArm.forearmPitch = -0.75;

          out.leftLeg.spread = 0.12 * env;
          out.leftLeg.kneeBend = 0.04 * env;
          out.rightLeg.raise = (-0.12 * bringIn - 0.16 * pushOut) * env;
          out.rightLeg.spread = 0.1 * env;
          out.rightLeg.kneeBend = (0.58 * bringIn + 0.68 * pushOut) * env;
          out.rightLeg.twist = 0.22 * env;
          out.rightLeg.footPitch = 0.72 * env;

          out.head.roll += (0.18 * bringIn + 0.12 * pushOut) * env;
          out.head.yaw += (-0.1 * bringIn + 0.04 * pushOut) * env;
          out.head.pitch += (0.04 * bringIn - 0.06 * pushOut) * env;
          out.tailWagSpeed = 5.8;
          out.tailWagAmp = 0.34;
          out.earPerk = 0.72 * env;
          out.expressionOverride = {
            happy: (0.48 * bringIn + 0.98 * pushOut) * env,
            ou: clamp(bringIn * 0.84, 0, 0.84),
            blinkRight: clamp(bringIn * 1.15 + pushOut * 0.85, 0, 1),
            blinkLeft: 0,
          };
          break;
        }
        case "shy": {
          // Cute anime uchimata (pigeon-toed knees-in!) + hands fidgeting at lower chest (NOT covering eyes!) + bashful peek
          if (u >= 0.2) this.emitFxOnce(1, "love_hearts");
          const fid = Math.sin(this.actionElapsed * 5.2);
          out.hips.roll += fid * 0.08 * env;
          out.hips.yaw += fid * 0.12 * env;
          out.spine.yaw += fid * 0.18 * env;
          out.spine.pitch += 0.06 * env;
          out.rootPosX += fid * 0.015 * env;
          out.rootPosY -= 0.016 * env;

          out.leftArm.raise = 0.18 * env;
          out.leftArm.forward = 0.56 * env;
          out.leftArm.inward = 0.44 * env;
          out.leftArm.elbowBend = 0.8 * env;
          out.leftArm.forearmPitch = 0.04;

          out.rightArm.raise = 0.18 * env;
          out.rightArm.forward = 0.56 * env;
          out.rightArm.inward = 0.44 * env;
          out.rightArm.elbowBend = 0.8 * env;
          out.rightArm.forearmPitch = 0.04;

          out.leftLeg.spread = 0.06 * env;
          out.leftLeg.kneeBend = (0.2 + Math.max(0, fid) * 0.1) * env;
          out.leftLeg.twist = 0.42 * env;
          out.rightLeg.spread = 0.06 * env;
          out.rightLeg.kneeBend = (0.2 + Math.max(0, -fid) * 0.1) * env;
          out.rightLeg.twist = 0.42 * env;

          out.head.pitch += 0.22 * env;
          out.head.yaw += 0.18 * env;
          out.head.roll += (-0.18 + fid * 0.09) * env;
          out.expressionOverride = { happy: 0.52 * env, relaxed: 0.52 * env };
          break;
        }
        case "think": {
          // Classic anime thinker: right hand under CHIN (not forehead!), left arm folded horizontally supporting right elbow + contrapposto!
          out.hips.roll = -0.1 * env;
          out.hips.yaw = 0.1 * env;
          out.rootPosX += 0.014 * env;
          out.chest.yaw = -0.08 * env;

          out.rightArm.raise = 0.36 * env;
          out.rightArm.forward = 0.74 * env;
          out.rightArm.inward = 0.48 * env;
          out.rightArm.elbowBend = 0.9 * env;
          out.rightArm.forearmPitch = 0.3;

          out.leftArm.raise = 0.22 * env;
          out.leftArm.forward = 0.52 * env;
          out.leftArm.inward = 0.56 * env;
          out.leftArm.elbowBend = 0.84 * env;
          out.leftArm.forearmPitch = 0.02;

          out.leftLeg.spread = 0.12 * env;
          out.rightLeg.raise = 0.08 * env;
          out.rightLeg.spread = 0.12 * env;
          out.rightLeg.kneeBend = 0.28 * env;
          out.rightLeg.twist = 0.18 * env;

          out.head.roll += 0.18 * env;
          out.head.yaw -= 0.14 * env;
          out.head.pitch += (-0.04 + Math.sin(this.actionElapsed * 2.4) * 0.05) * env;
          out.expressionOverride = { relaxed: 0.45 * env };
          break;
        }
        case "dance": {
          // Full-body musical groove: alternating knee steps + hip pops + asymmetric rhythmic arm arcs + head bob!
          if (u >= 0.18) this.emitFxOnce(1, "sparkles");
          if (u >= 0.55) this.emitFxOnce(2, "sparkles");
          const beat = this.actionElapsed * 6.4;
          const groove = Math.sin(beat);
          const bounce = Math.abs(Math.cos(beat));
          const leftHigh = Math.max(0, groove);
          const rightHigh = Math.max(0, -groove);

          out.rootPosX += groove * 0.042 * env;
          out.rootPosY += (bounce * 0.044 - 0.016) * env;
          out.squashY += (bounce - 0.4) * 0.065 * env;
          out.hips.roll = -groove * 0.14 * env;
          out.hips.yaw = groove * 0.18 * env;
          out.spine.roll = groove * 0.14 * env;
          out.chest.yaw = -groove * 0.22 * env;

          out.leftArm.raise = (0.3 + leftHigh * 0.5) * env;
          out.leftArm.forward = (0.34 + rightHigh * 0.22) * env;
          out.leftArm.inward = (0.28 - leftHigh * 0.34) * env;
          out.leftArm.elbowBend = (0.62 - leftHigh * 0.16) * env;
          out.leftArm.forearmPitch = 0.12 + leftHigh * 0.62;
          out.leftArm.elbowWave = groove * 0.38 * env;

          out.rightArm.raise = (0.3 + rightHigh * 0.5) * env;
          out.rightArm.forward = (0.34 + leftHigh * 0.22) * env;
          out.rightArm.inward = (0.28 - rightHigh * 0.34) * env;
          out.rightArm.elbowBend = (0.62 - rightHigh * 0.16) * env;
          out.rightArm.forearmPitch = 0.12 + rightHigh * 0.62;
          out.rightArm.elbowWave = -groove * 0.38 * env;

          out.leftLeg.spread = 0.16 * env;
          out.leftLeg.raise = leftHigh * 0.36 * env;
          out.leftLeg.kneeBend = (0.14 + leftHigh * 0.56) * env;
          out.leftLeg.footPitch = leftHigh * 0.52 * env;

          out.rightLeg.spread = 0.16 * env;
          out.rightLeg.raise = rightHigh * 0.36 * env;
          out.rightLeg.kneeBend = (0.14 + rightHigh * 0.56) * env;
          out.rightLeg.footPitch = rightHigh * 0.52 * env;

          out.head.roll += -groove * 0.2 * env;
          out.head.pitch += (bounce - 0.5) * 0.14 * env;
          out.tailWagSpeed = 7.2;
          out.tailWagAmp = 0.42;
          out.earPerk = 0.65 * env;
          out.expressionOverride = { happy: 0.98 * env };
          break;
        }
        case "spin": {
          // Graceful ballerina twirl: asymmetric sweeping arms + lifted right knee with pointed toe!
          if (u >= 0.3) this.emitFxOnce(1, "sparkles");
          const easeSpin =
            u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
          const apex = Math.sin(u * Math.PI);
          out.rootRotY = easeSpin * Math.PI * 2;
          out.rootPosY += apex * 0.055;
          out.squashY += apex * 0.05;

          out.rightArm.raise = 0.86 * env;
          out.rightArm.forward = 0.14 * env;
          out.rightArm.elbowBend = 0.42 * env;
          out.rightArm.forearmPitch = 0.85;

          out.leftArm.raise = 0.52 * env;
          out.leftArm.forward = 0.18 * env;
          out.leftArm.elbowBend = 0.32 * env;
          out.leftArm.forearmPitch = 0.35;

          out.leftLeg.kneeBend = (1 - apex) * 0.18 * env;
          out.rightLeg.raise = apex * 0.26;
          out.rightLeg.kneeBend = apex * 0.68;
          out.rightLeg.footPitch = apex * 0.78;

          out.head.roll += 0.16 * env;
          out.tailWagSpeed = 7.5;
          out.tailWagAmp = 0.4;
          out.expressionOverride = { happy: 0.96 * env };
          break;
        }
        case "encourage": {
          // Energetic "加油！" fist-pumps at CHEST/SHOULDER height (NOT overhead!) + athletic bouncy stance!
          if (u >= 0.2) this.emitFxOnce(1, "sparkles");
          const pump = Math.sin(this.actionElapsed * 8.6);
          const hop = Math.abs(Math.cos(this.actionElapsed * 4.3));
          const leftPump = Math.max(0, pump);
          const rightPump = Math.max(0, -pump);

          out.rootPosY += (hop * 0.028 - 0.018) * env;
          out.squashY += (hop - 0.35) * 0.045 * env;
          out.spine.pitch += 0.08 * env;
          out.chest.yaw = pump * 0.18 * env;

          out.leftArm.raise = (0.36 + leftPump * 0.18) * env;
          out.leftArm.forward = (0.64 + leftPump * 0.22) * env;
          out.leftArm.inward = 0.06 * env;
          out.leftArm.elbowBend = 0.86 * env;
          out.leftArm.forearmPitch = 0.32 + leftPump * 0.16;

          out.rightArm.raise = (0.36 + rightPump * 0.18) * env;
          out.rightArm.forward = (0.64 + rightPump * 0.22) * env;
          out.rightArm.inward = 0.06 * env;
          out.rightArm.elbowBend = 0.86 * env;
          out.rightArm.forearmPitch = 0.32 + rightPump * 0.16;

          out.leftLeg.spread = 0.24 * env;
          out.rightLeg.spread = 0.24 * env;
          out.leftLeg.kneeBend = (0.18 + hop * 0.22) * env;
          out.rightLeg.kneeBend = (0.18 + hop * 0.22) * env;

          out.head.pitch += (-0.06 + hop * 0.08) * env;
          out.head.roll += pump * 0.12 * env;
          out.tailWagSpeed = 6.0;
          out.tailWagAmp = 0.35;
          out.earPerk = 0.7 * env;
          out.expressionOverride = { happy: 0.95 * env, aa: 0.28 * hop * env };
          break;
        }
        case "stretch": {
          // Wide refreshing stretch: curved elbows overhead + arched back + rising onto tiptoes + blissful closed eyes!
          const arch = Math.sin(u * Math.PI);
          out.leftArm.raise = 0.96 * env;
          out.leftArm.forward = 0.08 * env;
          out.leftArm.elbowBend = 0.34 * env;
          out.leftArm.forearmPitch = 0.88;

          out.rightArm.raise = 0.96 * env;
          out.rightArm.forward = 0.08 * env;
          out.rightArm.elbowBend = 0.34 * env;
          out.rightArm.forearmPitch = 0.88;

          out.spine.pitch -= 0.18 * arch;
          out.chest.pitch -= 0.16 * arch;
          out.head.pitch -= 0.24 * arch;
          out.rootPosY += arch * 0.042;
          out.squashY += arch * 0.068;

          out.leftLeg.spread = 0.22 * env;
          out.rightLeg.spread = 0.22 * env;
          out.leftLeg.kneeBend = (1 - arch) * 0.16 * env;
          out.rightLeg.kneeBend = (1 - arch) * 0.16 * env;
          out.leftLeg.footPitch = arch * 0.55;
          out.rightLeg.footPitch = arch * 0.55;

          out.expressionOverride = {
            relaxed: 0.9 * env,
            happy: 0.4 * env,
            sleepClosed: arch > 0.45,
          };
          break;
        }
        case "bow": {
          // Graceful polite ojigi: hands neatly clasped in front of lower waist + progressive spine/head bow + soft knees!
          const bowCurve = Math.sin(u * Math.PI);
          out.hips.pitch += 0.12 * bowCurve;
          out.spine.pitch += 0.32 * bowCurve;
          out.chest.pitch += 0.22 * bowCurve;
          out.neck.pitch += 0.14 * bowCurve;
          out.head.pitch += 0.22 * bowCurve;

          out.leftArm.raise = 0.12 * env;
          out.leftArm.forward = 0.44 * env;
          out.leftArm.inward = 0.48 * env;
          out.leftArm.elbowBend = 0.72 * env;
          out.leftArm.forearmPitch = -0.22;

          out.rightArm.raise = 0.12 * env;
          out.rightArm.forward = 0.44 * env;
          out.rightArm.inward = 0.48 * env;
          out.rightArm.elbowBend = 0.72 * env;
          out.rightArm.forearmPitch = -0.22;

          out.leftLeg.spread = 0.04 * env;
          out.rightLeg.spread = 0.04 * env;
          out.leftLeg.kneeBend = 0.14 * bowCurve;
          out.rightLeg.kneeBend = 0.14 * bowCurve;

          out.rootPosY -= 0.018 * bowCurve;
          out.expressionOverride = {
            relaxed: 0.75 * env,
            happy: 0.45 * env,
            sleepClosed: bowCurve > 0.55,
          };
          break;
        }
        case "nod": {
          // Warm rhythmic double-nod + politely clasped hands at waist + subtle synced knee bounce!
          const nodWave = Math.sin(u * Math.PI * 4) * 0.5 + 0.5;
          out.head.pitch += nodWave * 0.36 * env;
          out.neck.pitch += nodWave * 0.14 * env;
          out.chest.pitch += nodWave * 0.08 * env;
          out.rootPosY -= nodWave * 0.014 * env;

          out.leftArm.raise = 0.16 * env;
          out.leftArm.forward = 0.5 * env;
          out.leftArm.inward = 0.42 * env;
          out.leftArm.elbowBend = 0.75 * env;
          out.leftArm.forearmPitch = 0.02;

          out.rightArm.raise = 0.16 * env;
          out.rightArm.forward = 0.5 * env;
          out.rightArm.inward = 0.42 * env;
          out.rightArm.elbowBend = 0.75 * env;
          out.rightArm.forearmPitch = 0.02;

          out.leftLeg.kneeBend = nodWave * 0.16 * env;
          out.rightLeg.kneeBend = nodWave * 0.16 * env;
          out.expressionOverride = { happy: 0.78 * env, relaxed: 0.25 * env };
          break;
        }
        case "petted": {
          // Cozy affectionate squish-crouch + knees turned gently in + hands near collar + blissful closed-eye nuzzle!
          if (u >= 0.18) this.emitFxOnce(1, "love_hearts");
          const nuzzle = Math.sin(this.actionElapsed * 4.6);
          out.rootPosY += (-0.024 + Math.abs(nuzzle) * 0.014) * env;
          out.squashY += (-0.04 + nuzzle * 0.03) * env;
          out.hips.roll = -nuzzle * 0.06 * env;
          out.head.roll += (0.24 + nuzzle * 0.16) * env;
          out.head.pitch += 0.1 * env;

          out.leftArm.raise = 0.26 * env;
          out.leftArm.forward = 0.52 * env;
          out.leftArm.inward = 0.38 * env;
          out.leftArm.elbowBend = 0.82 * env;
          out.leftArm.forearmPitch = 0.22;

          out.rightArm.raise = 0.26 * env;
          out.rightArm.forward = 0.52 * env;
          out.rightArm.inward = 0.38 * env;
          out.rightArm.elbowBend = 0.82 * env;
          out.rightArm.forearmPitch = 0.22;

          out.leftLeg.kneeBend = 0.28 * env;
          out.leftLeg.twist = 0.28 * env;
          out.rightLeg.kneeBend = 0.28 * env;
          out.rightLeg.twist = 0.28 * env;

          out.tailWagSpeed = 6.2;
          out.tailWagAmp = 0.36;
          out.earPerk = -0.35 * env;
          out.expressionOverride = {
            happy: 1.0 * env,
            relaxed: 0.55 * env,
            sleepClosed: env > 0.35,
          };
          break;
        }
        case "typing": {
          // Authentic desk-height typing: elbows at ribs, forearms horizontal (forearmPitch ~ 0.02) + head scanning code!
          const tapL = Math.sin(this.actionElapsed * 15) * 0.14;
          const tapR = Math.sin(this.actionElapsed * 15 + 1.9) * 0.14;
          out.spine.pitch += 0.12 * env;

          out.leftArm.raise = 0.16 * env;
          out.leftArm.forward = 0.62 * env;
          out.leftArm.inward = 0.24 * env;
          out.leftArm.elbowBend = 0.84 * env;
          out.leftArm.forearmPitch = 0.02 + tapL;

          out.rightArm.raise = 0.16 * env;
          out.rightArm.forward = 0.62 * env;
          out.rightArm.inward = 0.24 * env;
          out.rightArm.elbowBend = 0.84 * env;
          out.rightArm.forearmPitch = 0.02 + tapR;

          out.leftLeg.spread = 0.14 * env;
          out.rightLeg.spread = 0.14 * env;
          out.leftLeg.kneeBend = 0.12 * env;
          out.rightLeg.kneeBend = 0.12 * env;

          out.head.pitch += 0.18 * env;
          out.head.yaw += Math.sin(this.actionElapsed * 3.4) * 0.14 * env;
          out.expressionOverride = { relaxed: 0.35 * env };
          break;
        }
        case "casting": {
          // Dramatic conductor / holographic screen-control stance: 3/4 lunge + sweeping mid-front right arm + anchor left hand!
          if (u >= 0.18) this.emitFxOnce(1, "magic_sparks");
          if (u >= 0.55) this.emitFxOnce(2, "magic_sparks");
          const wave = Math.sin(this.actionElapsed * 4.4);
          const pulse = Math.sin(this.actionElapsed * 8.8);

          out.hips.yaw = -0.18 * env;
          out.hips.roll = -0.06 * env;
          out.chest.yaw = (0.14 + wave * 0.18) * env;
          out.spine.roll = -wave * 0.07 * env;

          out.rightArm.raise = (0.62 + pulse * 0.08) * env;
          out.rightArm.forward = 0.84 * env;
          out.rightArm.inward = 0.12 * env;
          out.rightArm.elbowBend = 0.36 * env;
          out.rightArm.forearmPitch = 0.45;
          out.rightArm.elbowWave = wave * 0.65 * env;
          out.rightArm.handTilt = pulse * 0.4 * env;

          out.leftArm.raise = 0.34 * env;
          out.leftArm.forward = 0.6 * env;
          out.leftArm.inward = 0.36 * env;
          out.leftArm.elbowBend = 0.78 * env;
          out.leftArm.forearmPitch = 0.16;

          out.leftLeg.raise = 0.18 * env;
          out.leftLeg.spread = 0.16 * env;
          out.leftLeg.kneeBend = 0.24 * env;
          out.rightLeg.raise = -0.1 * env;
          out.rightLeg.spread = 0.18 * env;
          out.rightLeg.kneeBend = 0.18 * env;

          out.head.yaw += wave * 0.2 * env;
          out.head.roll -= 0.1 * env;
          out.rootPosY += Math.abs(wave) * 0.016 * env;
          out.earPerk = 0.65 * env;
          out.expressionOverride = { happy: 0.5 * env, relaxed: 0.25 * env };
          break;
        }
        case "surprised": {
          // Real startle-hop recoil: mid-air knee tuck + defensive hands at shoulder height (NOT rigid Y-pose!) + open mouth!
          if (u >= 0.08) this.emitFxOnce(1, "surprise_pop");
          const pop = Math.sin(Math.min(1, u * 1.45) * Math.PI);
          out.rootPosY += (pop * 0.068 - (1 - pop) * 0.015 * env);
          out.squashY += pop * 0.085;
          out.spine.pitch -= 0.18 * env;
          out.head.pitch -= 0.14 * env;

          out.leftArm.raise = 0.44 * env;
          out.leftArm.forward = 0.62 * env;
          out.leftArm.inward = 0.18 * env;
          out.leftArm.elbowBend = 0.82 * env;
          out.leftArm.forearmPitch = 0.4;

          out.rightArm.raise = 0.44 * env;
          out.rightArm.forward = 0.62 * env;
          out.rightArm.inward = 0.18 * env;
          out.rightArm.elbowBend = 0.82 * env;
          out.rightArm.forearmPitch = 0.4;

          out.leftLeg.spread = 0.16 * env;
          out.rightLeg.spread = 0.16 * env;
          out.leftLeg.raise = 0.42 * pop;
          out.rightLeg.raise = 0.42 * pop;
          out.leftLeg.kneeBend = (0.18 + 0.56 * pop) * env;
          out.rightLeg.kneeBend = (0.18 + 0.56 * pop) * env;
          out.leftLeg.footPitch = 0.45 * pop;
          out.rightLeg.footPitch = 0.45 * pop;

          out.earPerk = 1.0 * env;
          out.expressionOverride = {
            surprised: 1.0 * env,
            aa: 0.68 * pop,
          };
          break;
        }
        case "sleepy": {
          // Drowsy swaying droop + right hand rubbing sleepy eye + soft buckled knees + closed eyes + Zzz!
          if (u >= 0.22) this.emitFxOnce(1, "sleep_zzz");
          if (u >= 0.56) this.emitFxOnce(2, "sleep_zzz");
          const droop =
            u < 0.72 ? smoothPulse(u / 0.72) : ((1 - u) / 0.28) * 0.22;
          const drowsySway = Math.sin(this.actionElapsed * 1.9);
          out.spine.pitch += 0.18 * droop;
          out.spine.roll += drowsySway * 0.08 * droop;
          out.hips.roll -= drowsySway * 0.06 * droop;
          out.head.pitch += 0.36 * droop;
          out.head.roll -= (0.22 - drowsySway * 0.06) * droop;

          out.rightArm.raise = 0.38 * droop;
          out.rightArm.forward = 0.58 * droop;
          out.rightArm.inward = 0.32 * droop;
          out.rightArm.elbowBend = 0.84 * droop;
          out.rightArm.forearmPitch = 0.42;

          out.leftLeg.kneeBend = 0.22 * droop;
          out.rightLeg.kneeBend = 0.22 * droop;
          out.rootPosY -= 0.022 * droop;
          out.squashY -= 0.045 * droop;
          out.expressionOverride = {
            relaxed: 0.72 * env,
            sleepClosed: u > 0.14 && u < 0.8,
          };
          break;
        }
      }
    }

    return out;
  }
}

export { VrmMotionController as UniversalMotionController };
