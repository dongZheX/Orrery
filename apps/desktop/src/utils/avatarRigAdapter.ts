import * as THREE from "three";
import type { VRM, VRMHumanBoneName } from "@pixiv/three-vrm";
import type { AnimatedCharacterProps } from "./characterStyling3d";
import type { RiggedHumanoidHandle } from "./autoRigHumanoidGlb";

export type RigAdapterKind =
  | "vrm"
  | "skinned_glb"
  | "auto_rigged_glb"
  | "elastic_pet";

export interface RigAdapterSummary {
  kind: RigAdapterKind;
  label: string;
  boneCount: number;
  hasFaceExpressions: boolean;
}

export interface EulerTriplet {
  /** +pitch = nod/lean forward, -pitch = tilt back */
  pitch: number;
  /** +yaw = turn toward character's left, -yaw = turn toward character's right */
  yaw: number;
  /** +roll = lean toward character's right, -roll = lean toward character's left */
  roll: number;
}

export interface ArmPoseSemantic {
  /** 0 = relaxed at side, 0.5 = horizontal, +1 = raised high above head */
  raise: number;
  /** 0 = neutral, +1 = swung forward toward viewer, -0.5 = pulled slightly back */
  forward: number;
  /** 0 = neutral, +1 = brought inward across chest/lips/chin, -0.5 = flared out (hands-on-hips) */
  inward: number;
  /** Axial arm twist (-1..+1) */
  twist: number;
  /** 0 = relaxed straight, +1 = forearm bent warmly toward chest/face/hip */
  elbowBend: number;
  /** Explicit vertical aim for bent forearm: -1=down to hips, 0=horizontal chest/waist, +0.42=chin/lips, +0.72=cheek, +1=overhead */
  forearmPitch: number;
  /** Forearm lateral wave/sweep (-1..+1) */
  elbowWave: number;
  /** Wrist wave/tilt (-1..+1) */
  handTilt: number;
}

export type ActionFxKind =
  | "kiss_hearts"
  | "love_hearts"
  | "tsundere_puff"
  | "sparkles"
  | "sleep_zzz"
  | "magic_sparks"
  | "surprise_pop";

export interface ActionFxCue {
  id: number;
  kind: ActionFxKind;
}

export interface LegPoseSemantic {
  /** Forward thigh lift (-0.4..+1; negative pulls thigh back for cute heel-pop!) */
  raise: number;
  /** Outward leg spread (-0.4..+0.5) */
  spread: number;
  /** Knee flexion (0..1) */
  kneeBend: number;
  /** Thigh axial twist (-0.5..+0.5; + = cute inward knee/pigeon-toe, - = outward turnout) */
  twist: number;
  /** Ankle/foot pitch (-0.5..+1; + = pointed toe / tiptoe pop!) */
  footPitch: number;
}

export interface ExpressionOverride {
  happy?: number;
  angry?: number;
  sad?: number;
  relaxed?: number;
  surprised?: number;
  /** Open mouth ('aa' VRM expression for surprise/cheer) */
  aa?: number;
  /** Puckered kiss mouth ('ou' VRM expression) */
  ou?: number;
  blinkLeft?: number;
  blinkRight?: number;
  sleepClosed?: boolean;
}

/**
 * Model-agnostic normalized motion frame produced by any Portable Motion Clip.
 * Every 3D avatar adapter (VRM, pre-rigged GLB, 13-bone auto-rigged figurine GLB,
 * and elastic 3D pet GLB) retargets this single unified representation into its
 * native bone/transform space.
 */
export interface NormalizedMotionPose {
  hips: EulerTriplet;
  spine: EulerTriplet;
  chest: EulerTriplet;
  neck: EulerTriplet;
  head: EulerTriplet;
  leftArm: ArmPoseSemantic;
  rightArm: ArmPoseSemantic;
  leftLeg: LegPoseSemantic;
  rightLeg: LegPoseSemantic;
  rootPosY: number;
  rootPosX: number;
  rootRotY: number;
  rootPitch: number;
  rootRoll: number;
  /** Subtle elastic vertical stretch (>0 taller/narrower, <0 squashed/wider) */
  squashY: number;
  expressionOverride: ExpressionOverride | null;
  tailWagSpeed: number;
  tailWagAmp: number;
  earPerk: number;
}

export function createNeutralMotionPose(): NormalizedMotionPose {
  return {
    hips: { pitch: 0, yaw: 0, roll: 0 },
    spine: { pitch: 0, yaw: 0, roll: 0 },
    chest: { pitch: 0, yaw: 0, roll: 0 },
    neck: { pitch: 0, yaw: 0, roll: 0 },
    head: { pitch: 0, yaw: 0, roll: 0 },
    leftArm: {
      raise: 0,
      forward: 0,
      inward: 0,
      twist: 0,
      elbowBend: 0,
      forearmPitch: 0.25,
      elbowWave: 0,
      handTilt: 0,
    },
    rightArm: {
      raise: 0,
      forward: 0,
      inward: 0,
      twist: 0,
      elbowBend: 0,
      forearmPitch: 0.25,
      elbowWave: 0,
      handTilt: 0,
    },
    leftLeg: { raise: 0, spread: 0, kneeBend: 0, twist: 0, footPitch: 0 },
    rightLeg: { raise: 0, spread: 0, kneeBend: 0, twist: 0, footPitch: 0 },
    rootPosY: 0,
    rootPosX: 0,
    rootRotY: 0,
    rootPitch: 0,
    rootRoll: 0,
    squashY: 0,
    expressionOverride: null,
    tailWagSpeed: 2.0,
    tailWagAmp: 0.18,
    earPerk: 0,
  };
}

