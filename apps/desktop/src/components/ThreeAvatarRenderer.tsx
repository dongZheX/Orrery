import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import {
  GLTFLoader,
  type GLTF,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";
import { getVoiceLevel } from "../utils/voicePlayer";
import type { CharacterStyleSpec } from "../utils/aiCharacterAvatars";
import {
  applyCharacterStyleToVrm,
  type AnimatedCharacterProps,
} from "../utils/characterStyling3d";
import {
  autoRigHumanoidGlb,
  detectStaticHumanoidProfile,
  type HumanoidRigProfile,
  type RiggedHumanoidHandle,
} from "../utils/autoRigHumanoidGlb";
import {
  AutoRiggedHumanoidAdapter,
  ElasticPetRigAdapter,
  SkinnedGlbRigAdapter,
  VrmRigAdapter,
  type ActionFxKind,
  type RigAdapterSummary,
  type UniversalRigAdapter,
} from "../utils/avatarRigAdapter";
import {
  VrmMotionController,
  type AutonomousMotionCadence,
  type ThreeAvatarAction,
} from "../utils/avatarMotionEngine";

export type { AutonomousMotionCadence, RigAdapterSummary, ThreeAvatarAction };

const _fxTextureCache = new Map<string, THREE.CanvasTexture>();

function getFxSpriteTexture(glyph: string, glowColor: string): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const key = `${glyph}|${glowColor}`;
  const cached = _fxTextureCache.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.clearRect(0, 0, 128, 128);
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.shadowColor = glowColor;
  ctx.shadowBlur = 18;
  ctx.font = "bold 76px 'Apple Color Emoji', 'Segoe UI Emoji', system-ui, sans-serif";
  ctx.fillText(glyph, 64, 68);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  _fxTextureCache.set(key, tex);
  return tex;
}

interface ActionFxParticle {
  sprite: THREE.Sprite;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  baseScale: number;
  swayFreq: number;
  swayAmp: number;
  swayPhase: number;
}

export type ThreeAvatarAccessory =
  | "none"
  | "goggles"
  | "beret"
  | "monocle"
  | "headphones"
  | "crown";

export interface ThreeAvatarRendererProps {
  modelUrl: string;
  kind: "vrm" | "glb";
  size: number;
  emotion?: string;
  pose?: string;
  accessory?: ThreeAvatarAccessory;
  eyeOffset?: { x: number; y: number };
  cameraOffsetY?: number;
  cameraZoom?: number;
  animate?: boolean;
  /** Optional custom 3D character recolor & sculpted bone-mounted props (e.g. AI model cast) */
  characterStyle?: CharacterStyleSpec | null;
  /** Key identifying characterStyle so WebGL scene cleanly rebuilds when switching AI cast members sharing a base VRM */
  characterStyleKey?: string | null;
  /** Triggerable expressive 3D motion action (wave, cheer, wink, shy, think, dance, spin, stretch, bow, nod, petted, typing, surprised, sleepy) */
  action?: ThreeAvatarAction | null;
  /** Incrementing nonce to re-trigger the same action cleanly */
  actionNonce?: number;
  /** Allow drag-to-orbit 360° preview rotation (ideal for the Avatar Library stage) */
  interactiveOrbit?: boolean;
  /** Automatically bind an articulated humanoid skeleton to static A-pose figurine GLBs ("anime" | "chibi" | "auto") */
  autoRigHumanoid?: HumanoidRigProfile | "auto" | null;
  /** Optional callback reporting which universal rig adapter was bound for portable motion packs */
  onRigReady?: (summary: RigAdapterSummary) => void;
  /** Frequency of autonomous randomized idle interactions ("off" | "calm" | "lively" | "playful") */
  autoMotionCadence?: AutonomousMotionCadence;
  /** Fired whenever the autonomous scheduler triggers a random motion so UI can show synced pops/lines */
  onAutonomousAction?: (action: ThreeAvatarAction) => void;
  onError?: () => void;
}

type ExpressionPreset =
  | "happy"
  | "angry"
  | "sad"
  | "relaxed"
  | "surprised"
  | "blink";

const EXPRESSION_PRESETS: ExpressionPreset[] = [
  "happy",
  "angry",
  "sad",
  "relaxed",
  "surprised",
  "blink",
];

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function resolveExpressionTargets(
  emotion?: string,
  pose?: string
): Record<Exclude<ExpressionPreset, "blink">, number> & { sleepClosed: boolean } {
  const targets = {
    happy: 0,
    angry: 0,
    sad: 0,
    relaxed: 0,
    surprised: 0,
    sleepClosed: false,
  };

  if (pose === "sleeping" || emotion === "sleepy") {
    targets.relaxed = 0.55;
    targets.sleepClosed = true;
    return targets;
  }

  if (pose === "celebrate" || emotion === "ecstatic") {
    targets.happy = 0.9;
    targets.surprised = 0.14;
    return targets;
  }

  if (pose === "error" || emotion === "concerned") {
    targets.sad = 0.65;
    targets.surprised = 0.18;
    return targets;
  }

  if (pose === "approval") {
    targets.surprised = 0.52;
    return targets;
  }

  if (pose === "hungry" || emotion === "hungry") {
    targets.sad = 0.32;
    targets.surprised = 0.24;
    return targets;
  }

  if (pose === "happy" || emotion === "happy") {
    targets.happy = 0.62;
    targets.relaxed = 0.15;
    return targets;
  }

  switch (emotion) {
    case "affectionate":
      targets.happy = 0.72;
      targets.relaxed = 0.35;
      return targets;
    case "shy":
      targets.happy = 0.38;
      targets.relaxed = 0.36;
      return targets;
    case "pouty":
      targets.angry = 0.54;
      return targets;
    case "focused":
      targets.relaxed = 0.22;
      return targets;
    default:
      break;
  }

  if (
    pose === "thinking" ||
    pose === "coding" ||
    pose === "designing" ||
    pose === "browsing" ||
    pose === "automating"
  ) {
    targets.relaxed = 0.24;
    return targets;
  }

  // Gentle warm resting expression
  targets.happy = 0.14;
  targets.relaxed = 0.18;
  return targets;
}

function disposeMaterial(mat: THREE.Material): void {
  const record = mat as unknown as Record<string, unknown>;
  for (const value of Object.values(record)) {
    if (value instanceof THREE.Texture) {
      value.dispose();
    }
  }
  mat.dispose();
}

function disposeObject3D(root: THREE.Object3D): void {
  root.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      obj.geometry?.dispose();
      const { material } = obj;
      if (Array.isArray(material)) {
        for (const m of material) {
          if (m) disposeMaterial(m);
        }
      } else if (material) {
        disposeMaterial(material);
      }
    }
  });
}

