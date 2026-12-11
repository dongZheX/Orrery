import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import {
  GLTFLoader,
  type GLTF,
} from "three/examples/jsm/loaders/GLTFLoader.js";
import { VRM, VRMLoaderPlugin, VRMUtils } from "@pixiv/three-vrm";

export interface ThreeAvatarRendererProps {
  modelUrl: string;
  kind: "vrm" | "glb";
  size: number;
  emotion?: string;
  pose?: string;
  eyeOffset?: { x: number; y: number };
  cameraOffsetY?: number;
  cameraZoom?: number;
  animate?: boolean;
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
  eyeOffset,
  cameraOffsetY = 0,
  cameraZoom = 1,
  animate = true,
  onError,
}: ThreeAvatarRendererProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  // Live prop refs so animation loop & resize handlers stay fresh without reloading WebGL
  const emotionRef = useRef(emotion);
  const poseRef = useRef(pose);
  const eyeOffsetRef = useRef(eyeOffset ?? { x: 0, y: 0 });
  const cameraOffsetYRef = useRef(cameraOffsetY);
  const cameraZoomRef = useRef(cameraZoom);
  const animateRef = useRef(animate);
  const onErrorRef = useRef(onError);
  const sizeRef = useRef(size);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const framingRef = useRef<FramingMetrics | null>(null);

  emotionRef.current = emotion;
  poseRef.current = pose;
  eyeOffsetRef.current = eyeOffset ?? { x: 0, y: 0 };
  cameraOffsetYRef.current = cameraOffsetY;
  cameraZoomRef.current = cameraZoom;
  animateRef.current = animate;
  onErrorRef.current = onError;
  sizeRef.current = size;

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
  }, [size]);

  // Update camera framing when offset/zoom changes
  useEffect(() => {
    applyCameraFraming();
  }, [cameraOffsetY, cameraZoom]);

  // Main WebGL + GLTF/VRM lifecycle (re-runs only when modelUrl or kind changes)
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

    const lookAtTarget = new THREE.Object3D();
    lookAtTarget.position.set(0, 1.4, 2.0);
    scene.add(lookAtTarget);

    let vrm: VRM | null = null;
    let glbRoot: THREE.Object3D | null = null;
    let mixer: THREE.AnimationMixer | null = null;
    let isVrm0 = false;
    let baseRootY = 0;
    let headWorldY = 1.45;
    let rafId: number | null = null;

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
    let elapsed = 0;
    let lastTime = performance.now();
    let staticRendered = false;

    const loader = new GLTFLoader();
    loader.setCrossOrigin("anonymous");
    if (kind === "vrm") {
      loader.register((parser) => new VRMLoaderPlugin(parser));
    }

    const updateFrame = (now: number) => {
      if (cancelled) return;
      const rawDelta = (now - lastTime) / 1000;
      lastTime = now;
      const delta = clamp(rawDelta, 0.001, 0.05);
      const isAnim = animateRef.current;

      if (isAnim) {
        elapsed += delta;
      }

      const eye = eyeOffsetRef.current;
      const nx = clamp((eye?.x ?? 0) / 3.2, -1, 1);
      const ny = clamp((eye?.y ?? 0) / 2.6, -1, 1);
      const gazeLerp = 1 - Math.exp(-delta * 6.5);
      smoothYaw += (nx - smoothYaw) * gazeLerp;
      smoothPitch += (ny - smoothPitch) * gazeLerp;

      if (vrm) {
        const expr = vrm.expressionManager;
        if (expr) {
          const targets = resolveExpressionTargets(
            emotionRef.current,
            poseRef.current
          );
          const exprLerp = 1 - Math.exp(-delta * 7.5);

          for (const key of EXPRESSION_PRESETS) {
            if (key === "blink") continue;
            exprWeights[key] += (targets[key] - exprWeights[key]) * exprLerp;
            expr.setValue(key, exprWeights[key]);
          }

          // Natural randomized auto-blinking every 3–5.5s, or closed eyes when sleeping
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
            // Dampen auto-blink slightly when happy smile already narrows eyes
            if (exprWeights.happy > 0.65) {
              targetBlink *= 1 - (exprWeights.happy - 0.65) * 1.4;
            }
          }

          const blinkLerp = targets.sleepClosed
            ? 1 - Math.exp(-delta * 6)
            : 1 - Math.exp(-delta * 26);
          exprWeights.blink +=
            (clamp(targetBlink, 0, 1) - exprWeights.blink) * blinkLerp;
          expr.setValue("blink", exprWeights.blink);
        }

        // Gentle breathing chest/root sway
        const breath = isAnim ? Math.sin(elapsed * 1.6) : 0;
        const slowSway = isAnim ? Math.sin(elapsed * 0.85) : 0;
        const isCelebratory =
          poseRef.current === "celebrate" || emotionRef.current === "ecstatic";
        const bounceOffset =
          isAnim && isCelebratory
            ? Math.abs(Math.sin(elapsed * 4.2)) * 0.014
            : 0;
        rootGroup.position.y = baseRootY + breath * 0.0045 + bounceOffset;

        const pitchSign = isVrm0 ? -1 : 1;
        const chestNode =
          vrm.humanoid?.getNormalizedBoneNode("upperChest") ??
          vrm.humanoid?.getNormalizedBoneNode("chest") ??
          vrm.humanoid?.getNormalizedBoneNode("spine");
        if (chestNode) {
          chestNode.rotation.x = breath * 0.022 * pitchSign;
          chestNode.rotation.z = slowSway * 0.015;
        }

        // Subtle head + neck gaze tracking & organic sway
        const headNode = vrm.humanoid?.getNormalizedBoneNode("head");
        const neckNode = vrm.humanoid?.getNormalizedBoneNode("neck");
        const targetYaw = smoothYaw * 0.24 + slowSway * 0.032;
        const targetPitch =
          (smoothPitch * 0.14 +
            (poseRef.current === "sleeping" || emotionRef.current === "sleepy"
              ? 0.12
              : 0)) *
          pitchSign;
        if (neckNode) {
          neckNode.rotation.y = targetYaw * 0.35;
          neckNode.rotation.x = targetPitch * 0.35;
        }
        if (headNode) {
          headNode.rotation.y = targetYaw * 0.65;
          headNode.rotation.x = targetPitch * 0.65;
          headNode.rotation.z = slowSway * 0.028 - smoothYaw * 0.04;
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
      } else if (glbRoot) {
        if (mixer && isAnim) {
          mixer.update(delta);
        }
        const breath = isAnim ? Math.sin(elapsed * 1.6) : 0;
        const slowSway = isAnim ? Math.sin(elapsed * 0.85) : 0;
        rootGroup.position.y = baseRootY + breath * 0.012;
        rootGroup.rotation.y = smoothYaw * 0.24 + slowSway * 0.06;
        rootGroup.rotation.x = smoothPitch * 0.12 + breath * 0.018;
      }

      renderer.render(scene, camera);

      if (isAnim) {
        rafId = window.requestAnimationFrame(updateFrame);
      } else if (!staticRendered) {
        staticRendered = true;
        rafId = window.requestAnimationFrame(updateFrame);
      } else {
        rafId = null;
      }
    };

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

        const headToChest = Math.max(
          0.12,
          Math.abs(headPos.y - chestPos.y) || boxSize.y * 0.16
        );
        const bustCenterY = chestPos.y + headToChest * 0.88;
        const bustHeight = Math.max(0.42, headToChest * 2.85);
        const halfFovRad = THREE.MathUtils.degToRad(fov / 2);
        const baseDist = bustHeight / 2 / Math.tan(halfFovRad);

        framingRef.current = {
          baseTargetY: bustCenterY,
          baseDist,
          offsetScale: Math.max(0.25, headToChest * 1.2),
        };
        applyCameraFraming();
      } else {
        // Generic Blender GLB / GLTF model
        glbRoot = gltf.scene;
        glbRoot.traverse((obj) => {
          if (obj instanceof THREE.Mesh) {
            obj.frustumCulled = false;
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

        const maxDim = Math.max(boxSize.x, boxSize.y, boxSize.z, 0.2);
        const halfFovRad = THREE.MathUtils.degToRad(fov / 2);
        const baseDist = (maxDim * 0.62) / Math.tan(halfFovRad);

        framingRef.current = {
          baseTargetY: 0,
          baseDist,
          offsetScale: maxDim * 0.35,
        };
        applyCameraFraming();

        if (gltf.animations && gltf.animations.length > 0) {
          mixer = new THREE.AnimationMixer(glbRoot);
          const action = mixer.clipAction(gltf.animations[0]);
          action.play();
        }
      }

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
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      canvas.removeEventListener("webglcontextlost", handleContextLost);
      if (mixer) {
        mixer.stopAllAction();
        mixer = null;
      }
      if (vrm) {
        scene.remove(vrm.scene);
        VRMUtils.deepDispose(vrm.scene);
        vrm = null;
      }
      if (glbRoot) {
        disposeObject3D(glbRoot);
        glbRoot = null;
      }
      disposeObject3D(rootGroup);
      scene.clear();
      renderer.dispose();
      if (canvas.parentNode === container) {
        container.removeChild(canvas);
      }
      if (rendererRef.current === renderer) {
        rendererRef.current = null;
      }
      if (cameraRef.current === camera) {
        cameraRef.current = null;
      }
      framingRef.current = null;
    };
  }, [modelUrl, kind]);

  return (
    <div
      style={{ width: size, height: size }}
      className="relative select-none overflow-hidden"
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