export interface UniversalRigAdapter {
  readonly summary: RigAdapterSummary;
  applyPose(params: {
    pose: NormalizedMotionPose;
    rootGroup: THREE.Group;
    baseRootY: number;
    userOrbitYaw: number;
    delta: number;
    elapsed: number;
    isAnim: boolean;
    smoothFactor: number;
    rotSmoothFactor: number;
  }): ExpressionOverride | null;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function lerp(cur: number, dst: number, f: number): number {
  return cur + (dst - cur) * f;
}

interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/**
 * Computes exact anatomical 3D unit directions (in character-local space: +Y up, +Z toward viewer,
 * +X character's left / -X character's right) for upper arm and forearm from model-agnostic semantics.
 *
 * Because every rig adapter aligns its own measured rest-pose arm vectors to these same 3D directions
 * via shortest-arc quaternions, gestures like blow_kiss (hand to lips -> push out), wave (overhead),
 * tsundere (hands on hips), think (hand to chin), and shy (hands across chest) hit the exact same
 * recognizable silhouette across VRM 0.x/1.0, auto-rigged static GLBs, and pre-rigged GLBs.
 */
function computeArmTargetDirections(
  side: 1 | -1,
  arm: ArmPoseSemantic,
  outUpper: THREE.Vector3,
  outLower: THREE.Vector3,
  raiseScale = 1.0
): void {
  const raise = clamp(arm.raise * raiseScale, -0.25, 1.15);
  const forward = clamp(arm.forward, -0.45, 1.15);
  const inward = clamp(arm.inward, -0.65, 1.0);
  const elbowBend = clamp(arm.elbowBend, 0, 1.0);
  const forearmPitch = clamp(arm.forearmPitch, -1.0, 1.0);
  const elbowWave = clamp(arm.elbowWave, -1.0, 1.0);

  // Upper arm direction in character space
  const ux =
    side *
    (0.24 + 0.56 * Math.sin(raise * Math.PI * 0.72) - inward * 0.72);
  const uy =
    -Math.cos(raise * Math.PI * 0.85) * (1.0 - forward * 0.35) +
    raise * forward * 0.42;
  const uz = forward * 1.02 + 0.04;
  outUpper.set(ux, uy, uz).normalize();

  // Forearm direction in character space — controlled explicitly by forearmPitch
  // so typing stays at desk height, shy stays at chest, think hits chin, blow_kiss hits lips,
  // wink frames cheek, and wave/cheer rise cleanly overhead without ever facepalming!
  if (forearmPitch <= -0.35 || inward < -0.15) {
    // Hands-on-hips (tsundere / akimbo): elbow flared out, forearm folds down & inward onto waist/hip
    const downY = Math.min(-0.55, forearmPitch * 0.95);
    outLower.set(-side * 0.88, downY, 0.24).normalize();
  } else {
    const bx = -side * (0.24 + inward * 0.82) + side * elbowWave * 0.92;
    const by = forearmPitch * 1.12;
    const bz = Math.max(
      0.16,
      0.72 - Math.abs(forearmPitch) * 0.38 - Math.max(0, inward) * 0.22
    );
    outLower.set(bx, by, bz).normalize();
  }

  // Blend straight-arm continuation -> bent forearm target
  outLower.lerpVectors(outUpper, outLower, elbowBend).normalize();
}

const _tmpUpperTarget = new THREE.Vector3();
const _tmpLowerTarget = new THREE.Vector3();
const _tmpLowerInUpper = new THREE.Vector3();
const _tmpQUpperInv = new THREE.Quaternion();

function solveTwoBoneArmQuaternions(
  restUpper: THREE.Vector3,
  restLower: THREE.Vector3,
  targetUpper: THREE.Vector3,
  targetLower: THREE.Vector3,
  outUpperQ: THREE.Quaternion,
  outLowerQ: THREE.Quaternion
): void {
  outUpperQ.setFromUnitVectors(restUpper, targetUpper);
  _tmpQUpperInv.copy(outUpperQ).invert();
  _tmpLowerInUpper.copy(targetLower).applyQuaternion(_tmpQUpperInv).normalize();
  outLowerQ.setFromUnitVectors(restLower, _tmpLowerInUpper);
}

// ============================================================================
// 1. VRM Rig Adapter (VRM 0.x & VRM 1.0 full humanoid + expressions + props)
// ============================================================================

const VRM_BONE_KEYS: VRMHumanBoneName[] = [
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
  "leftUpperLeg",
  "leftLowerLeg",
  "leftFoot",
  "rightUpperLeg",
  "rightLowerLeg",
  "rightFoot",
];

export class VrmRigAdapter implements UniversalRigAdapter {
  public readonly summary: RigAdapterSummary;
  private vrm: VRM;
  private isVrm0: boolean;
  private props: AnimatedCharacterProps | null;
  private curBones: Record<string, Vec3> = {};
  private curArmQuats: Record<
    "leftUpperArm" | "leftLowerArm" | "rightUpperArm" | "rightLowerArm",
    THREE.Quaternion
  > = {
    leftUpperArm: new THREE.Quaternion(),
    leftLowerArm: new THREE.Quaternion(),
    rightUpperArm: new THREE.Quaternion(),
    rightLowerArm: new THREE.Quaternion(),
  };
  private tmpQUpper = new THREE.Quaternion();
  private tmpQLower = new THREE.Quaternion();
  private restLeftDir = new THREE.Vector3();
  private restRightDir = new THREE.Vector3();
  private curRootY = 0;
  private curRootX = 0;
  private curRootRotY = 0;
  private earTwitchTimer = 2.6;
  private earTwitchProgress = -1;
  private earTwitchSide: 1 | -1 = 1;