function build3DAccessory(
  accessory: ThreeAvatarAccessory
): THREE.Group | null {
  if (!accessory || accessory === "none") return null;

  const group = new THREE.Group();
  group.name = `orrery-acc-${accessory}`;

  if (accessory === "crown") {
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xffd76a,
      metalness: 0.22,
      roughness: 0.32,
      emissive: 0x6b450c,
      emissiveIntensity: 0.34,
    });
    const pearlMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e2,
      metalness: 0.12,
      roughness: 0.22,
      emissive: 0xffe49e,
      emissiveIntensity: 0.38,
    });
    const gemMat = new THREE.MeshStandardMaterial({
      color: 0xd96846,
      metalness: 0.2,
      roughness: 0.18,
      emissive: 0xb8381d,
      emissiveIntensity: 0.42,
    });

    const crownGroup = new THREE.Group();
    crownGroup.position.set(0, 0.172, 0.014);
    crownGroup.rotation.set(-0.08, 0, -0.06);

    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.056, 0.049, 0.022, 24),
      goldMat
    );
    crownGroup.add(band);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(0.051, 0.005, 10, 28),
      goldMat
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.01;
    crownGroup.add(rim);

    const spikeCount = 5;
    for (let i = 0; i < spikeCount; i++) {
      const angle = (i / spikeCount) * Math.PI * 2 - Math.PI / 2;
      const isFront = i === 0;
      const radius = 0.052;
      const h = isFront ? 0.042 : 0.032;
      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(isFront ? 0.014 : 0.011, h, 4),
        goldMat
      );
      spike.position.set(
        Math.cos(angle) * radius,
        0.01 + h * 0.45,
        Math.sin(angle) * radius * -1
      );
      crownGroup.add(spike);

      const pearl = new THREE.Mesh(
        new THREE.SphereGeometry(isFront ? 0.0075 : 0.0058, 12, 12),
        pearlMat
      );
      pearl.position.set(
        Math.cos(angle) * radius,
        0.01 + h * 0.94,
        Math.sin(angle) * radius * -1
      );
      crownGroup.add(pearl);
    }

    const centerGem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.0105, 0),
      gemMat
    );
    centerGem.position.set(0, 0.002, 0.056);
    crownGroup.add(centerGem);

    group.add(crownGroup);
    return group;
  }

  if (accessory === "goggles") {
    const strapMat = new THREE.MeshStandardMaterial({
      color: 0x5c3d2e,
      metalness: 0.1,
      roughness: 0.72,
    });
    const brassMat = new THREE.MeshStandardMaterial({
      color: 0xe6b570,
      metalness: 0.65,
      roughness: 0.28,
      emissive: 0x3b2408,
      emissiveIntensity: 0.18,
    });
    const lensMat = new THREE.MeshStandardMaterial({
      color: 0x1f3649,
      metalness: 0.35,
      roughness: 0.14,
      emissive: 0x226885,
      emissiveIntensity: 0.35,
    });
    const glintMat = new THREE.MeshBasicMaterial({
      color: 0x9cf0ff,
      transparent: true,
      opacity: 0.85,
    });

    const gogGroup = new THREE.Group();
    gogGroup.position.set(0, 0.156, 0.012);
    gogGroup.rotation.x = -0.18;

    const strap = new THREE.Mesh(
      new THREE.TorusGeometry(0.104, 0.009, 10, 32),
      strapMat
    );
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(0.98, 1.06, 1);
    gogGroup.add(strap);

    for (const side of [-1, 1]) {
      const eyePod = new THREE.Group();
      eyePod.position.set(side * 0.039, 0.004, 0.098);
      eyePod.rotation.y = side * 0.24;

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.028, 0.0058, 12, 24),
        brassMat
      );
      eyePod.add(rim);

      const casing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.028, 0.028, 0.016, 24, 1, true),
        brassMat
      );
      casing.rotation.x = Math.PI / 2;
      casing.position.z = -0.006;
      eyePod.add(casing);

      const lens = new THREE.Mesh(new THREE.CircleGeometry(0.025, 24), lensMat);
      lens.position.z = 0.002;
      eyePod.add(lens);

      const glint = new THREE.Mesh(
        new THREE.BoxGeometry(0.015, 0.0045, 0.002),
        glintMat
      );
      glint.position.set(-0.007, 0.008, 0.0045);
      glint.rotation.z = 0.55;
      eyePod.add(glint);

      gogGroup.add(eyePod);
    }

    const bridge = new THREE.Mesh(
      new THREE.BoxGeometry(0.024, 0.009, 0.008),
      brassMat
    );
    bridge.position.set(0, 0.004, 0.104);
    gogGroup.add(bridge);

    group.add(gogGroup);
    return group;
  }

  if (accessory === "beret") {
    const beretMat = new THREE.MeshStandardMaterial({
      color: 0xb9483b,
      metalness: 0.06,
      roughness: 0.78,
      emissive: 0x3b110c,
      emissiveIntensity: 0.14,
    });
    const brimMat = new THREE.MeshStandardMaterial({
      color: 0x862f25,
      metalness: 0.05,
      roughness: 0.85,
    });

    const beretGroup = new THREE.Group();
    beretGroup.position.set(-0.02, 0.172, 0.005);
    beretGroup.rotation.set(-0.12, 0.06, 0.24);

    const crownDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.118, 28, 18),
      beretMat
    );
    crownDome.scale.set(1.08, 0.42, 1.06);
    crownDome.position.y = 0.018;
    beretGroup.add(crownDome);

    const brim = new THREE.Mesh(
      new THREE.TorusGeometry(0.088, 0.012, 10, 28),
      brimMat
    );
    brim.rotation.x = Math.PI / 2;
    brim.position.y = -0.008;
    beretGroup.add(brim);

    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.0045, 0.006, 0.028, 8),
      brimMat
    );
    stem.position.set(0.006, 0.072, -0.004);
    stem.rotation.z = -0.22;
    beretGroup.add(stem);

    group.add(beretGroup);
    return group;
  }

  if (accessory === "monocle") {
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xeac07a,
      metalness: 0.72,
      roughness: 0.22,
      emissive: 0x452b08,
      emissiveIntensity: 0.22,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e6,
      metalness: 0.1,
      roughness: 0.08,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
    });

    const monoGroup = new THREE.Group();
    monoGroup.position.set(0.036, 0.098, 0.112);
    monoGroup.rotation.y = 0.16;

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(0.024, 0.0032, 12, 28),
      goldMat
    );
    monoGroup.add(rim);

    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.022, 24), glassMat);
    monoGroup.add(lens);

    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      const bead = new THREE.Mesh(
        new THREE.SphereGeometry(0.0028, 8, 8),
        goldMat
      );
      bead.position.set(
        0.025 + Math.sin(t * 1.4) * 0.014,
        -0.004 - t * 0.072,
        -t * 0.014
      );
      monoGroup.add(bead);
    }

    group.add(monoGroup);
    return group;
  }

  if (accessory === "headphones") {
    const bandMat = new THREE.MeshStandardMaterial({
      color: 0x2c2b29,
      metalness: 0.35,
      roughness: 0.42,
    });
    const cushionMat = new THREE.MeshStandardMaterial({
      color: 0x1d1c1b,
      metalness: 0.08,
      roughness: 0.82,
    });
    const goldTrimMat = new THREE.MeshStandardMaterial({
      color: 0xe8b87d,
      metalness: 0.65,
      roughness: 0.28,
    });
    const ledMat = new THREE.MeshBasicMaterial({ color: 0xd97757 });

    const hpGroup = new THREE.Group();
    hpGroup.position.set(0, 0.104, 0.006);

    const headband = new THREE.Mesh(
      new THREE.TorusGeometry(0.118, 0.0105, 12, 36, Math.PI),
      bandMat
    );
    hpGroup.add(headband);

    const trimArc = new THREE.Mesh(
      new THREE.TorusGeometry(0.123, 0.0032, 8, 36, Math.PI * 0.92),
      goldTrimMat
    );
    trimArc.rotation.z = Math.PI * 0.04;
    hpGroup.add(trimArc);

    for (const side of [-1, 1]) {
      const cup = new THREE.Group();
      cup.position.set(side * 0.118, -0.008, 0.004);

      const shell = new THREE.Mesh(
        new THREE.CylinderGeometry(0.032, 0.036, 0.024, 24),
        bandMat
      );
      shell.rotation.z = side * (Math.PI / 2);
      shell.position.x = side * 0.006;
      cup.add(shell);

      const pad = new THREE.Mesh(
        new THREE.TorusGeometry(0.031, 0.0095, 10, 24),
        cushionMat
      );
      pad.rotation.y = Math.PI / 2;
      pad.position.x = -side * 0.006;
      cup.add(pad);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.025, 0.0032, 8, 24),
        goldTrimMat
      );
      ring.rotation.y = Math.PI / 2;
      ring.position.x = side * 0.0185;
      cup.add(ring);

      const led = new THREE.Mesh(
        new THREE.SphereGeometry(0.0055, 10, 10),
        ledMat
      );
      led.position.x = side * 0.019;
      cup.add(led);

      hpGroup.add(cup);
    }

    group.add(hpGroup);
    return group;
  }

  return null;
}

