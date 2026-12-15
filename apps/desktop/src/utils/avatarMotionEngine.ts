import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type { AnimatedCharacterProps } from "./characterStyling3d";
import type {
  RiggedBoneKey,
  RiggedHumanoidHandle,
} from "./autoRigHumanoidGlb";

export type ThreeAvatarAction =
  | "wave"
  | "cheer"
  | "shy"
  | "think"
  | "nod"
  | "bow"
  | "dance"
  | "stretch"
  | "spin"
  | "wink"
  | "petted"
  | "typing"
  | "sleepy"
  | "surprised";

export interface ThreeAvatarActionMeta {
  id: ThreeAvatarAction;
  label: string;
  emoji: string;
  durationSec: number;
  description: string;
}

export const THREE_AVATAR_ACTIONS: ThreeAvatarActionMeta[] = [
  { id: "wave", label: "挥手问好", emoji: "👋", durationSec: 2.8, description: "元气挥手打招呼" },
  { id: "cheer", label: "欢呼雀跃", emoji: "🙌", durationSec: 2.6, description: "双手举高开心欢呼" },
  { id: "wink", label: "俏皮眨眼", emoji: "😉", durationSec: 2.4, description: "俏皮歪头单眼眨眼" },
  { id: "shy", label: "害羞扭捏", emoji: "😳", durationSec: 2.8, description: "双臂微收害羞低头" },
  { id: "think", label: "托腮思考", emoji: "🤔", durationSec: 3.2, description: "右手托腮认真琢磨" },
  { id: "dance", label: "轻快律动", emoji: "💃", durationSec: 4.0, description: "节奏摇摆开心小舞" },
  { id: "spin", label: "开心转圈", emoji: "🌀", durationSec: 1.9, description: "360°轻盈转圈甩发" },
  { id: "stretch", label: "伸个懒腰", emoji: "🙆", durationSec: 2.9, description: "高举双臂舒展放松" },
  { id: "bow", label: "优雅鞠躬", emoji: "🙇", durationSec: 2.4, description: "礼貌弯腰点头致意" },
  { id: "nod", label: "点头赞同", emoji: "✨", durationSec: 2.0, description: "暖心连点两下头" },
  { id: "petted", label: "摸头蹭蹭", emoji: "🥰", durationSec: 2.8, description: "幸福歪头蹭蹭手心" },
  { id: "typing", label: "专注敲码", emoji: "⌨️", durationSec: 3.6, description: "双臂前抬高效敲代码" },
  { id: "surprised", label: "惊喜一跳", emoji: "😮", durationSec: 2.0, description: "微微后仰惊喜反应" },
  { id: "sleepy", label: "犯困打盹", emoji: "😴", durationSec: 3.4, description: "小鸡啄米困倦打盹" },
];

export const ACTION_DURATION_MAP: Record<ThreeAvatarAction, number> =
  THREE_AVATAR_ACTIONS.reduce(
    (acc, item) => {
      acc[item.id] = item.durationSec;
      return acc;
    },
    {} as Record<ThreeAvatarAction, number>
  );

type BoneKey =
  | "hips"
  | "spine"
  | "chest"
  | "upperChest"
  | "neck"
  | "head"
  | "leftShoulder"
  | "rightShoulder"
  | "leftUpperArm"
  | "rightUpperArm"
  | "leftLowerArm"
  | "rightLowerArm"
  | "leftHand"
  | "rightHand";

const ALL_BONES: BoneKey[] = [
  "hips",
  "spine",
  "chest",
  "upperChest",
  "neck",
  "head",
  "leftShoulder",
  "rightShoulder",
  "leftUpperArm",
  "rightUpperArm",
  "leftLowerArm",
  "rightLowerArm",
  "leftHand",
  "rightHand",
];

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

export interface ExpressionOverride {
  happy?: number;
  angry?: number;
  sad?: number;
  relaxed?: number;
  surprised?: number;
  blinkLeft?: number;
  blinkRight?: number;
  sleepClosed?: boolean;
}

interface PoseTarget {
  bones: Record<BoneKey, Vec3>;
  rootPosY: number;
  rootPosX: number;
  rootRotY: number;
  expressionOverride: ExpressionOverride | null;
  tailWagSpeed: number;
  tailWagAmp: number;
  earPerk: number;
}