  constructor(vrm: VRM, isVrm0: boolean, props?: AnimatedCharacterProps | null) {
    this.vrm = vrm;
    this.isVrm0 = isVrm0;
    this.props = props ?? null;
    this.restLeftDir.set(isVrm0 ? -1 : 1, 0, 0);
    this.restRightDir.set(isVrm0 ? 1 : -1, 0, 0);

    let count = 0;
    for (const k of VRM_BONE_KEYS) {
      this.curBones[k] = { x: 0, y: 0, z: 0 };
      if (vrm.humanoid?.getNormalizedBoneNode(k)) count += 1;
    }
    this.summary = {
      kind: "vrm",
      label: `VRM 规范骨骼 (${count}骨)`,
      boneCount: count,
      hasFaceExpressions: Boolean(vrm.expressionManager),
    };
  }

  public applyPose(params: {
    pose: NormalizedMotionPose;
    rootGroup: THREE.Group;
    baseRootY: number;
    userOrbitYaw: number;
    delta: number;
    elapsed: number;
    isAnim: boolean;
    smoothFactor: number;
    rotSmoothFactor: number;
  }): ExpressionOverride | null {
    const {
      pose,
      rootGroup,
      baseRootY,
      userOrbitYaw,
      delta,
      elapsed,
      isAnim,
      smoothFactor,
      rotSmoothFactor,
    } = params;
    const armSign = this.isVrm0 ? 1 : -1;
    const pitchSign = this.isVrm0 ? -1 : 1;

    const lArm = pose.leftArm;
    const rArm = pose.rightArm;

    // NOTE on VRM 0.x coordinate flip: VRMUtils.rotateVRM0 rotates 180 deg around Y,
    // which flips BOTH X (pitch) AND Z (roll) in normalized bone space!
    // Multiplying both pitch and roll by pitchSign ensures VRM 0.x tilts/nods identically to VRM 1.0 & GLBs.
    // Also counter-rotate upper legs against hips.roll/pitch so pelvis pops keep standing feet planted!
    const hipsRollZ = pitchSign * pose.hips.roll;
    const hipsPitchX = pitchSign * pose.hips.pitch;

    const dst: Record<string, Vec3> = {
      hips: {
        x: hipsPitchX,
        y: pose.hips.yaw,
        z: hipsRollZ,
      },
      spine: {
        x: pitchSign * pose.spine.pitch,
        y: pose.spine.yaw,
        z: pitchSign * pose.spine.roll,
      },
      chest: {
        x: pitchSign * pose.chest.pitch * 0.65,
        y: pose.chest.yaw * 0.65,
        z: pitchSign * pose.chest.roll * 0.65,
      },
      upperChest: {
        x: pitchSign * pose.chest.pitch * 0.45,
        y: pose.chest.yaw * 0.45,
        z: pitchSign * pose.chest.roll * 0.45,
      },
      neck: {
        x: pitchSign * pose.neck.pitch,
        y: pose.neck.yaw,
        z: pitchSign * pose.neck.roll,
      },
      head: {
        x: pitchSign * pose.head.pitch,
        y: pose.head.yaw,
        z: pitchSign * pose.head.roll,
      },
      leftShoulder: {
        x: 0,
        y: 0,
        z: armSign * (-lArm.raise * 0.14),
      },
      rightShoulder: {
        x: 0,
        y: 0,
        z: -armSign * (-rArm.raise * 0.14),
      },
      leftUpperArm: {
        x: 0,
        y: 0,
        z: 0,
      },
      rightUpperArm: {
        x: 0,
        y: 0,
        z: 0,
      },
      leftLowerArm: {
        x: 0,
        y: 0,
        z: 0,
      },
      rightLowerArm: {
        x: 0,
        y: 0,
        z: 0,
      },
      leftHand: {
        x: 0,
        y: 0,
        z: armSign * (-lArm.handTilt * 0.42),
      },
      rightHand: {
        x: 0,
        y: 0,
        z: -armSign * (-rArm.handTilt * 0.42),
      },
      leftUpperLeg: {
        x: pitchSign * (-pose.leftLeg.raise * 0.72) - hipsPitchX * 0.7,
        y: -pose.leftLeg.twist * 0.42,
        z: pitchSign * (pose.leftLeg.spread * 0.36) - hipsRollZ * 0.92,
      },
      leftLowerLeg: {
        x: pitchSign * (pose.leftLeg.kneeBend * 1.05),
        y: 0,
        z: 0,
      },
      leftFoot: {
        x: pitchSign * (pose.leftLeg.footPitch * 0.55 - pose.leftLeg.kneeBend * 0.18),
        y: 0,
        z: 0,
      },
      rightUpperLeg: {
        x: pitchSign * (-pose.rightLeg.raise * 0.72) - hipsPitchX * 0.7,
        y: pose.rightLeg.twist * 0.42,
        z: pitchSign * (-pose.rightLeg.spread * 0.36) - hipsRollZ * 0.92,
      },
      rightLowerLeg: {
        x: pitchSign * (pose.rightLeg.kneeBend * 1.05),
        y: 0,
        z: 0,
      },
      rightFoot: {
        x: pitchSign * (pose.rightLeg.footPitch * 0.55 - pose.rightLeg.kneeBend * 0.18),
        y: 0,
        z: 0,
      },
    };

    // Apply quaternion vector-aligned arm retargeting (identical 3D target silhouettes across VRM0 & VRM1!)
    const applyVrmArm = (
      side: 1 | -1,
      arm: ArmPoseSemantic,
      upperKey: "leftUpperArm" | "rightUpperArm",
      lowerKey: "leftLowerArm" | "rightLowerArm",
      restDir: THREE.Vector3
    ) => {
      computeArmTargetDirections(side, arm, _tmpUpperTarget, _tmpLowerTarget);
      if (this.isVrm0) {
        _tmpUpperTarget.set(-_tmpUpperTarget.x, _tmpUpperTarget.y, -_tmpUpperTarget.z);
        _tmpLowerTarget.set(-_tmpLowerTarget.x, _tmpLowerTarget.y, -_tmpLowerTarget.z);
      }
      solveTwoBoneArmQuaternions(
        restDir,
        restDir,
        _tmpUpperTarget,
        _tmpLowerTarget,
        this.tmpQUpper,
        this.tmpQLower
      );
      this.curArmQuats[upperKey].slerp(this.tmpQUpper, smoothFactor);
      this.curArmQuats[lowerKey].slerp(this.tmpQLower, smoothFactor);
      const uNode = this.vrm.humanoid?.getNormalizedBoneNode(upperKey);
      if (uNode) uNode.quaternion.copy(this.curArmQuats[upperKey]);
      const lNode = this.vrm.humanoid?.getNormalizedBoneNode(lowerKey);
      if (lNode) lNode.quaternion.copy(this.curArmQuats[lowerKey]);
    };

    for (const k of VRM_BONE_KEYS) {
      if (
        k === "leftUpperArm" ||
        k === "leftLowerArm" ||
        k === "rightUpperArm" ||
        k === "rightLowerArm"
      ) {
        continue;
      }
      const cur = this.curBones[k];
      const tgt = dst[k];
      cur.x = lerp(cur.x, tgt.x, smoothFactor);
      cur.y = lerp(cur.y, tgt.y, smoothFactor);
      cur.z = lerp(cur.z, tgt.z, smoothFactor);
      const node = this.vrm.humanoid?.getNormalizedBoneNode(k);
      if (node) {
        node.rotation.set(cur.x, cur.y, cur.z);
      }
    }

    applyVrmArm(1, lArm, "leftUpperArm", "leftLowerArm", this.restLeftDir);
    applyVrmArm(-1, rArm, "rightUpperArm", "rightLowerArm", this.restRightDir);

    this.curRootY = lerp(this.curRootY, pose.rootPosY, smoothFactor);
    this.curRootX = lerp(this.curRootX, pose.rootPosX, smoothFactor);
    this.curRootRotY = lerp(this.curRootRotY, pose.rootRotY, rotSmoothFactor);

    rootGroup.position.y = baseRootY + this.curRootY;
    rootGroup.position.x = this.curRootX;
    rootGroup.rotation.y = userOrbitYaw + this.curRootRotY;

    if (this.props && isAnim) {
      this.animateProps(this.props, delta, elapsed, pose);
    }

    return pose.expressionOverride;
  }