interface FramingMetrics {
  baseTargetY: number;
  baseDist: number;
  offsetScale: number;
}

export default function ThreeAvatarRenderer({
  modelUrl,
  kind,
  size,
  emotion = "happy",
  pose = "idle",
  accessory = "none",
  eyeOffset,
  cameraOffsetY = 0,
  cameraZoom = 1,
  animate = true,
  characterStyle = null,
  characterStyleKey = null,
  action = null,
  actionNonce = 0,
  interactiveOrbit = false,
  autoRigHumanoid = null,
  onRigReady,
  autoMotionCadence = "lively",
  onAutonomousAction,
  onError,
}: ThreeAvatarRendererProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Live prop refs so animation loop & resize handlers stay fresh without reloading WebGL
  const emotionRef = useRef(emotion);
  const poseRef = useRef(pose);
  const accessoryRef = useRef<ThreeAvatarAccessory>(accessory);
  const eyeOffsetRef = useRef(eyeOffset ?? { x: 0, y: 0 });
  const cameraOffsetYRef = useRef(cameraOffsetY);
  const cameraZoomRef = useRef(cameraZoom);
  const animateRef = useRef(animate);
  const characterStyleRef = useRef<CharacterStyleSpec | null>(characterStyle);
  const autoRigHumanoidRef = useRef<HumanoidRigProfile | "auto" | null>(
    autoRigHumanoid
  );
  const onRigReadyRef = useRef(onRigReady);
  const autoMotionCadenceRef = useRef<AutonomousMotionCadence>(autoMotionCadence);
  const onAutonomousActionRef = useRef(onAutonomousAction);
  const onErrorRef = useRef(onError);
  const sizeRef = useRef(size);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const framingRef = useRef<FramingMetrics | null>(null);
  const accessoryAnchorRef = useRef<THREE.Group | null>(null);
  const activeAccessoryObjRef = useRef<THREE.Group | null>(null);
  const motionControllerRef = useRef<VrmMotionController>(
    new VrmMotionController()
  );
  const orbitYawRef = useRef(0);
  const draggingRef = useRef<{ active: boolean; lastX: number }>({
    active: false,
    lastX: 0,
  });
  const renderNowRef = useRef<(() => void) | null>(null);
  const ensureLoopRef = useRef<(() => void) | null>(null);

  emotionRef.current = emotion;
  poseRef.current = pose;
  accessoryRef.current = accessory;
  eyeOffsetRef.current = eyeOffset ?? { x: 0, y: 0 };
  cameraOffsetYRef.current = cameraOffsetY;
  cameraZoomRef.current = cameraZoom;
  animateRef.current = animate;
  characterStyleRef.current = characterStyle;
  autoRigHumanoidRef.current = autoRigHumanoid;
  onRigReadyRef.current = onRigReady;
  autoMotionCadenceRef.current = autoMotionCadence;
  onAutonomousActionRef.current = onAutonomousAction;
  onErrorRef.current = onError;
  sizeRef.current = size;

  const syncAccessoryMesh = (nextAccessory: ThreeAvatarAccessory) => {
    const anchor = accessoryAnchorRef.current;
    if (!anchor) return;
    if (activeAccessoryObjRef.current) {
      anchor.remove(activeAccessoryObjRef.current);
      disposeObject3D(activeAccessoryObjRef.current);
      activeAccessoryObjRef.current = null;
    }
    const built = build3DAccessory(nextAccessory);
    if (built) {
      anchor.add(built);
      activeAccessoryObjRef.current = built;
    }
  };

  const applyCameraFraming = () => {
    const cam = cameraRef.current;
    const metrics = framingRef.current;
    if (!cam || !metrics) return;
    const zoom = clamp(cameraZoomRef.current || 1, 0.35, 3.0);
    const offsetY = (cameraOffsetYRef.current || 0) * metrics.offsetScale;
    const targetY = metrics.baseTargetY + offsetY;
    const dist = metrics.baseDist / zoom;
    cam.position.set(0, targetY + dist * 0.025, dist);
    cam.lookAt(0, targetY, 0);
    cam.updateProjectionMatrix();
  };

  // Update renderer dimensions cleanly when size changes
  useEffect(() => {
    const renderer = rendererRef.current;
    const cam = cameraRef.current;
    if (!renderer || !cam) return;
    const safeSize = Math.max(32, Math.round(size));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(safeSize, safeSize, false);
    cam.aspect = 1;
    cam.updateProjectionMatrix();
    renderNowRef.current?.();
  }, [size]);

  // Update camera framing when offset/zoom changes
  useEffect(() => {
    applyCameraFraming();
    renderNowRef.current?.();
  }, [cameraOffsetY, cameraZoom]);

  // Hot-swap 3D accessory attached to head bone without reloading the WebGL model
  useEffect(() => {
    if (!loaded) return;
    syncAccessoryMesh(accessory);
    renderNowRef.current?.();
  }, [accessory, loaded]);

  // Redraw immediately when emotion or pose changes in static mode (animate={false})
  useEffect(() => {
    if (!loaded) return;
    renderNowRef.current?.();
  }, [emotion, pose, loaded]);

  // Resume RAF loop cleanly when animate switches false -> true, or settle static frame on true -> false
  useEffect(() => {
    if (!loaded) return;
    if (animate) {
      ensureLoopRef.current?.();
    } else {
      renderNowRef.current?.();
    }
  }, [animate, loaded]);

  // Trigger rich one-shot 3D action whenever action or actionNonce changes
  useEffect(() => {
    if (!action) return;
    motionControllerRef.current.triggerAction(action);
    ensureLoopRef.current?.();
  }, [action, actionNonce]);

  // Reset orbit yaw cleanly when model/character changes
  useEffect(() => {
    orbitYawRef.current = 0;
  }, [modelUrl, characterStyleKey]);

  // Main WebGL + GLTF/VRM lifecycle (re-runs when modelUrl, kind, or characterStyleKey changes)
  useEffect(() => {
    const container = containerRef.current;
    if (!container || !modelUrl) return;

    let cancelled = false;
    setLoaded(false);

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: true,
        powerPreference: "high-performance",
      });
    } catch {
      onErrorRef.current?.();
      return;
    }

    const safeSize = Math.max(32, Math.round(sizeRef.current));
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(safeSize, safeSize, false);
    renderer.setClearColor(0x000000, 0);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping =
      kind === "glb" ? THREE.ACESFilmicToneMapping : THREE.NoToneMapping;
    renderer.toneMappingExposure = 1.04;

    const canvas = renderer.domElement;
    canvas.style.width = "100%";
    canvas.style.height = "100%";
    canvas.style.display = "block";
    canvas.style.pointerEvents = "none";
    container.innerHTML = "";
    container.appendChild(canvas);
    rendererRef.current = renderer;

    const handleContextLost = (ev: Event) => {
      ev.preventDefault();
      if (!cancelled) {
        onErrorRef.current?.();
      }
    };
    canvas.addEventListener("webglcontextlost", handleContextLost, false);

    const scene = new THREE.Scene();
    const fov = 26;
    const camera = new THREE.PerspectiveCamera(fov, 1, 0.05, 60);
    camera.position.set(0, 1.38, 1.45);
    camera.lookAt(0, 1.34, 0);
    cameraRef.current = camera;

    // Soft warm 3-point studio lighting tailored for MToon cel-shading & Blender PBR
    const hemiLight = new THREE.HemisphereLight(0xfff7f0, 0xd8c8dc, 0.95);
    hemiLight.position.set(0, 3, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff2e4, 1.42);
    keyLight.position.set(1.4, 2.2, 2.4);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xd0e6ff, 0.72);
    rimLight.position.set(-1.8, 1.6, -2.0);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xffe9dc, 0.35);
    fillLight.position.set(-1.2, 0.8, 1.8);
    scene.add(fillLight);

    const rootGroup = new THREE.Group();
    scene.add(rootGroup);

    const fxGroup = new THREE.Group();
    scene.add(fxGroup);
    const fxParticles: ActionFxParticle[] = [];

    const lookAtTarget = new THREE.Object3D();
    lookAtTarget.position.set(0, 1.4, 2.0);
    scene.add(lookAtTarget);

    let vrm: VRM | null = null;
    let glbRoot: THREE.Object3D | null = null;
    let riggedGlb: RiggedHumanoidHandle | null = null;
    let rigAdapter: UniversalRigAdapter | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let styledProps: AnimatedCharacterProps | null = null;
    let isVrm0 = false;
    let baseRootY = 0;
    let headWorldY = 1.45;
    let fxScale = 1.5;
    let rafId: number | null = null;
    motionControllerRef.current = new VrmMotionController();

    const spawnActionFx = (fxKind: ActionFxKind) => {
      const s = Math.max(0.4, fxScale);
      const addParticle = (opts: {
        glyph: string;
        glow: string;
        x: number;
        y: number;
        z: number;
        vx: number;
        vy: number;
        vz: number;
        scale: number;
        maxAge: number;
        swayFreq?: number;
        swayAmp?: number;
      }) => {
        const tex = getFxSpriteTexture(opts.glyph, opts.glow);
        if (!tex) return;
        const mat = new THREE.SpriteMaterial({
          map: tex,
          transparent: true,
          opacity: 0,
          depthTest: false,
          depthWrite: false,
        });
        const sprite = new THREE.Sprite(mat);
        sprite.renderOrder = 20;
        sprite.position.set(opts.x, opts.y, opts.z);
        sprite.scale.setScalar(opts.scale * 0.2);
        fxGroup.add(sprite);
        fxParticles.push({
          sprite,
          vx: opts.vx,
          vy: opts.vy,
          vz: opts.vz,
          age: 0,
          maxAge: opts.maxAge,
          baseScale: opts.scale,
          swayFreq: opts.swayFreq ?? 4.5,
          swayAmp: opts.swayAmp ?? 0.04 * s,
          swayPhase: Math.random() * Math.PI * 2,
        });
      };

      const mouthY = headWorldY - 0.025 * s;
      if (fxKind === "kiss_hearts") {
        // Blow kiss: glowing pink hearts fly straight out from lips/hand toward the viewer!
        const glyphs = ["💗", "💕", "💖"];
        for (let i = 0; i < 3; i++) {
          const spread = (i - 1) * 0.09 * s;
          addParticle({
            glyph: glyphs[i % glyphs.length],
            glow: "rgba(255, 92, 168, 0.9)",
            x: -0.02 * s + spread * 0.45,
            y: mouthY + i * 0.02 * s,
            z: 0.18 * s,
            vx: spread * 0.85 + (Math.random() - 0.5) * 0.05 * s,
            vy: (0.24 + i * 0.07) * s,
            vz: (0.48 + i * 0.1) * s,
            scale: (0.145 - i * 0.018) * s,
            maxAge: 1.25 + i * 0.16,
            swayFreq: 5.5,
            swayAmp: 0.055 * s,
          });
        }
      } else if (fxKind === "tsundere_puff") {
        addParticle({
          glyph: "💢",
          glow: "rgba(255, 72, 72, 0.85)",
          x: 0.15 * s,
          y: headWorldY + 0.1 * s,
          z: 0.16 * s,
          vx: 0.04 * s,
          vy: 0.09 * s,
          vz: 0.08 * s,
          scale: 0.13 * s,
          maxAge: 1.35,
          swayFreq: 9,
          swayAmp: 0.015 * s,
        });
      } else if (fxKind === "sparkles") {
        const glyphs = ["✨", "⭐", "✨"];
        for (let i = 0; i < 3; i++) {
          const ang = (i - 1) * 0.95;
          addParticle({
            glyph: glyphs[i],
            glow: "rgba(255, 206, 86, 0.95)",
            x: Math.sin(ang) * 0.24 * s,
            y: headWorldY - 0.04 * s + i * 0.04 * s,
            z: 0.16 * s,
            vx: Math.sin(ang) * 0.1 * s,
            vy: (0.2 + i * 0.05) * s,
            vz: 0.1 * s,
            scale: (0.12 - i * 0.01) * s,
            maxAge: 1.05 + i * 0.12,
          });
        }
      } else if (fxKind === "love_hearts") {
        const glyphs = ["💖", "🌸"];
        for (let i = 0; i < 2; i++) {
          addParticle({
            glyph: glyphs[i],
            glow: "rgba(255, 118, 178, 0.85)",
            x: (i === 0 ? -0.14 : 0.15) * s,
            y: headWorldY + 0.04 * s,
            z: 0.15 * s,
            vx: (i === 0 ? -0.05 : 0.05) * s,
            vy: 0.22 * s,
            vz: 0.08 * s,
            scale: 0.125 * s,
            maxAge: 1.25,
          });
        }
      } else if (fxKind === "sleep_zzz") {
        addParticle({
          glyph: "💤",
          glow: "rgba(130, 180, 255, 0.85)",
          x: 0.12 * s,
          y: headWorldY + 0.08 * s,
          z: 0.14 * s,
          vx: 0.07 * s,
          vy: 0.18 * s,
          vz: 0.05 * s,
          scale: 0.13 * s,
          maxAge: 1.55,
          swayFreq: 3.2,
          swayAmp: 0.04 * s,
        });
      } else if (fxKind === "magic_sparks") {
        const glyphs = ["✦", "⚡", "✨"];
        for (let i = 0; i < 3; i++) {
          addParticle({
            glyph: glyphs[i],
            glow: "rgba(96, 196, 255, 0.95)",
            x: (-0.18 + i * 0.12) * s,
            y: headWorldY - 0.1 * s + i * 0.05 * s,
            z: 0.24 * s,
            vx: (i - 1) * 0.1 * s,
            vy: 0.18 * s,
            vz: 0.14 * s,
            scale: 0.115 * s,
            maxAge: 0.95 + i * 0.1,
          });
        }
      } else if (fxKind === "surprise_pop") {
        addParticle({
          glyph: "❗",
          glow: "rgba(255, 110, 64, 0.9)",
          x: 0.1 * s,
          y: headWorldY + 0.13 * s,
          z: 0.16 * s,
          vx: 0.02 * s,
          vy: 0.12 * s,
          vz: 0.06 * s,
          scale: 0.135 * s,
          maxAge: 1.05,
          swayFreq: 0,
          swayAmp: 0,
        });
      }
    };

    const updateFxParticles = (dt: number) => {
      for (let i = fxParticles.length - 1; i >= 0; i--) {
        const p = fxParticles[i];
        p.age += dt;
        const u = p.age / p.maxAge;
        if (u >= 1) {
          fxGroup.remove(p.sprite);
          p.sprite.material.dispose();
          fxParticles.splice(i, 1);
          continue;
        }
        p.sprite.position.x +=
          (p.vx + Math.cos(p.age * p.swayFreq + p.swayPhase) * p.swayAmp) * dt;
        p.sprite.position.y += p.vy * dt;
        p.sprite.position.z += p.vz * dt;
        // Punchy pop-in then gentle float scale
        const popScale =
          u < 0.18
            ? 0.25 + (u / 0.18) * 0.9
            : u < 0.35
              ? 1.15 - ((u - 0.18) / 0.17) * 0.15
              : 1.0 + (u - 0.35) * 0.18;
        p.sprite.scale.setScalar(p.baseScale * popScale);
        const alpha =
          u < 0.12 ? u / 0.12 : u > 0.65 ? Math.max(0, (1 - u) / 0.35) : 1;
        p.sprite.material.opacity = alpha;
      }
    };

    // Live animation state
    const exprWeights: Record<ExpressionPreset, number> = {
      happy: 0,
      angry: 0,
      sad: 0,
      relaxed: 0,
      surprised: 0,
      blink: 0,
    };
    let nextBlinkIn = 2.6 + Math.random() * 2.4;
    let blinkProgress = -1;
    let smoothYaw = 0;
    let smoothPitch = 0;
    let smoothMouth = 0;
    let elapsed = 0;
    let lastTime = performance.now();
    let staticRendered = false;
    let modelReady = false;
    let isDocVisible =
      typeof document === "undefined" ? true : !document.hidden;
    let isInViewport = true;

    const canAnimateNow = () =>
      !cancelled &&
      modelReady &&
      animateRef.current &&
      isDocVisible &&
      isInViewport;

    const loader = new GLTFLoader();
    loader.setCrossOrigin("anonymous");
    if (kind === "vrm") {
      loader.register((parser) => new VRMLoaderPlugin(parser));
    }

    const renderSceneFrame = (now: number) => {
      if (cancelled) return;
      const rawDelta = (now - lastTime) / 1000;
      lastTime = now;
      const delta = clamp(rawDelta, 0.001, 0.05);
      const isAnim = animateRef.current && isDocVisible && isInViewport;

      if (isAnim) {
        elapsed += delta;
      }

      const eye = eyeOffsetRef.current;
      const nx = clamp((eye?.x ?? 0) / 3.2, -1, 1);
      const ny = clamp((eye?.y ?? 0) / 2.6, -1, 1);
      const gazeLerp = isAnim ? 1 - Math.exp(-delta * 6.5) : 1;
      smoothYaw += (nx - smoothYaw) * gazeLerp;
      smoothPitch += (ny - smoothPitch) * gazeLerp;

      if (vrm && rigAdapter) {
        // Compute speaking RMS once for both mouth lip-sync & expressive gestures
        const voiceLevel = isAnim ? getVoiceLevel() : 0;
        const mouthLerp = isAnim ? 1 - Math.exp(-delta * 24) : 1;
        smoothMouth += (voiceLevel - smoothMouth) * mouthLerp;

        // Drive full-body humanoid bones, portable motion packs, idle micro-motions & 3D character props
        const actionExprOverride = motionControllerRef.current.step({
          adapter: rigAdapter,
          rootGroup,
          baseRootY,
          delta,
          elapsed,
          isAnim,
          pose: poseRef.current,
          emotion: emotionRef.current,
          smoothYaw,
          smoothPitch,
          voiceLevel: smoothMouth,
          userOrbitYaw: orbitYawRef.current,
          autoMotionCadence: autoMotionCadenceRef.current,
        });

        const expr = vrm.expressionManager;
        if (expr) {
          const targets = resolveExpressionTargets(
            emotionRef.current,
            poseRef.current
          );
          if (actionExprOverride) {
            if (typeof actionExprOverride.happy === "number") {
              targets.happy = Math.max(targets.happy, actionExprOverride.happy);
            }
            if (typeof actionExprOverride.relaxed === "number") {
              targets.relaxed = Math.max(
                targets.relaxed,
                actionExprOverride.relaxed
              );
            }
            if (typeof actionExprOverride.surprised === "number") {
              targets.surprised = Math.max(
                targets.surprised,
                actionExprOverride.surprised
              );
            }
            if (typeof actionExprOverride.angry === "number") {
              targets.angry = Math.max(targets.angry, actionExprOverride.angry);
            }
            if (typeof actionExprOverride.sad === "number") {
              targets.sad = Math.max(targets.sad, actionExprOverride.sad);
            }
            if (actionExprOverride.sleepClosed) {
              targets.sleepClosed = true;
            }
          }

          const exprLerp = isAnim ? 1 - Math.exp(-delta * 8.5) : 1;
          for (const key of EXPRESSION_PRESETS) {
            if (key === "blink") continue;
            exprWeights[key] += (targets[key] - exprWeights[key]) * exprLerp;
            expr.setValue(key, exprWeights[key]);
          }

          // Natural randomized auto-blinking, sleeping closed eyes, or playful single-eye wink!
          const hasWink =
            actionExprOverride &&
            (typeof actionExprOverride.blinkLeft === "number" ||
              typeof actionExprOverride.blinkRight === "number");

          if (hasWink) {
            exprWeights.blink *= 1 - Math.min(1, delta * 18);
            expr.setValue("blink", exprWeights.blink);
            expr.setValue("blinkLeft", actionExprOverride.blinkLeft ?? 0);
            expr.setValue("blinkRight", actionExprOverride.blinkRight ?? 0);
          } else {
            expr.setValue("blinkLeft", 0);
            expr.setValue("blinkRight", 0);
            let targetBlink = 0;
            if (targets.sleepClosed) {
              targetBlink = 1;
            } else if (isAnim) {
              if (blinkProgress >= 0) {
                blinkProgress += delta / 0.16;
                if (blinkProgress >= 1) {
                  blinkProgress = -1;
                  nextBlinkIn = 3.0 + Math.random() * 2.5;
                  targetBlink = 0;
                } else {
                  targetBlink = Math.sin(blinkProgress * Math.PI);
                }
              } else {
                nextBlinkIn -= delta;
                if (nextBlinkIn <= 0) {
                  blinkProgress = 0;
                }
              }
              if (exprWeights.happy > 0.65) {
                targetBlink *= 1 - (exprWeights.happy - 0.65) * 1.4;
              }
            }

            const blinkLerp = isAnim
              ? targets.sleepClosed
                ? 1 - Math.exp(-delta * 6)
                : 1 - Math.exp(-delta * 26)
              : 1;
            exprWeights.blink +=
              (clamp(targetBlink, 0, 1) - exprWeights.blink) * blinkLerp;
            expr.setValue("blink", exprWeights.blink);
          }

          // Live TTS lip-sync mouth blendshapes (or playful kiss-pucker 'ou' during blow_kiss!)
          if (smoothMouth > 0.01) {
            const aa = clamp(smoothMouth * 0.92, 0, 0.92);
            const ih = clamp(
              smoothMouth * (0.28 + 0.18 * Math.sin(elapsed * 14)),
              0,
              0.45
            );
            const ou = clamp(
              smoothMouth * (0.22 + 0.16 * Math.cos(elapsed * 10.5)),
              0,
              0.4
            );
            expr.setValue("aa", aa);
            expr.setValue("ih", ih);
            expr.setValue("ou", ou);
          } else {
            expr.setValue("aa", clamp(actionExprOverride?.aa ?? 0, 0, 1));
            expr.setValue("ih", 0);
            expr.setValue("ou", clamp(actionExprOverride?.ou ?? 0, 0, 1));
          }
        }

        // Keep VRM lookAt target aligned with gaze in world space
        if (vrm.lookAt) {
          lookAtTarget.position.set(
            smoothYaw * 0.65,
            headWorldY - smoothPitch * 0.42,
            2.1
          );
        }

        vrm.update(isAnim ? delta : 0);
        const fxCue = motionControllerRef.current.consumeFxCue();
        if (fxCue && isAnim) {
          spawnActionFx(fxCue.kind);
        }
        const autoAct = motionControllerRef.current.consumeAutonomousAction();
        if (autoAct && isAnim) {
          onAutonomousActionRef.current?.(autoAct);
        }
      } else if (glbRoot && rigAdapter) {
        if (mixer && isAnim) {
          mixer.update(delta);
        }
        const glbVoice = isAnim ? getVoiceLevel() : 0;
        smoothMouth +=
          (glbVoice - smoothMouth) * (isAnim ? 1 - Math.exp(-delta * 18) : 1);
        motionControllerRef.current.step({
          adapter: rigAdapter,
          rootGroup,
          baseRootY,
          delta,
          elapsed,
          isAnim,
          pose: poseRef.current,
          emotion: emotionRef.current,
          smoothYaw,
          smoothPitch,
          voiceLevel: smoothMouth,
          userOrbitYaw: orbitYawRef.current,
          autoMotionCadence: autoMotionCadenceRef.current,
        });
        const fxCue = motionControllerRef.current.consumeFxCue();
        if (fxCue && isAnim) {
          spawnActionFx(fxCue.kind);
        }
        const autoAct = motionControllerRef.current.consumeAutonomousAction();
        if (autoAct && isAnim) {
          onAutonomousActionRef.current?.(autoAct);
        }
      }

      if (isAnim && fxParticles.length > 0) {
        updateFxParticles(delta);
      }

      renderer.render(scene, camera);
    };

    const updateFrame = (now: number) => {
      rafId = null;
      if (cancelled) return;
      renderSceneFrame(now);

      if (canAnimateNow()) {
        rafId = window.requestAnimationFrame(updateFrame);
      } else if (!animateRef.current && !staticRendered) {
        staticRendered = true;
        rafId = window.requestAnimationFrame(updateFrame);
      }
    };

    const ensureLoop = () => {
      if (canAnimateNow() && rafId === null) {
        lastTime = performance.now();
        rafId = window.requestAnimationFrame(updateFrame);
      }
    };

    const renderNow = () => {
      if (cancelled || !modelReady) return;
      if (rafId !== null) return;
      renderSceneFrame(performance.now());
    };

    renderNowRef.current = renderNow;
    ensureLoopRef.current = ensureLoop;

    const handleVisibilityChange = () => {
      isDocVisible = !document.hidden;
      if (!isDocVisible) {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        ensureLoop();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", handleVisibilityChange);
    }

    let io: IntersectionObserver | null = null;
    if (typeof IntersectionObserver !== "undefined") {
      io = new IntersectionObserver((entries) => {
        const entry = entries[entries.length - 1];
        if (!entry) return;
        isInViewport = entry.isIntersecting;
        if (!isInViewport) {
          if (rafId !== null) {
            window.cancelAnimationFrame(rafId);
            rafId = null;
          }
        } else if (canAnimateNow()) {
          ensureLoop();
        } else if (modelReady) {
          renderNow();
        }
      });
      io.observe(container);
    }

    const onModelLoaded = (gltf: GLTF) => {
      if (cancelled) {
        const orphanVrm = (gltf.userData as { vrm?: VRM } | undefined)?.vrm;
        if (orphanVrm) {
          VRMUtils.deepDispose(orphanVrm.scene);
        } else {
          disposeObject3D(gltf.scene);
        }
        return;
      }

      const loadedVrm =
        kind === "vrm"
          ? (gltf.userData as { vrm?: VRM } | undefined)?.vrm ?? null
          : null;

      if (loadedVrm) {
        vrm = loadedVrm;
        isVrm0 = vrm.meta?.metaVersion === "0";

        // Normalize VRM 0.x orientation to face +Z camera
        if (typeof VRMUtils.rotateVRM0 === "function") {
          VRMUtils.rotateVRM0(vrm);
        } else if (isVrm0) {
          vrm.scene.rotation.y = Math.PI;
        }

        vrm.scene.traverse((obj) => {
          if (obj instanceof THREE.SkinnedMesh || obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
          }
        });

        // Relax default T-pose arms into a natural portrait posture
        const armSign = isVrm0 ? 1 : -1;
        const leftUpperArm =
          vrm.humanoid?.getNormalizedBoneNode("leftUpperArm");
        const rightUpperArm =
          vrm.humanoid?.getNormalizedBoneNode("rightUpperArm");
        const leftLowerArm =
          vrm.humanoid?.getNormalizedBoneNode("leftLowerArm");
        const rightLowerArm =
          vrm.humanoid?.getNormalizedBoneNode("rightLowerArm");
        if (leftUpperArm) {
          leftUpperArm.rotation.z = armSign * 1.15;
          leftUpperArm.rotation.x = armSign * -0.06;
        }
        if (rightUpperArm) {
          rightUpperArm.rotation.z = -armSign * 1.15;
          rightUpperArm.rotation.x = armSign * -0.06;
        }
        if (leftLowerArm) {
          leftLowerArm.rotation.z = armSign * 0.14;
        }
        if (rightLowerArm) {
          rightLowerArm.rotation.z = -armSign * 0.14;
        }

        if (vrm.lookAt) {
          vrm.lookAt.target = lookAtTarget;
        }

        rootGroup.add(vrm.scene);
        vrm.update(0);
        rootGroup.updateMatrixWorld(true);

        // Apply custom AI Model Girl recoloring & 3D bone-mounted signature props when configured
        if (characterStyleRef.current) {
          styledProps = applyCharacterStyleToVrm(vrm, characterStyleRef.current);
          vrm.update(0);
          rootGroup.updateMatrixWorld(true);
        }

        // Auto-frame expressive upper-body bust portrait from humanoid bones
        const box = new THREE.Box3().setFromObject(vrm.scene);
        const boxSize = new THREE.Vector3();
        const boxCenter = new THREE.Vector3();
        box.getSize(boxSize);
        box.getCenter(boxCenter);

        const headNode = vrm.humanoid?.getNormalizedBoneNode("head");
        const chestNode =
          vrm.humanoid?.getNormalizedBoneNode("upperChest") ??
          vrm.humanoid?.getNormalizedBoneNode("chest") ??
          vrm.humanoid?.getNormalizedBoneNode("spine");

        const headPos = new THREE.Vector3();
        const chestPos = new THREE.Vector3();
        let centerX = boxCenter.x;
        let centerZ = boxCenter.z;

        if (headNode) {
          headNode.getWorldPosition(headPos);
          centerX = headPos.x;
          centerZ = headPos.z;
        } else {
          headPos.set(boxCenter.x, box.max.y - boxSize.y * 0.12, boxCenter.z);
        }

        if (chestNode) {
          chestNode.getWorldPosition(chestPos);
        } else {
          chestPos.set(boxCenter.x, headPos.y - boxSize.y * 0.17, boxCenter.z);
        }

        // Center horizontally on X/Z
        vrm.scene.position.x -= centerX;
        vrm.scene.position.z -= centerZ;
        baseRootY = rootGroup.position.y;
        headWorldY = headPos.y;
        fxScale = boxSize.y > 0.2 ? boxSize.y : 1.5;

        const headToChest = Math.max(
          0.12,
          Math.abs(headPos.y - chestPos.y) || boxSize.y * 0.16
        );
        const bustCenterY = chestPos.y + headToChest * 0.94;
        const bustHeight = Math.max(0.46, headToChest * 3.05);
        const halfFovRad = THREE.MathUtils.degToRad(fov / 2);
        const baseDist = bustHeight / 2 / Math.tan(halfFovRad);

        framingRef.current = {
          baseTargetY: bustCenterY,
          baseDist,
          offsetScale: Math.max(0.25, headToChest * 1.2),
        };
        applyCameraFraming();

        // Mount camera-aligned 3D accessory anchor onto the VRM head bone so accessories
        // move naturally with head tilt, gaze tracking, and breathing
        const headHeight = clamp(box.max.y - headPos.y, 0.17, 0.28);
        const headScale = clamp(headHeight / 0.22, 0.86, 1.15);
        const accessoryAnchor = new THREE.Group();
        accessoryAnchor.name = "orrery-accessory-anchor";
        accessoryAnchor.scale.setScalar(headScale);
        if (headNode) {
          vrm.scene.updateMatrixWorld(true);
          const headWorld = new THREE.Vector3();
          headNode.getWorldPosition(headWorld);
          const localForward = headNode
            .worldToLocal(headWorld.clone().add(new THREE.Vector3(0, 0, 1)))
            .normalize();
          if (localForward.z < 0) {
            accessoryAnchor.rotation.y = Math.PI;
          }
          headNode.add(accessoryAnchor);
        } else {
          accessoryAnchor.position.set(0, headPos.y, 0);
          rootGroup.add(accessoryAnchor);
        }
        accessoryAnchorRef.current = accessoryAnchor;
        syncAccessoryMesh(accessoryRef.current);
        rigAdapter = new VrmRigAdapter(vrm, isVrm0, styledProps);
        onRigReadyRef.current?.(rigAdapter.summary);
      } else {
        // Generic Blender / AI-sculpted GLB / GLTF model
        glbRoot = gltf.scene;
        const maxAniso = Math.min(8, renderer.capabilities.getMaxAnisotropy());
        glbRoot.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
            const mats = Array.isArray(obj.material)
              ? obj.material
              : [obj.material];
            for (const mat of mats) {
              if (!mat) continue;
              const m = mat as THREE.MeshStandardMaterial;
              for (const tex of [m.map, m.emissiveMap, m.normalMap, m.roughnessMap]) {
                if (tex instanceof THREE.Texture) {
                  tex.anisotropy = maxAniso;
                  tex.needsUpdate = true;
                }
              }
            }
          }
        });
        rootGroup.add(glbRoot);
        rootGroup.updateMatrixWorld(true);

        const box = new THREE.Box3().setFromObject(glbRoot);
        const boxSize = new THREE.Vector3();
        const boxCenter = new THREE.Vector3();
        box.getSize(boxSize);
        box.getCenter(boxCenter);

        glbRoot.position.sub(boxCenter);
        baseRootY = rootGroup.position.y;
        rootGroup.updateMatrixWorld(true);

        // Universal Rig Resolution for GLBs:
        // 1. Pre-rigged SkinnedMesh GLB (Mixamo / RPM / Blender / Unity) -> SkinnedGlbRigAdapter
        // 2. Explicit or auto-detected upright static humanoid figurine -> 13-bone AutoRiggedHumanoidAdapter
        // 3. 3D Animal pets & non-humanoid GLBs -> ElasticPetRigAdapter (squash/stretch + bounce)
        const skinnedAdapter = SkinnedGlbRigAdapter.tryCreate(glbRoot);
        if (skinnedAdapter) {
          rigAdapter = skinnedAdapter;
        } else {
          const requestedProfile = autoRigHumanoidRef.current;
          const resolvedProfile: HumanoidRigProfile | null =
            requestedProfile === "auto"
              ? detectStaticHumanoidProfile(glbRoot)
              : requestedProfile;
          if (resolvedProfile) {
            riggedGlb = autoRigHumanoidGlb(glbRoot, resolvedProfile);
          }
          rigAdapter = riggedGlb
            ? new AutoRiggedHumanoidAdapter(riggedGlb)
            : new ElasticPetRigAdapter();
        }
        onRigReadyRef.current?.(rigAdapter.summary);

        const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 0.2);
        fxScale = boxSize.y > 0.2 ? boxSize.y : maxDim;
        headWorldY = riggedGlb ? boxSize.y * 0.29 : boxSize.y * 0.22;
        const halfFovRad = THREE.MathUtils.degToRad(fov / 2);
        const baseDist = riggedGlb
          ? (boxSize.y * 0.6) / Math.tan(halfFovRad)
          : (maxDim * 0.62) / Math.tan(halfFovRad);

        framingRef.current = {
          baseTargetY: riggedGlb ? boxSize.y * 0.02 : 0,
          baseDist,
          offsetScale: maxDim * 0.35,
        };
        applyCameraFraming();

        const accessoryAnchor = new THREE.Group();
        accessoryAnchor.name = "orrery-accessory-anchor";
        if (riggedGlb) {
          const isChibi = riggedGlb.profile === "chibi";
          const headScale = isChibi ? 1.42 : 1.05;
          accessoryAnchor.scale.setScalar(headScale);
          accessoryAnchor.position.set(
            0,
            isChibi ? boxSize.y * 0.14 : boxSize.y * 0.095,
            0
          );
          riggedGlb.bones.head.add(accessoryAnchor);
        } else {
          const glbHeadScale = clamp((boxSize.y * 0.36) / 0.22, 0.6, 2.2);
          accessoryAnchor.position.set(0, boxSize.y * 0.22, 0);
          accessoryAnchor.scale.setScalar(glbHeadScale);
          rootGroup.add(accessoryAnchor);
        }
        accessoryAnchorRef.current = accessoryAnchor;
        syncAccessoryMesh(accessoryRef.current);

        if (!skinnedAdapter && gltf.animations && gltf.animations.length > 0) {
          mixer = new THREE.AnimationMixer(glbRoot);
          const action = mixer.clipAction(gltf.animations[0]);
          action.play();
        }
      }

      modelReady = true;
      setLoaded(true);
      lastTime = performance.now();
      rafId = window.requestAnimationFrame(updateFrame);
    };

    const onModelError = () => {
      if (!cancelled) {
        onErrorRef.current?.();
      }
    };

    loader.load(modelUrl, onModelLoaded, undefined, onModelError);

    return () => {
      cancelled = true;
      if (renderNowRef.current === renderNow) {
        renderNowRef.current = null;
      }
      if (ensureLoopRef.current === ensureLoop) {
        ensureLoopRef.current = null;
      }
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", handleVisibilityChange);
      }
      if (io) {
        io.disconnect();
        io = null;
      }
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      if (mixer) {
        mixer.stopAllAction();
        mixer = null;
      }
      if (styledProps) {
        styledProps.dispose();
        styledProps = null;
      }
      if (vrm) {
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
        vrm = null;
      }
      riggedGlb = null;
      rigAdapter = null;
      rootGroup.scale.set(1, 1, 1);
      rootGroup.rotation.set(0, 0, 0);
      if (glbRoot) {
        disposeObject3D(glbRoot);
        glbRoot = null;
      }
      for (const p of fxParticles) {
        fxGroup.remove(p.sprite);
        p.sprite.material.dispose();
      }
      fxParticles.length = 0;
      disposeObject3D(rootGroup);
      scene.clear();
      renderer.dispose();
      renderer.forceContextLoss();
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
      if (cameraRef.current === camera) {
        cameraRef.current = null;
      }
      if (activeAccessoryObjRef.current) {
        disposeObject3D(activeAccessoryObjRef.current);
        activeAccessoryObjRef.current = null;
      }
      accessoryAnchorRef.current = null;
      framingRef.current = null;
    };
  }, [modelUrl, kind, characterStyleKey, autoRigHumanoid]);

  return (
    <div
      style={{ width: size, height: size }}
      className={`relative select-none overflow-hidden ${
        interactiveOrbit ? "cursor-grab active:cursor-grabbing" : ""
      }`}
      onPointerDown={(e) => {
        if (!interactiveOrbit) return;
        draggingRef.current = { active: true, lastX: e.clientX };
        try {
          (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      onPointerMove={(e) => {
        if (!interactiveOrbit || !draggingRef.current.active) return;
        const dx = e.clientX - draggingRef.current.lastX;
        draggingRef.current.lastX = e.clientX;
        orbitYawRef.current += dx * 0.012;
        renderNowRef.current?.();
      }}
      onPointerUp={(e) => {
        if (!interactiveOrbit) return;
        draggingRef.current.active = false;
        try {
          (e.currentTarget as HTMLElement).releasePointerCapture(e.pointerId);
        } catch {
          // ignore
        }
      }}
      onPointerCancel={() => {
        draggingRef.current.active = false;
      }}
      onDoubleClick={() => {
        if (!interactiveOrbit) return;
        orbitYawRef.current = 0;
        renderNowRef.current?.();
      }}
    >
      <div
        ref={containerRef}
        className={`w-full h-full transition-opacity duration-300 ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
      {!loaded && (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
          <div className="w-7 h-7 rounded-full border-2 border-[#D97757]/25 border-t-[#D97757] animate-spin" />
        </div>
      )}
    </div>
  );
}