function emptyBones(): Record<BoneKey, Vec3> {
  const out = {} as Record<BoneKey, Vec3>;
  for (const k of ALL_BONES) {
    out[k] = { x: 0, y: 0, z: 0 };
  }
  return out;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

/**
 * Smooth bell envelope (0 -> 1 -> 0) over progress u in [0, 1].
 */
function envelope(u: number, fadeIn = 0.16, fadeOut = 0.22): number {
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

/**
 * Maps PetInteractionAction or click events to rich 3D actions.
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
      return "surprised";
    case "feed":
      return "nod";
    case "nap":
      return "sleepy";
    default:
      return "wave";
  }
}

const CLICK_REACTION_POOL: ThreeAvatarAction[] = [
  "wave",
  "wink",
  "cheer",
  "shy",
  "spin",
  "petted",
  "dance",
  "nod",
];

let clickReactionCounter = 0;

export function nextClickReactionAction(): ThreeAvatarAction {
  const action =
    CLICK_REACTION_POOL[clickReactionCounter % CLICK_REACTION_POOL.length];
  clickReactionCounter += 1;
  return action;
}

const AUTONOMOUS_IDLE_POOL: ThreeAvatarAction[] = [
  "wave",
  "wink",
  "stretch",
  "think",
  "nod",
  "shy",
];

export class VrmMotionController {
  private currentBones: Record<BoneKey, Vec3> = emptyBones();
  private currentRootY = 0;
  private currentRootX = 0;
  private currentRootRotY = 0;
  private initialized = false;

  private activeAction: ThreeAvatarAction | null = null;
  private actionElapsed = 0;
  private actionDuration = 2.6;

  private nextAutoIdleIn = 7.5;
  private autoIdleCounter = 0;
  private earTwitchTimer = 2.8;
  private earTwitchProgress = -1;
  private earTwitchSide: 1 | -1 = 1;

  public triggerAction(action: ThreeAvatarAction): void {
    this.activeAction = action;
    this.actionElapsed = 0;
    this.actionDuration = ACTION_DURATION_MAP[action] ?? 2.6;
    this.nextAutoIdleIn = 10 + Math.random() * 7;
  }

  public getActiveAction(): ThreeAvatarAction | null {
    return this.activeAction;
  }

  public stepVrm(params: {
    vrm: VRM;
    rootGroup: THREE.Group;
    baseRootY: number;
    isVrm0: boolean;
    delta: number;
    elapsed: number;
    isAnim: boolean;
    pose: string;
    emotion: string;
    smoothYaw: number;
    smoothPitch: number;
    voiceLevel: number;
    userOrbitYaw: number;
    props?: AnimatedCharacterProps | null;
  }): ExpressionOverride | null {
    const {
      vrm,
      rootGroup,
      baseRootY,
      isVrm0,
      delta,
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
      userOrbitYaw,
      props,
    } = params;

    const armSign = isVrm0 ? 1 : -1;
    const pitchSign = isVrm0 ? -1 : 1;

    // Advance active one-shot action
    if (isAnim && this.activeAction) {
      this.actionElapsed += delta;
      if (this.actionElapsed >= this.actionDuration) {
        this.activeAction = null;
        this.actionElapsed = 0;
      }
    }

    // Autonomous organic micro-actions when gently idling so companion never looks frozen
    if (
      isAnim &&
      !this.activeAction &&
      (pose === "idle" || pose === "happy") &&
      emotion !== "sleepy"
    ) {
      this.nextAutoIdleIn -= delta;
      if (this.nextAutoIdleIn <= 0) {
        const picked =
          AUTONOMOUS_IDLE_POOL[
            this.autoIdleCounter % AUTONOMOUS_IDLE_POOL.length
          ];
        this.autoIdleCounter += 1;
        this.activeAction = picked;
        this.actionElapsed = 0;
        this.actionDuration = ACTION_DURATION_MAP[picked] ?? 2.5;
        this.nextAutoIdleIn = 11 + Math.random() * 8;
      }
    }

    const target = this.computeTargetPose({
      armSign,
      pitchSign,
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
    });

    const lerpFactor =
      !this.initialized || !isAnim ? 1 : 1 - Math.exp(-delta * 9.2);
    this.initialized = true;

    for (const key of ALL_BONES) {
      const cur = this.currentBones[key];
      const dst = target.bones[key];
      cur.x += (dst.x - cur.x) * lerpFactor;
      cur.y += (dst.y - cur.y) * lerpFactor;
      cur.z += (dst.z - cur.z) * lerpFactor;

      const node = vrm.humanoid?.getNormalizedBoneNode(key);
      if (node) {
        node.rotation.set(cur.x, cur.y, cur.z);
      }
    }

    this.currentRootY += (target.rootPosY - this.currentRootY) * lerpFactor;
    this.currentRootX += (target.rootPosX - this.currentRootX) * lerpFactor;
    // Allow smooth full 360° spin without wrap-around snapping
    const rotLerp =
      this.activeAction === "spin"
        ? 1 - Math.exp(-delta * 16)
        : lerpFactor;
    this.currentRootRotY +=
      (target.rootRotY - this.currentRootRotY) * rotLerp;

    rootGroup.position.y = baseRootY + this.currentRootY;
    rootGroup.position.x = this.currentRootX;
    rootGroup.rotation.y = userOrbitYaw + this.currentRootRotY;

    // Animate sculpted 3D character props (cat ears, whale/cat/dragon tails, ahoge, knitted scarf)
    if (props && isAnim) {
      this.animateProps(props, delta, elapsed, target);
    }

    return target.expressionOverride;
  }

  public stepGlb(params: {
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
  }): void {
    const {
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
    } = params;

    if (isAnim && this.activeAction) {
      this.actionElapsed += delta;
      if (this.actionElapsed >= this.actionDuration) {
        this.activeAction = null;
        this.actionElapsed = 0;
      }
    }

    const breath = isAnim ? Math.sin(elapsed * 1.65) : 0;
    const slowSway = isAnim ? Math.sin(elapsed * 0.9) : 0;
    let yOff = breath * 0.012 + voiceLevel * 0.022;
    let yawOff = smoothYaw * 0.24 + slowSway * 0.06;
    let pitchOff = smoothPitch * 0.12 + breath * 0.018 - voiceLevel * 0.06;
    let rollOff = slowSway * 0.03;

    if (isAnim && this.activeAction) {
      const u = clamp(this.actionElapsed / Math.max(0.1, this.actionDuration), 0, 1);
      const env = envelope(u, 0.12, 0.18);
      switch (this.activeAction) {
        case "spin":
          yawOff += u * Math.PI * 2;
          yOff += Math.sin(u * Math.PI) * 0.04;
          break;
        case "cheer":
        case "surprised":
          yOff += Math.abs(Math.sin(u * Math.PI * 4)) * 0.055 * env;
          pitchOff -= 0.08 * env;
          break;
        case "dance":
          rollOff += Math.sin(elapsed * 7.2) * 0.16 * env;
          yOff += Math.abs(Math.sin(elapsed * 7.2)) * 0.03 * env;
          break;
        case "petted":
        case "shy":
          rollOff += Math.sin(elapsed * 4.5) * 0.12 * env;
          pitchOff += 0.1 * env;
          break;
        case "bow":
        case "nod":
          pitchOff += Math.sin(u * Math.PI * 2) * 0.2 * env;
          break;
        case "sleepy":
          pitchOff += 0.18 * env;
          break;
        default:
          yawOff += Math.sin(elapsed * 5.5) * 0.16 * env;
          yOff += Math.abs(Math.sin(elapsed * 5.5)) * 0.02 * env;
          break;
      }
    } else if (pose === "celebrate" || emotion === "ecstatic") {
      yOff += Math.abs(Math.sin(elapsed * 4.4)) * 0.035;
    }

    rootGroup.position.y = baseRootY + yOff;
    rootGroup.rotation.y = userOrbitYaw + yawOff;
    rootGroup.rotation.x = pitchOff;
    rootGroup.rotation.z = rollOff;
  }

  /**
   * Drives our auto-rigged 9-bone A-pose 3D figurines with organic, non-tearing
   * head gaze, breathing, autonomous idle micro-motions, context poses, and all 14 actions.
   */
  public stepRiggedGlb(params: {
    rig: RiggedHumanoidHandle;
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
  }): void {
    const {
      rig,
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
    } = params;

    if (isAnim && this.activeAction) {
      this.actionElapsed += delta;
      if (this.actionElapsed >= this.actionDuration) {
        this.activeAction = null;
        this.actionElapsed = 0;
      }
    }

    // Autonomous organic micro-actions while idling
    if (
      isAnim &&
      !this.activeAction &&
      (pose === "idle" || pose === "happy") &&
      emotion !== "sleepy"
    ) {
      this.nextAutoIdleIn -= delta;
      if (this.nextAutoIdleIn <= 0) {
        const picked =
          AUTONOMOUS_IDLE_POOL[
            this.autoIdleCounter % AUTONOMOUS_IDLE_POOL.length
          ];
        this.autoIdleCounter += 1;
        this.activeAction = picked;
        this.actionElapsed = 0;
        this.actionDuration = ACTION_DURATION_MAP[picked] ?? 2.5;
        this.nextAutoIdleIn = 10 + Math.random() * 8;
      }
    }

    const keys: RiggedBoneKey[] = [
      "hips",
      "spine",
      "chest",
      "neck",
      "head",
      "leftUpperArm",
      "leftLowerArm",
      "rightUpperArm",
      "rightLowerArm",
    ];
    const dst: Record<RiggedBoneKey, Vec3> = {
      hips: { x: 0, y: 0, z: 0 },
      spine: { x: 0, y: 0, z: 0 },
      chest: { x: 0, y: 0, z: 0 },
      neck: { x: 0, y: 0, z: 0 },
      head: { x: 0, y: 0, z: 0 },
      leftUpperArm: { x: 0, y: 0, z: 0 },
      leftLowerArm: { x: 0, y: 0, z: 0 },
      rightUpperArm: { x: 0, y: 0, z: 0 },
      rightLowerArm: { x: 0, y: 0, z: 0 },
    };

    const breath = isAnim ? Math.sin(elapsed * 1.65) : 0;
    const slowSway = isAnim ? Math.sin(elapsed * 0.85) : 0;
    const talk = isAnim ? voiceLevel : 0;

    // 1. Living A-pose resting posture (zero rest rotation = natural relaxed A-pose!)
    dst.spine.z = slowSway * 0.028;
    dst.spine.x = breath * 0.018;
    dst.chest.x = breath * 0.025;
    dst.chest.z = slowSway * 0.022;

    // Gentle living arm sway (in +Z facing A-pose: leftUpperArm +Z raises up, rightUpperArm -Z raises up)
    dst.leftUpperArm.z = breath * 0.032 - 0.04;
    dst.leftUpperArm.y = -0.05 - talk * 0.14;
    dst.leftLowerArm.y = -0.08 - talk * 0.16;

    dst.rightUpperArm.z = -breath * 0.032 + 0.04;
    dst.rightUpperArm.y = 0.05 + talk * 0.14;
    dst.rightLowerArm.y = 0.08 + talk * 0.16;

    // Gaze tracking + organic head sway
    const baseYaw = smoothYaw * 0.28 + slowSway * 0.045;
    const basePitch =
      smoothPitch * 0.16 +
      (pose === "sleeping" || emotion === "sleepy" ? 0.16 : 0) -
      talk * 0.06;
    dst.neck.y = baseYaw * 0.35;
    dst.neck.x = basePitch * 0.35;
    dst.head.y = baseYaw * 0.65;
    dst.head.x = basePitch * 0.65;
    dst.head.z = -slowSway * 0.05 + smoothYaw * 0.06;

    let rootPosY = breath * 0.008 + talk * 0.014;
    let rootPosX = slowSway * 0.006;
    let rootRotY = 0;

    // 2. Context-driven continuous poses
    if (isAnim && !this.activeAction) {
      if (pose === "coding" || pose === "automating") {
        const tapL = Math.sin(elapsed * 12) * 0.08;
        const tapR = Math.sin(elapsed * 12 + 1.8) * 0.08;
        dst.leftUpperArm.y = -0.36;
        dst.leftUpperArm.x = -0.22;
        dst.leftLowerArm.x = -0.22 + tapL;
        dst.rightUpperArm.y = 0.36;
        dst.rightUpperArm.x = -0.22;
        dst.rightLowerArm.x = -0.22 + tapR;
        dst.head.x += 0.1 + Math.sin(elapsed * 2.4) * 0.035;
      } else if (pose === "thinking" || pose === "browsing") {
        dst.rightUpperArm.z = -0.34;
        dst.rightUpperArm.y = 0.42;
        dst.rightLowerArm.y = 0.55;
        dst.rightLowerArm.z = -0.32;
        dst.head.z -= 0.14;
        dst.head.x -= 0.05;
      } else if (pose === "celebrate" || emotion === "ecstatic") {
        const hop = Math.abs(Math.sin(elapsed * 5.2));
        rootPosY += hop * 0.032;
        dst.leftUpperArm.z = 0.52 + Math.sin(elapsed * 5.2) * 0.12;
        dst.rightUpperArm.z = -0.52 - Math.sin(elapsed * 5.2) * 0.12;
        dst.leftLowerArm.z = 0.2;
        dst.rightLowerArm.z = -0.2;
      } else if (pose === "sleeping" || emotion === "sleepy") {
        dst.spine.x += 0.08;
        dst.head.x += 0.2 + Math.max(0, Math.sin(elapsed * 1.15)) * 0.1;
        dst.head.z -= 0.12;
      }
    }

    // 3. Explicit interactive 14-action choreography calibrated for smooth PVC figurine skinning
    if (isAnim && this.activeAction) {
      const u = clamp(
        this.actionElapsed / Math.max(0.1, this.actionDuration),
        0,
        1
      );
      const env = envelope(u, 0.16, 0.22);

      switch (this.activeAction) {
        case "wave": {
          const osc = Math.sin(this.actionElapsed * 9.2);
          // Raise right arm (-X) smoothly up & wave forearm
          dst.rightUpperArm.z = -0.38 * env;
          dst.rightUpperArm.y = 0.22 * env;
          dst.rightLowerArm.z = (-0.36 + osc * 0.28) * env;
          dst.rightLowerArm.y = 0.22 * env;
          dst.leftUpperArm.z = 0.1 * env;
          dst.chest.z = 0.06 * env;
          dst.head.z -= 0.16 * env;
          dst.head.y += 0.12 * env;
          rootPosY += Math.abs(osc) * 0.014 * env;
          break;
        }
        case "cheer": {
          const hop = Math.abs(Math.sin(this.actionElapsed * 7.0));
          const sway = Math.sin(this.actionElapsed * 7.0);
          dst.leftUpperArm.z = (0.42 + sway * 0.1) * env;
          dst.leftLowerArm.z = 0.24 * env;
          dst.rightUpperArm.z = (-0.42 - sway * 0.1) * env;
          dst.rightLowerArm.z = -0.24 * env;
          dst.chest.x -= 0.09 * env;
          dst.head.x -= 0.09 * env;
          rootPosY += hop * 0.048 * env;
          break;
        }
        case "wink": {
          dst.rightUpperArm.z = -0.42 * env;
          dst.rightUpperArm.y = 0.36 * env;
          dst.rightLowerArm.z = -0.38 * env;
          dst.rightLowerArm.y = 0.34 * env;
          dst.leftUpperArm.z = 0.16 * env;
          dst.chest.y -= 0.14 * env;
          dst.head.z += 0.2 * env;
          dst.head.y += 0.16 * env;
          rootPosY += 0.012 * env;
          break;
        }
        case "shy": {
          const fid = Math.sin(this.actionElapsed * 5.2);
          dst.leftUpperArm.y = -0.36 * env;
          dst.leftLowerArm.y = -0.45 * env;
          dst.rightUpperArm.y = 0.36 * env;
          dst.rightLowerArm.y = 0.45 * env;
          dst.spine.y += fid * 0.15 * env;
          dst.head.x += 0.18 * env;
          dst.head.z -= (0.14 + fid * 0.06) * env;
          break;
        }
        case "think": {
          dst.rightUpperArm.z = -0.34 * env;
          dst.rightUpperArm.y = 0.48 * env;
          dst.rightLowerArm.y = 0.62 * env;
          dst.rightLowerArm.z = -0.34 * env;
          dst.leftUpperArm.y = -0.22 * env;
          dst.head.z -= 0.18 * env;
          dst.head.y += 0.14 * env;
          dst.head.x += (-0.06 + Math.sin(this.actionElapsed * 2.2) * 0.04) * env;
          break;
        }
        case "dance": {
          const beat = this.actionElapsed * 6.4;
          const groove = Math.sin(beat);
          const bounce = Math.abs(Math.cos(beat));
          rootPosX += groove * 0.03 * env;
          rootPosY += bounce * 0.032 * env;
          dst.hips.z = -groove * 0.08 * env;
          dst.spine.z = groove * 0.11 * env;
          dst.chest.y = groove * 0.18 * env;
          dst.leftUpperArm.z = (0.34 + groove * 0.26) * env;
          dst.leftLowerArm.z = (0.24 + groove * 0.16) * env;
          dst.rightUpperArm.z = (-0.34 + groove * 0.26) * env;
          dst.rightLowerArm.z = (-0.24 + groove * 0.16) * env;
          dst.head.z -= groove * 0.16 * env;
          dst.head.x += (bounce - 0.5) * 0.09 * env;
          break;
        }
        case "spin": {
          const easeSpin =
            u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
          rootRotY = easeSpin * Math.PI * 2;
          rootPosY += Math.sin(u * Math.PI) * 0.045;
          dst.leftUpperArm.z = 0.36 * env;
          dst.rightUpperArm.z = -0.36 * env;
          dst.head.z += 0.12 * env;
          break;
        }
        case "stretch": {
          const arch = Math.sin(u * Math.PI);
          dst.leftUpperArm.z = 0.46 * env;
          dst.leftLowerArm.z = 0.22 * env;
          dst.rightUpperArm.z = -0.46 * env;
          dst.rightLowerArm.z = -0.22 * env;
          dst.spine.x -= 0.14 * arch;
          dst.chest.x -= 0.12 * arch;
          dst.head.x -= 0.16 * arch;
          rootPosY += arch * 0.028;
          break;
        }
        case "bow": {
          const bowCurve = Math.sin(u * Math.PI);
          dst.spine.x += 0.28 * bowCurve;
          dst.chest.x += 0.2 * bowCurve;
          dst.neck.x += 0.12 * bowCurve;
          dst.head.x += 0.18 * bowCurve;
          dst.leftUpperArm.y = -0.22 * bowCurve;
          dst.rightUpperArm.y = 0.22 * bowCurve;
          break;
        }
        case "nod": {
          const nodWave = Math.sin(u * Math.PI * 4) * 0.5 + 0.5;
          dst.head.x += nodWave * 0.28 * env;
          dst.neck.x += nodWave * 0.09 * env;
          dst.chest.x += nodWave * 0.05 * env;
          dst.rightUpperArm.y = 0.34 * env;
          dst.rightLowerArm.y = 0.42 * env;
          break;
        }
        case "petted": {
          const nuzzle = Math.sin(this.actionElapsed * 4.4);
          dst.head.z -= (0.22 + nuzzle * 0.1) * env;
          dst.head.x += 0.1 * env;
          dst.leftUpperArm.z = 0.16 * env;
          dst.rightUpperArm.z = -0.16 * env;
          rootPosY += Math.abs(nuzzle) * 0.014 * env;
          break;
        }
        case "typing": {
          const tapL = Math.sin(this.actionElapsed * 15) * 0.11;
          const tapR = Math.sin(this.actionElapsed * 15 + 1.9) * 0.11;
          dst.leftUpperArm.y = -0.38 * env;
          dst.leftUpperArm.x = -0.24 * env;
          dst.leftLowerArm.x = (-0.25 + tapL) * env;
          dst.rightUpperArm.y = 0.38 * env;
          dst.rightUpperArm.x = -0.24 * env;
          dst.rightLowerArm.x = (-0.25 + tapR) * env;
          dst.head.x += 0.12 * env;
          dst.head.y += Math.sin(this.actionElapsed * 3.2) * 0.09 * env;
          break;
        }
        case "surprised": {
          const pop = Math.sin(Math.min(1, u * 1.5) * Math.PI);
          rootPosY += pop * 0.042;
          dst.spine.x -= 0.14 * env;
          dst.head.x -= 0.1 * env;
          dst.leftUpperArm.z = 0.4 * env;
          dst.leftLowerArm.z = 0.25 * env;
          dst.rightUpperArm.z = -0.4 * env;
          dst.rightLowerArm.z = -0.25 * env;
          break;
        }
        case "sleepy": {
          const droop =
            u < 0.72 ? smoothPulse(u / 0.72) : ((1 - u) / 0.28) * 0.2;
          dst.spine.x += 0.14 * droop;
          dst.head.x += 0.34 * droop;
          dst.head.z -= 0.18 * droop;
          break;
        }
      }
    }

    const lerpF = !this.initialized || !isAnim ? 1 : 1 - Math.exp(-delta * 9.2);
    this.initialized = true;

    for (const k of keys) {
      const cur = this.currentBones[k];
      const tgt = dst[k];
      cur.x += (tgt.x - cur.x) * lerpF;
      cur.y += (tgt.y - cur.y) * lerpF;
      cur.z += (tgt.z - cur.z) * lerpF;
      rig.bones[k].rotation.set(cur.x, cur.y, cur.z);
    }

    this.currentRootY += (rootPosY - this.currentRootY) * lerpF;
    this.currentRootX += (rootPosX - this.currentRootX) * lerpF;
    const rotLerp =
      this.activeAction === "spin" ? 1 - Math.exp(-delta * 16) : lerpF;
    this.currentRootRotY += (rootRotY - this.currentRootRotY) * rotLerp;

    rootGroup.position.y = baseRootY + this.currentRootY;
    rootGroup.position.x = this.currentRootX;
    rootGroup.rotation.y = userOrbitYaw + this.currentRootRotY;
  }

  private animateProps(
    props: AnimatedCharacterProps,
    delta: number,
    elapsed: number,
    target: PoseTarget
  ): void {
    // Organic cat ear twitches
    if (props.leftEar || props.rightEar) {
      this.earTwitchTimer -= delta;
      if (this.earTwitchTimer <= 0 && this.earTwitchProgress < 0) {
        this.earTwitchProgress = 0;
        this.earTwitchSide = Math.random() > 0.5 ? 1 : -1;
        this.earTwitchTimer = 2.6 + Math.random() * 3.8;
      }
      let twitch = 0;
      if (this.earTwitchProgress >= 0) {
        this.earTwitchProgress += delta / 0.22;
        if (this.earTwitchProgress >= 1) {
          this.earTwitchProgress = -1;
        } else {
          twitch = Math.sin(this.earTwitchProgress * Math.PI) * 0.22;
        }
      }
      const perk = target.earPerk;
      if (props.leftEar) {
        props.leftEar.rotation.z =
          -0.32 - perk * 0.14 - (this.earTwitchSide > 0 ? twitch : 0);
      }
      if (props.rightEar) {
        props.rightEar.rotation.z =
          0.32 + perk * 0.14 + (this.earTwitchSide < 0 ? twitch : 0);
      }
    }

    // Whale / cat / dragon tail smooth wave wagging
    if (props.tailRoot) {
      const wag =
        Math.sin(elapsed * target.tailWagSpeed) * target.tailWagAmp;
      props.tailRoot.rotation.y = wag;
      props.tailRoot.rotation.z = wag * 0.32;
      if (props.tailTip) {
        props.tailTip.rotation.z =
          0.2 + Math.sin(elapsed * target.tailWagSpeed - 0.8) * target.tailWagAmp * 0.9;
      }
    }

    // Springy ahoge bounce
    if (props.ahoge) {
      props.ahoge.rotation.z =
        Math.sin(elapsed * 2.4) * 0.08 + target.earPerk * 0.1;
      props.ahoge.rotation.x = Math.cos(elapsed * 1.9) * 0.06;
    }

    // Knitted red scarf front tails gentle sway
    if (props.scarfTails && props.scarfTails.length > 0) {
      props.scarfTails.forEach((tail, idx) => {
        const phase = idx * 0.9;
        tail.rotation.z =
          (idx === 0 ? 0.06 : -0.14) + Math.sin(elapsed * 1.7 + phase) * 0.035;
        tail.rotation.x = -0.14 + Math.cos(elapsed * 1.3 + phase) * 0.025;
      });
    }
  }

  private computeTargetPose(input: {
    armSign: number;
    pitchSign: number;
    elapsed: number;
    isAnim: boolean;
    pose: string;
    emotion: string;
    smoothYaw: number;
    smoothPitch: number;
    voiceLevel: number;
  }): PoseTarget {
    const {
      armSign,
      pitchSign,
      elapsed,
      isAnim,
      pose,
      emotion,
      smoothYaw,
      smoothPitch,
      voiceLevel,
    } = input;

    const b = emptyBones();
    const breath = isAnim ? Math.sin(elapsed * 1.65) : 0;
    const slowSway = isAnim ? Math.sin(elapsed * 0.85) : 0;
    const talkPulse = isAnim ? voiceLevel : 0;

    // 1. Natural relaxed resting stance (far more alive than static T-pose)
    b.spine.z = slowSway * 0.02;
    b.spine.x = breath * 0.014 * pitchSign;
    b.chest.x = breath * 0.022 * pitchSign;
    b.chest.z = slowSway * 0.018;
    b.upperChest.x = breath * 0.012 * pitchSign;

    b.leftShoulder.z = armSign * (-0.03 - breath * 0.025);
    b.rightShoulder.z = -armSign * (-0.03 - breath * 0.025);

    // Relaxed natural arms with gentle breathing sway & slight elbow softness
    b.leftUpperArm.z = armSign * (1.16 + breath * 0.025);
    b.leftUpperArm.x = armSign * (0.06 + slowSway * 0.02);
    b.leftUpperArm.y = -0.08 - talkPulse * 0.14;

    b.rightUpperArm.z = -armSign * (1.16 + breath * 0.025);
    b.rightUpperArm.x = armSign * (0.06 - slowSway * 0.02);
    b.rightUpperArm.y = 0.08 + talkPulse * 0.14;

    b.leftLowerArm.z = armSign * 0.16;
    b.leftLowerArm.y = -0.18 - talkPulse * 0.22;
    b.rightLowerArm.z = -armSign * 0.16;
    b.rightLowerArm.y = 0.18 + talkPulse * 0.22;

    // Head + neck gaze tracking & speaking nod
    const baseYaw = smoothYaw * 0.26 + slowSway * 0.04;
    const basePitch =
      (smoothPitch * 0.15 +
        (pose === "sleeping" || emotion === "sleepy" ? 0.16 : 0) -
        talkPulse * 0.05) *
      pitchSign;
    b.neck.y = baseYaw * 0.35;
    b.neck.x = basePitch * 0.35;
    b.head.y = baseYaw * 0.65;
    b.head.x = basePitch * 0.65;
    b.head.z = armSign * (slowSway * 0.045 - smoothYaw * 0.055);

    let rootPosY = breath * 0.005;
    let rootPosX = slowSway * 0.005;
    let rootRotY = 0;
    let expressionOverride: ExpressionOverride | null = null;
    let tailWagSpeed = 2.2;
    let tailWagAmp = 0.18;
    let earPerk = 0;

    // 2. Context-driven continuous pose choreography (when no explicit one-shot action is overriding)
    if (isAnim && !this.activeAction) {
      if (pose === "coding" || pose === "automating") {
        // Focused typing motion
        const tapL = Math.sin(elapsed * 12.5) * 0.08;
        const tapR = Math.sin(elapsed * 12.5 + 1.8) * 0.08;
        b.leftUpperArm.z = armSign * 0.88;
        b.leftUpperArm.y = -0.58;
        b.leftUpperArm.x = armSign * 0.24;
        b.leftLowerArm.y = -0.92;
        b.leftLowerArm.x = armSign * (0.18 + tapL);

        b.rightUpperArm.z = -armSign * 0.88;
        b.rightUpperArm.y = 0.58;
        b.rightUpperArm.x = armSign * 0.24;
        b.rightLowerArm.y = 0.92;
        b.rightLowerArm.x = armSign * (0.18 + tapR);

        b.head.x += 0.08 * pitchSign + Math.sin(elapsed * 2.4) * 0.03 * pitchSign;
        tailWagSpeed = 3.2;
        tailWagAmp = 0.12;
      } else if (pose === "thinking" || pose === "browsing") {
        // Right hand gently raised near chin, slight head tilt
        b.rightUpperArm.z = -armSign * 0.45;
        b.rightUpperArm.y = 0.92;
        b.rightUpperArm.x = armSign * 0.25;
        b.rightLowerArm.y = 1.62;
        b.rightLowerArm.z = -armSign * -0.45;
        b.leftUpperArm.z = armSign * 1.04;
        b.leftUpperArm.y = -0.42;
        b.leftLowerArm.y = -0.88;
        b.head.z += armSign * 0.11;
        b.head.x -= 0.04 * pitchSign;
        earPerk = 0.35;
      } else if (pose === "designing") {
        // Creative sketching gesture with right hand
        const sketch = Math.sin(elapsed * 5.2);
        b.rightUpperArm.z = -armSign * (0.68 - sketch * 0.08);
        b.rightUpperArm.y = 0.72;
        b.rightLowerArm.y = 1.15;
        b.rightHand.z = -armSign * sketch * 0.25;
        b.head.z += armSign * -0.06;
        tailWagSpeed = 3.4;
      } else if (pose === "celebrate" || emotion === "ecstatic") {
        const hop = Math.abs(Math.sin(elapsed * 5.4));
        rootPosY += hop * 0.026;
        b.leftUpperArm.z = armSign * (-0.38 + Math.sin(elapsed * 5.4) * 0.12);
        b.leftUpperArm.y = -0.25;
        b.leftLowerArm.z = armSign * -0.25;
        b.rightUpperArm.z = -armSign * (-0.38 - Math.sin(elapsed * 5.4) * 0.12);
        b.rightUpperArm.y = 0.25;
        b.rightLowerArm.z = -armSign * -0.25;
        tailWagSpeed = 6.2;
        tailWagAmp = 0.42;
        earPerk = 0.7;
      } else if (pose === "sleeping" || emotion === "sleepy") {
        const nodOff = Math.sin(elapsed * 1.15);
        b.spine.x += 0.06 * pitchSign;
        b.head.x += (0.18 + Math.max(0, nodOff) * 0.1) * pitchSign;
        b.head.z += armSign * 0.12;
        tailWagSpeed = 0.9;
        tailWagAmp = 0.08;
        earPerk = -0.5;
      } else if (pose === "approval") {
        b.rightUpperArm.z = -armSign * 0.55;
        b.rightUpperArm.y = 0.52;
        b.rightLowerArm.y = 1.1;
        b.head.z += armSign * -0.1;
        earPerk = 0.8;
      }
    }

    // 3. Explicit interactive one-shot action choreography
    if (isAnim && this.activeAction) {
      const u = clamp(
        this.actionElapsed / Math.max(0.1, this.actionDuration),
        0,
        1
      );
      const env = envelope(u, 0.16, 0.22);

      switch (this.activeAction) {
        case "wave": {
          // Enthusiastic right-hand wave!
          const waveOsc = Math.sin(this.actionElapsed * 9.5);
          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * (-0.18) * env;
          b.rightUpperArm.y = 0.32 * env;
          b.rightUpperArm.x = armSign * 0.15 * env;
          b.rightLowerArm.z = -armSign * (-0.78 + waveOsc * 0.34) * env;
          b.rightLowerArm.y = 0.42 * env;
          b.rightHand.z = -armSign * waveOsc * 0.22 * env;

          // Left arm cute balance
          b.leftUpperArm.z += armSign * -0.14 * env;
          b.chest.z += armSign * -0.05 * env;
          b.head.z += armSign * 0.12 * env;
          b.head.y += -0.08 * env;
          rootPosY += Math.abs(waveOsc) * 0.008 * env;
          tailWagSpeed = 5.4;
          tailWagAmp = 0.36;
          earPerk = 0.6 * env;
          expressionOverride = { happy: 0.78 * env };
          break;
        }

        case "cheer": {
          // Joyful two-arm V-cheer with bouncy hops!
          const hop = Math.abs(Math.sin(this.actionElapsed * 7.2));
          const sway = Math.sin(this.actionElapsed * 7.2);
          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * (-0.58 + sway * 0.14) * env;
          b.leftUpperArm.y = -0.22 * env;
          b.leftLowerArm.z = armSign * -0.22 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * (-0.58 - sway * 0.14) * env;
          b.rightUpperArm.y = 0.22 * env;
          b.rightLowerArm.z = -armSign * -0.22 * env;

          b.chest.x -= 0.08 * pitchSign * env;
          b.head.x -= 0.08 * pitchSign * env;
          rootPosY += hop * 0.036 * env;
          tailWagSpeed = 7.4;
          tailWagAmp = 0.48;
          earPerk = 0.9 * env;
          expressionOverride = { happy: 0.96 * env, surprised: 0.16 * env };
          break;
        }

        case "wink": {
          // Idol pose: playful head tilt, right hand up by cheek, single eye wink!
          const winkEnv = envelope(u, 0.2, 0.25);
          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.12 * env;
          b.rightUpperArm.y = 0.65 * env;
          b.rightLowerArm.z = -armSign * -0.82 * env;
          b.rightLowerArm.y = 0.85 * env;
          b.rightHand.z = -armSign * 0.2 * env;

          b.leftUpperArm.z += armSign * -0.16 * env;
          b.leftLowerArm.y -= 0.35 * env;

          b.chest.y += -0.12 * env;
          b.head.z += armSign * -0.18 * env;
          b.head.y += 0.14 * env;
          tailWagSpeed = 4.6;
          tailWagAmp = 0.32;
          earPerk = 0.55 * env;
          expressionOverride = {
            happy: 0.68 * env,
            blinkLeft: 0.95 * winkEnv,
            blinkRight: 0,
          };
          break;
        }

        case "shy": {
          // Cute blushing shy fidget: hands drawn together near chest, shoulders shrugged, gentle sway
          const fidget = Math.sin(this.actionElapsed * 5.2);
          b.leftShoulder.z += armSign * -0.14 * env;
          b.rightShoulder.z += -armSign * -0.14 * env;

          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * 0.92 * env;
          b.leftUpperArm.y = -0.68 * env;
          b.leftLowerArm.y = -1.35 * env;
          b.leftLowerArm.z = armSign * -0.45 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.92 * env;
          b.rightUpperArm.y = 0.68 * env;
          b.rightLowerArm.y = 1.35 * env;
          b.rightLowerArm.z = -armSign * -0.45 * env;

          b.spine.y += fidget * 0.12 * env;
          b.head.x += 0.15 * pitchSign * env;
          b.head.z += armSign * (0.14 + fidget * 0.06) * env;
          tailWagSpeed = 3.8;
          tailWagAmp = 0.28;
          earPerk = -0.35 * env;
          expressionOverride = { happy: 0.45 * env, relaxed: 0.52 * env };
          break;
        }

        case "think": {
          // Classic anime chin-rest thinking pose
          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.44 * env;
          b.rightUpperArm.y = 0.96 * env;
          b.rightUpperArm.x = armSign * 0.22 * env;
          b.rightLowerArm.y = 1.72 * env;
          b.rightLowerArm.z = -armSign * -0.52 * env;

          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * 0.98 * env;
          b.leftUpperArm.y = -0.52 * env;
          b.leftLowerArm.y = -1.12 * env;

          b.head.z += armSign * 0.16 * env;
          b.head.y += 0.12 * env;
          b.head.x += (-0.06 + Math.sin(this.actionElapsed * 2.2) * 0.04) * pitchSign * env;
          tailWagSpeed = 1.6;
          tailWagAmp = 0.12;
          earPerk = 0.4 * env;
          expressionOverride = { relaxed: 0.45 * env };
          break;
        }

        case "dance": {
          // Upbeat side-to-side rhythmic anime groove!
          const beat = this.actionElapsed * 6.4;
          const groove = Math.sin(beat);
          const bounce = Math.abs(Math.cos(beat));

          rootPosX += groove * 0.022 * env;
          rootPosY += bounce * 0.024 * env;
          b.hips.z += armSign * groove * 0.08 * env;
          b.spine.z += armSign * -groove * 0.09 * env;
          b.chest.y += groove * 0.16 * env;

          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * (0.42 + groove * 0.36) * env;
          b.leftUpperArm.y = -0.35 * env;
          b.leftLowerArm.z = armSign * (-0.65 - groove * 0.25) * env;
          b.leftLowerArm.y = -0.55 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * (0.42 - groove * 0.36) * env;
          b.rightUpperArm.y = 0.35 * env;
          b.rightLowerArm.z = -armSign * (-0.65 + groove * 0.25) * env;
          b.rightLowerArm.y = 0.55 * env;

          b.head.z += armSign * groove * 0.14 * env;
          b.head.x += (bounce - 0.5) * 0.08 * pitchSign * env;
          tailWagSpeed = 6.4;
          tailWagAmp = 0.46;
          earPerk = 0.65 * env;
          expressionOverride = { happy: 0.86 * env };
          break;
        }

        case "spin": {
          // Graceful 360-degree twirl showing off spring-bone hair!
          const easeSpin =
            u < 0.5 ? 2 * u * u : 1 - Math.pow(-2 * u + 2, 2) / 2;
          rootRotY = easeSpin * Math.PI * 2;
          rootPosY += Math.sin(u * Math.PI) * 0.032;

          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * 0.25 * env;
          b.leftUpperArm.y = -0.18 * env;
          b.leftLowerArm.z = armSign * -0.28 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.25 * env;
          b.rightUpperArm.y = 0.18 * env;
          b.rightLowerArm.z = -armSign * -0.28 * env;

          b.head.z += armSign * -0.1 * env;
          tailWagSpeed = 8.0;
          tailWagAmp = 0.45;
          earPerk = 0.8 * env;
          expressionOverride = { happy: 0.9 * env };
          break;
        }

        case "stretch": {
          // Refreshing overhead arms stretch & deep sigh
          const arch = Math.sin(u * Math.PI);
          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * (-0.98) * env;
          b.leftUpperArm.y = -0.12 * env;
          b.leftLowerArm.z = armSign * 0.22 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * (-0.98) * env;
          b.rightUpperArm.y = 0.12 * env;
          b.rightLowerArm.z = -armSign * 0.22 * env;

          b.spine.x -= 0.12 * pitchSign * arch;
          b.chest.x -= 0.1 * pitchSign * arch;
          b.head.x -= 0.14 * pitchSign * arch;
          rootPosY += arch * 0.018;
          tailWagSpeed = 1.8;
          tailWagAmp = 0.22;
          expressionOverride = { relaxed: 0.82 * env, happy: 0.35 * env };
          break;
        }

        case "bow": {
          // Graceful polite bow
          const bowCurve = Math.sin(u * Math.PI);
          b.spine.x += 0.26 * pitchSign * bowCurve;
          b.chest.x += 0.18 * pitchSign * bowCurve;
          b.neck.x += 0.12 * pitchSign * bowCurve;
          b.head.x += 0.16 * pitchSign * bowCurve;

          b.leftUpperArm.z += armSign * 0.08 * bowCurve;
          b.leftUpperArm.y = -0.35 * bowCurve;
          b.leftLowerArm.y = -0.58 * bowCurve;

          b.rightUpperArm.z -= armSign * 0.08 * bowCurve;
          b.rightUpperArm.y = 0.35 * bowCurve;
          b.rightLowerArm.y = 0.58 * bowCurve;

          expressionOverride = { happy: 0.55 * bowCurve, relaxed: 0.4 * bowCurve };
          break;
        }

        case "nod": {
          // Warm affirmative double-nod + hand over heart
          const nodWave = Math.sin(u * Math.PI * 4) * 0.5 + 0.5;
          b.head.x += nodWave * 0.24 * pitchSign * env;
          b.neck.x += nodWave * 0.08 * pitchSign * env;
          b.chest.x += nodWave * 0.04 * pitchSign * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.88 * env;
          b.rightUpperArm.y = 0.72 * env;
          b.rightLowerArm.y = 1.48 * env;
          b.rightLowerArm.z = -armSign * -0.45 * env;

          tailWagSpeed = 4.2;
          tailWagAmp = 0.28;
          expressionOverride = { happy: 0.72 * env };
          break;
        }

        case "petted": {
          // Affectionate nuzzle into headpat!
          const nuzzle = Math.sin(this.actionElapsed * 4.4);
          b.head.z += armSign * (0.2 + nuzzle * 0.09) * env;
          b.head.x += 0.08 * pitchSign * env;
          b.leftShoulder.z += armSign * -0.12 * env;
          b.rightShoulder.z += -armSign * -0.12 * env;
          b.leftUpperArm.z += armSign * -0.18 * env;
          b.leftLowerArm.y -= 0.6 * env;
          b.rightUpperArm.z -= armSign * -0.18 * env;
          b.rightLowerArm.y += 0.6 * env;
          rootPosY += Math.abs(nuzzle) * 0.008 * env;
          tailWagSpeed = 6.8;
          tailWagAmp = 0.44;
          earPerk = -0.45 * env;
          expressionOverride = { happy: 0.92 * env, relaxed: 0.65 * env };
          break;
        }

        case "typing": {
          const tapL = Math.sin(this.actionElapsed * 15) * 0.11;
          const tapR = Math.sin(this.actionElapsed * 15 + 1.9) * 0.11;
          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * 0.84 * env;
          b.leftUpperArm.y = -0.62 * env;
          b.leftUpperArm.x = armSign * 0.28 * env;
          b.leftLowerArm.y = -1.0 * env;
          b.leftLowerArm.x = armSign * (0.2 + tapL) * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.84 * env;
          b.rightUpperArm.y = 0.62 * env;
          b.rightUpperArm.x = armSign * 0.28 * env;
          b.rightLowerArm.y = 1.0 * env;
          b.rightLowerArm.x = armSign * (0.2 + tapR) * env;

          b.head.x += 0.1 * pitchSign * env;
          b.head.y += Math.sin(this.actionElapsed * 3.2) * 0.08 * env;
          expressionOverride = { relaxed: 0.32 * env, happy: 0.22 * env };
          break;
        }

        case "surprised": {
          // Cute startled jump-back with hands up near chest
          const pop = Math.sin(Math.min(1, u * 1.5) * Math.PI);
          rootPosY += pop * 0.032;
          b.spine.x -= 0.12 * pitchSign * env;
          b.head.x -= 0.08 * pitchSign * env;

          b.leftUpperArm.z =
            b.leftUpperArm.z * (1 - env) + armSign * 0.56 * env;
          b.leftUpperArm.y = -0.52 * env;
          b.leftLowerArm.y = -1.25 * env;
          b.leftLowerArm.z = armSign * -0.58 * env;

          b.rightUpperArm.z =
            b.rightUpperArm.z * (1 - env) + -armSign * 0.56 * env;
          b.rightUpperArm.y = 0.52 * env;
          b.rightLowerArm.y = 1.25 * env;
          b.rightLowerArm.z = -armSign * -0.58 * env;

          earPerk = 1.0 * env;
          tailWagSpeed = 7.2;
          tailWagAmp = 0.35;
          expressionOverride = { surprised: 0.92 * env };
          break;
        }

        case "sleepy": {
          // Drowsy nod-off followed by cute wake-up bob
          const droop = u < 0.72 ? smoothPulse(u / 0.72) : (1 - u) / 0.28 * 0.2;
          b.spine.x += 0.12 * pitchSign * droop;
          b.head.x += 0.34 * pitchSign * droop;
          b.head.z += armSign * 0.18 * droop;
          b.leftShoulder.z += armSign * 0.08 * droop;
          b.rightShoulder.z += -armSign * 0.08 * droop;
          tailWagSpeed = 0.8;
          tailWagAmp = 0.06;
          earPerk = -0.6 * env;
          expressionOverride = { relaxed: 0.75 * env, sleepClosed: u > 0.14 && u < 0.78 };
          break;
        }
      }
    }

    return {
      bones: b,
      rootPosY,
      rootPosX,
      rootRotY,
      expressionOverride,
      tailWagSpeed,
      tailWagAmp,
      earPerk,
    };
  }
}

function smoothPulse(t: number): number {
  const k = clamp(t, 0, 1);
  return k * k * (3 - 2 * k);
}