  private animateProps(
    props: AnimatedCharacterProps,
    delta: number,
    elapsed: number,
    pose: NormalizedMotionPose
  ): void {
    if (props.leftEar || props.rightEar) {
      this.earTwitchTimer -= delta;
      if (this.earTwitchTimer <= 0 && this.earTwitchProgress < 0) {
        this.earTwitchProgress = 0;
        this.earTwitchSide = Math.random() > 0.5 ? 1 : -1;
        this.earTwitchTimer = 2.4 + Math.random() * 3.5;
      }
      let twitch = 0;
      if (this.earTwitchProgress >= 0) {
        this.earTwitchProgress += delta / 0.22;
        if (this.earTwitchProgress >= 1) {
          this.earTwitchProgress = -1;
        } else {
          twitch = Math.sin(this.earTwitchProgress * Math.PI * 2) * 0.24;
        }
      }
      const perk = pose.earPerk;
      if (props.leftEar) {
        props.leftEar.rotation.z =
          0.22 +
          perk * 0.14 +
          (this.earTwitchSide < 0 ? twitch : 0) +
          Math.sin(elapsed * 1.4) * 0.025;
      }
      if (props.rightEar) {
        props.rightEar.rotation.z =
          -0.22 -
          perk * 0.14 +
          (this.earTwitchSide > 0 ? -twitch : 0) -
          Math.sin(elapsed * 1.4) * 0.025;
      }
    }

    if (props.tailRoot) {
      const phase = elapsed * pose.tailWagSpeed;
      props.tailRoot.rotation.y = Math.sin(phase) * pose.tailWagAmp * 0.72;
      props.tailRoot.rotation.x = Math.cos(phase * 0.7) * pose.tailWagAmp * 0.22;
    }
    if (props.tailTip) {
      const phase = elapsed * pose.tailWagSpeed - 0.55;
      props.tailTip.rotation.y = Math.sin(phase) * pose.tailWagAmp;
      props.tailTip.rotation.x = Math.cos(phase * 0.7) * pose.tailWagAmp * 0.3;
    }

    if (props.ahoge) {
      props.ahoge.rotation.z =
        Math.sin(elapsed * 2.4) * 0.1 + pose.earPerk * 0.18;
      props.ahoge.rotation.x = Math.cos(elapsed * 1.9) * 0.06;
    }

    if (props.scarfTails && props.scarfTails.length > 0) {
      for (let i = 0; i < props.scarfTails.length; i++) {
        const tail = props.scarfTails[i];
        tail.rotation.z = Math.sin(elapsed * 1.8 + i * 0.65) * 0.065;
        tail.rotation.x = 0.1 + Math.cos(elapsed * 1.4 + i * 0.5) * 0.035;
      }
    }
  }
}

// ============================================================================
// 2. Auto-Rigged Static Humanoid GLB Adapter (13-bone silhouette-fitted A-pose)
// ============================================================================

const AUTO_RIG_KEYS = [
  "hips",
  "spine",
  "chest",
  "neck",
  "head",
  "leftUpperArm",
  "leftLowerArm",
  "rightUpperArm",
  "rightLowerArm",
  "leftUpperLeg",
  "leftLowerLeg",
  "rightUpperLeg",
  "rightLowerLeg",
] as const;

export class AutoRiggedHumanoidAdapter implements UniversalRigAdapter {
  public readonly summary: RigAdapterSummary;
  private rig: RiggedHumanoidHandle;
  private curBones: Record<string, Vec3> = {};
  private curArmQuats: Record<
    "leftUpperArm" | "leftLowerArm" | "rightUpperArm" | "rightLowerArm",
    THREE.Quaternion
  > = {
    leftUpperArm: new THREE.Quaternion(),
    leftLowerArm: new THREE.Quaternion(),
    rightUpperArm: new THREE.Quaternion(),
    rightLowerArm: new THREE.Quaternion(),
  };
  private tmpQUpper = new THREE.Quaternion();
  private tmpQLower = new THREE.Quaternion();
  private curRootY = 0;
  private curRootX = 0;
  private curRootRotY = 0;
  private curRootPitch = 0;
  private curRootRoll = 0;

  constructor(rig: RiggedHumanoidHandle) {
    this.rig = rig;
    for (const k of AUTO_RIG_KEYS) {
      this.curBones[k] = { x: 0, y: 0, z: 0 };
    }
    this.summary = {
      kind: "auto_rigged_glb",
      label: rig.hasSplitLegs
        ? `自动全身骨骼 (13骨·${rig.profile === "chibi" ? "萌系" : "二次元"})`
        : `自动上半身骨骼 (裙摆保护·${rig.profile === "chibi" ? "萌系" : "二次元"})`,
      boneCount: rig.hasSplitLegs ? 13 : 9,
      hasFaceExpressions: false,
    };
  }

  public applyPose(params: {
    pose: NormalizedMotionPose;
    rootGroup: THREE.Group;
    baseRootY: number;
    userOrbitYaw: number;
    smoothFactor: number;
    rotSmoothFactor: number;
  }): ExpressionOverride | null {
    const {
      pose,
      rootGroup,
      baseRootY,
      userOrbitYaw,
      smoothFactor,
      rotSmoothFactor,
    } = params;

    // Calibrated expressive gains for A-pose figurine meshes:
    // Strong enough that waves, cheers, tsundere hips, dances, typing & casting
    // read unmistakably at 104-264px, while clamped smoothly to prevent mesh tearing.
    const lArm = pose.leftArm;
    const rArm = pose.rightArm;
    const legGain = this.rig.hasSplitLegs ? 0.78 : 0;
    const hipsRollZ = clamp(pose.hips.roll * 0.9, -0.24, 0.24);
    const hipsPitchX = clamp(pose.hips.pitch * 0.85, -0.32, 0.32);

    const dst: Record<(typeof AUTO_RIG_KEYS)[number], Vec3> = {
      hips: {
        x: hipsPitchX,
        y: clamp(pose.hips.yaw * 0.9, -0.45, 0.45),
        z: hipsRollZ,
      },
      spine: {
        x: clamp(pose.spine.pitch * 1.0, -0.35, 0.45),
        y: clamp(pose.spine.yaw * 1.0, -0.4, 0.4),
        z: clamp(pose.spine.roll * 1.0, -0.26, 0.26),
      },
      chest: {
        x: clamp(pose.chest.pitch * 0.95, -0.32, 0.38),
        y: clamp(pose.chest.yaw * 0.95, -0.4, 0.4),
        z: clamp(pose.chest.roll * 0.95, -0.26, 0.26),
      },
      neck: {
        x: clamp(pose.neck.pitch * 0.9, -0.28, 0.34),
        y: clamp(pose.neck.yaw * 0.9, -0.35, 0.35),
        z: clamp(pose.neck.roll * 0.9, -0.22, 0.22),
      },
      head: {
        x: clamp(pose.head.pitch * 1.05, -0.45, 0.52),
        y: clamp(pose.head.yaw * 1.08, -0.62, 0.62),
        z: clamp(pose.head.roll * 1.08, -0.42, 0.42),
      },
      leftUpperArm: { x: 0, y: 0, z: 0 },
      leftLowerArm: { x: 0, y: 0, z: 0 },
      rightUpperArm: { x: 0, y: 0, z: 0 },
      rightLowerArm: { x: 0, y: 0, z: 0 },
      leftUpperLeg: {
        x: clamp(-pose.leftLeg.raise * legGain - hipsPitchX * 0.6, -0.52, 0.38),
        y: clamp(-pose.leftLeg.twist * legGain * 0.4, -0.26, 0.26),
        z: clamp(pose.leftLeg.spread * legGain * 0.45 - hipsRollZ * 0.9, -0.26, 0.28),
      },
      leftLowerLeg: {
        x: clamp(pose.leftLeg.kneeBend * legGain * 0.95, 0, 0.72),
        y: 0,
        z: 0,
      },
      rightUpperLeg: {
        x: clamp(-pose.rightLeg.raise * legGain - hipsPitchX * 0.6, -0.52, 0.38),
        y: clamp(pose.rightLeg.twist * legGain * 0.4, -0.26, 0.26),
        z: clamp(-pose.rightLeg.spread * legGain * 0.45 - hipsRollZ * 0.9, -0.28, 0.26),
      },
      rightLowerLeg: {
        x: clamp(pose.rightLeg.kneeBend * legGain * 0.95, 0, 0.72),
        y: 0,
        z: 0,
      },
    };

    for (const k of AUTO_RIG_KEYS) {
      if (
        k === "leftUpperArm" ||
        k === "leftLowerArm" ||
        k === "rightUpperArm" ||
        k === "rightLowerArm"
      ) {
        continue;
      }
      const cur = this.curBones[k];
      const tgt = dst[k];
      cur.x = lerp(cur.x, tgt.x, smoothFactor);
      cur.y = lerp(cur.y, tgt.y, smoothFactor);
      cur.z = lerp(cur.z, tgt.z, smoothFactor);
      this.rig.bones[k].rotation.set(cur.x, cur.y, cur.z);
    }

    // Vector-aligned shortest-arc quaternion retargeting for left & right arms
    // (slightly softened 0.92x raise on static figurines keeps baggy sleeves smooth & tear-free!)
    computeArmTargetDirections(1, lArm, _tmpUpperTarget, _tmpLowerTarget, 0.92);
    solveTwoBoneArmQuaternions(
      this.rig.restUpperLeftDir,
      this.rig.restLowerLeftDir,
      _tmpUpperTarget,
      _tmpLowerTarget,
      this.tmpQUpper,
      this.tmpQLower
    );
    this.curArmQuats.leftUpperArm.slerp(this.tmpQUpper, smoothFactor);
    this.curArmQuats.leftLowerArm.slerp(this.tmpQLower, smoothFactor);
    this.rig.bones.leftUpperArm.quaternion.copy(this.curArmQuats.leftUpperArm);
    this.rig.bones.leftLowerArm.quaternion.copy(this.curArmQuats.leftLowerArm);

    computeArmTargetDirections(-1, rArm, _tmpUpperTarget, _tmpLowerTarget, 0.92);
    solveTwoBoneArmQuaternions(
      this.rig.restUpperRightDir,
      this.rig.restLowerRightDir,
      _tmpUpperTarget,
      _tmpLowerTarget,
      this.tmpQUpper,
      this.tmpQLower
    );
    this.curArmQuats.rightUpperArm.slerp(this.tmpQUpper, smoothFactor);
    this.curArmQuats.rightLowerArm.slerp(this.tmpQLower, smoothFactor);
    this.rig.bones.rightUpperArm.quaternion.copy(this.curArmQuats.rightUpperArm);
    this.rig.bones.rightLowerArm.quaternion.copy(this.curArmQuats.rightLowerArm);

    this.curRootY = lerp(this.curRootY, pose.rootPosY, smoothFactor);
    this.curRootX = lerp(this.curRootX, pose.rootPosX, smoothFactor);
    this.curRootRotY = lerp(this.curRootRotY, pose.rootRotY, rotSmoothFactor);
    this.curRootPitch = lerp(this.curRootPitch, pose.rootPitch * 0.45, smoothFactor);
    this.curRootRoll = lerp(this.curRootRoll, pose.rootRoll * 0.45, smoothFactor);

    rootGroup.position.y = baseRootY + this.curRootY;
    rootGroup.position.x = this.curRootX;
    rootGroup.rotation.set(
      this.curRootPitch,
      userOrbitYaw + this.curRootRotY,
      this.curRootRoll
    );

    return null;
  }
}

// ============================================================================
// 3. Pre-Rigged / Skinned GLB Adapter (Mixamo / RPM / Blender / Unity GLBs!)
// ============================================================================

type StandardBoneSlot =
  | "hips"
  | "spine"
  | "chest"
  | "neck"
  | "head"
  | "leftUpperArm"
  | "leftLowerArm"
  | "leftHand"
  | "rightUpperArm"
  | "rightLowerArm"
  | "rightHand"
  | "leftUpperLeg"
  | "leftLowerLeg"
  | "rightUpperLeg"
  | "rightLowerLeg";

const BONE_NAME_PATTERNS: [StandardBoneSlot, RegExp][] = [
  ["hips", /^(mixamorig[:_]?)?(j_bip_c_)?(hips|pelvis|root_hips|cog)$/i],
  ["spine", /^(mixamorig[:_]?)?(j_bip_c_)?(spine|spine1|spine_01)$/i],
  ["chest", /^(mixamorig[:_]?)?(j_bip_c_)?(chest|upperchest|spine2|spine_02|spine_03)$/i],
  ["neck", /^(mixamorig[:_]?)?(j_bip_c_)?(neck|neck_01)$/i],
  ["head", /^(mixamorig[:_]?)?(j_bip_c_)?(head)$/i],
  ["leftUpperArm", /^(mixamorig[:_]?)?(j_bip_l_)?(leftarm|leftupperarm|upperarm[_.]?l|arm[_.]?l|l[_.]?upperarm|shoulder[_.]?l)$/i],
  ["leftLowerArm", /^(mixamorig[:_]?)?(j_bip_l_)?(leftforearm|leftlowerarm|lowerarm[_.]?l|forearm[_.]?l|elbow[_.]?l|l[_.]?lowerarm)$/i],
  ["leftHand", /^(mixamorig[:_]?)?(j_bip_l_)?(lefthand|hand[_.]?l|wrist[_.]?l|l[_.]?hand)$/i],
  ["rightUpperArm", /^(mixamorig[:_]?)?(j_bip_r_)?(rightarm|rightupperarm|upperarm[_.]?r|arm[_.]?r|r[_.]?upperarm|shoulder[_.]?r)$/i],
  ["rightLowerArm", /^(mixamorig[:_]?)?(j_bip_r_)?(rightforearm|rightlowerarm|lowerarm[_.]?r|forearm[_.]?r|elbow[_.]?r|r[_.]?lowerarm)$/i],
  ["rightHand", /^(mixamorig[:_]?)?(j_bip_r_)?(righthand|hand[_.]?r|wrist[_.]?r|r[_.]?hand)$/i],
  ["leftUpperLeg", /^(mixamorig[:_]?)?(j_bip_l_)?(leftupleg|leftupperleg|thigh[_.]?l|upperleg[_.]?l|l[_.]?upperleg)$/i],
  ["leftLowerLeg", /^(mixamorig[:_]?)?(j_bip_l_)?(leftleg|leftlowerleg|shin[_.]?l|calf[_.]?l|lowerleg[_.]?l|l[_.]?lowerleg)$/i],
  ["rightUpperLeg", /^(mixamorig[:_]?)?(j_bip_r_)?(rightupleg|rightupperleg|thigh[_.]?r|upperleg[_.]?r|r[_.]?upperleg)$/i],
  ["rightLowerLeg", /^(mixamorig[:_]?)?(j_bip_r_)?(rightleg|rightlowerleg|shin[_.]?r|calf[_.]?r|lowerleg[_.]?r|r[_.]?lowerleg)$/i],
];

function matchStandardBone(name: string): StandardBoneSlot | null {
  const clean = name.trim();
  for (const [slot, regex] of BONE_NAME_PATTERNS) {
    if (regex.test(clean)) return slot;
  }
  return null;
}

export class SkinnedGlbRigAdapter implements UniversalRigAdapter {
  public readonly summary: RigAdapterSummary;
  private mapped: Partial<Record<StandardBoneSlot, { bone: THREE.Bone; rest: THREE.Quaternion }>> = {};
  private cur: Record<string, Vec3> = {};
  private curRootY = 0;
  private curRootX = 0;
  private curRootRotY = 0;
  private tmpEuler = new THREE.Euler(0, 0, 0, "XYZ");
  private tmpQuat = new THREE.Quaternion();

  private constructor(
    mapped: Partial<Record<StandardBoneSlot, { bone: THREE.Bone; rest: THREE.Quaternion }>>,
    count: number
  ) {
    this.mapped = mapped;
    for (const k of Object.keys(mapped)) {
      this.cur[k] = { x: 0, y: 0, z: 0 };
    }
    this.summary = {
      kind: "skinned_glb",
      label: `内置骨骼重定向 (${count}骨)`,
      boneCount: count,
      hasFaceExpressions: false,
    };
  }

  public static tryCreate(glbRoot: THREE.Object3D): SkinnedGlbRigAdapter | null {
    const mapped: Partial<
      Record<StandardBoneSlot, { bone: THREE.Bone; rest: THREE.Quaternion }>
    > = {};
    let count = 0;
    glbRoot.traverse((obj) => {
      if (obj instanceof THREE.Bone) {
        const slot = matchStandardBone(obj.name);
        if (slot && !mapped[slot]) {
          mapped[slot] = { bone: obj, rest: obj.quaternion.clone() };
          count += 1;
        }
      }
    });
    // Need at least head/spine + arms or 4 mapped bones to drive reliably
    if (count < 3) return null;
    return new SkinnedGlbRigAdapter(mapped, count);
  }

  public applyPose(params: {
    pose: NormalizedMotionPose;
    rootGroup: THREE.Group;
    baseRootY: number;
    userOrbitYaw: number;
    smoothFactor: number;
    rotSmoothFactor: number;
  }): ExpressionOverride | null {
    const {
      pose,
      rootGroup,
      baseRootY,
      userOrbitYaw,
      smoothFactor,
      rotSmoothFactor,
    } = params;
    const lArm = pose.leftArm;
    const rArm = pose.rightArm;

    const dst: Partial<Record<StandardBoneSlot, Vec3>> = {
      hips: { x: pose.hips.pitch, y: pose.hips.yaw, z: pose.hips.roll },
      spine: { x: pose.spine.pitch, y: pose.spine.yaw, z: pose.spine.roll },
      chest: { x: pose.chest.pitch, y: pose.chest.yaw, z: pose.chest.roll },
      neck: { x: pose.neck.pitch, y: pose.neck.yaw, z: pose.neck.roll },
      head: { x: pose.head.pitch, y: pose.head.yaw, z: pose.head.roll },
      leftUpperArm: {
        x: -lArm.forward * 0.72,
        y: -lArm.forward * 0.35 - lArm.inward * 0.55 - lArm.twist * 0.35,
        z: lArm.raise * 0.95,
      },
      leftLowerArm: {
        x: -lArm.elbowBend * 0.55,
        y: -lArm.elbowBend * (0.65 + lArm.inward * 0.45),
        z: lArm.elbowWave * 0.5,
      },
      leftHand: { x: 0, y: 0, z: lArm.handTilt * 0.32 },
      rightUpperArm: {
        x: -rArm.forward * 0.72,
        y: rArm.forward * 0.35 + rArm.inward * 0.55 + rArm.twist * 0.35,
        z: -rArm.raise * 0.95,
      },
      rightLowerArm: {
        x: -rArm.elbowBend * 0.55,
        y: rArm.elbowBend * (0.65 + rArm.inward * 0.45),
        z: -rArm.elbowWave * 0.5,
      },
      rightHand: { x: 0, y: 0, z: -rArm.handTilt * 0.32 },
      leftUpperLeg: {
        x: -pose.leftLeg.raise * 0.5,
        y: 0,
        z: pose.leftLeg.spread * 0.3,
      },
      leftLowerLeg: { x: pose.leftLeg.kneeBend * 0.6, y: 0, z: 0 },
      rightUpperLeg: {
        x: -pose.rightLeg.raise * 0.5,
        y: 0,
        z: -pose.rightLeg.spread * 0.3,
      },
      rightLowerLeg: { x: pose.rightLeg.kneeBend * 0.6, y: 0, z: 0 },
    };

    for (const slot of Object.keys(this.mapped) as StandardBoneSlot[]) {
      const entry = this.mapped[slot];
      const tgt = dst[slot];
      if (!entry || !tgt) continue;
      const c = this.cur[slot];
      c.x = lerp(c.x, tgt.x, smoothFactor);
      c.y = lerp(c.y, tgt.y, smoothFactor);
      c.z = lerp(c.z, tgt.z, smoothFactor);
      this.tmpEuler.set(c.x, c.y, c.z, "XYZ");
      this.tmpQuat.setFromEuler(this.tmpEuler);
      entry.bone.quaternion.copy(entry.rest).multiply(this.tmpQuat);
    }

    this.curRootY = lerp(this.curRootY, pose.rootPosY, smoothFactor);
    this.curRootX = lerp(this.curRootX, pose.rootPosX, smoothFactor);
    this.curRootRotY = lerp(this.curRootRotY, pose.rootRotY, rotSmoothFactor);

    rootGroup.position.y = baseRootY + this.curRootY;
    rootGroup.position.x = this.curRootX;
    rootGroup.rotation.y = userOrbitYaw + this.curRootRotY;

    return null;
  }
}

// ============================================================================
// 4. Elastic Pet / Generic 3D GLB Adapter (Cats, Dogs & Unrigged Props)
// ============================================================================

export class ElasticPetRigAdapter implements UniversalRigAdapter {
  public readonly summary: RigAdapterSummary = {
    kind: "elastic_pet",
    label: "萌宠弹性动作驱动",
    boneCount: 0,
    hasFaceExpressions: false,
  };

  private curPosY = 0;
  private curPosX = 0;
  private curRotY = 0;
  private curPitch = 0;
  private curRoll = 0;
  private curSquash = 0;

  public applyPose(params: {
    pose: NormalizedMotionPose;
    rootGroup: THREE.Group;
    baseRootY: number;
    userOrbitYaw: number;
    smoothFactor: number;
    rotSmoothFactor: number;
  }): ExpressionOverride | null {
    const {
      pose,
      rootGroup,
      baseRootY,
      userOrbitYaw,
      smoothFactor,
      rotSmoothFactor,
    } = params;

    // Retarget upper-body + arm expressiveness into joyful whole-body pet animation
    // with volume-preserving squash & stretch!
    const armEnergy =
      (Math.abs(pose.leftArm.raise) +
        Math.abs(pose.rightArm.raise) +
        Math.abs(pose.rightArm.elbowWave) * 0.8) *
      0.5;
    const targetPosY = pose.rootPosY * 1.45 + armEnergy * 0.018;
    const targetPosX = pose.rootPosX * 1.35;
    const targetYaw =
      pose.rootRotY +
      pose.head.yaw * 0.72 +
      pose.chest.yaw * 0.5 +
      (pose.rightArm.elbowWave - pose.leftArm.elbowWave) * 0.16;
    const targetPitch =
      pose.rootPitch +
      pose.head.pitch * 0.65 +
      pose.spine.pitch * 0.55 -
      pose.squashY * 0.18;
    const targetRoll =
      pose.rootRoll +
      pose.head.roll * 0.75 +
      pose.spine.roll * 0.7 +
      (pose.leftArm.raise - pose.rightArm.raise) * 0.12;
    const targetSquash = clamp(
      pose.squashY + pose.rootPosY * 1.2,
      -0.11,
      0.13
    );

    this.curPosY = lerp(this.curPosY, targetPosY, smoothFactor);
    this.curPosX = lerp(this.curPosX, targetPosX, smoothFactor);
    this.curRotY = lerp(this.curRotY, targetYaw, rotSmoothFactor);
    this.curPitch = lerp(this.curPitch, targetPitch, smoothFactor);
    this.curRoll = lerp(this.curRoll, targetRoll, smoothFactor);
    this.curSquash = lerp(this.curSquash, targetSquash, smoothFactor);

    const sy = 1 + this.curSquash;
    const sxz = 1 / Math.sqrt(Math.max(0.75, sy));

    rootGroup.position.y = baseRootY + this.curPosY;
    rootGroup.position.x = this.curPosX;
    rootGroup.rotation.set(
      this.curPitch,
      userOrbitYaw + this.curRotY,
      this.curRoll
    );
    rootGroup.scale.set(sxz, sy, sxz);

    return null;
  }
}
