import * as THREE from "three";

export type HumanoidRigProfile = "anime" | "chibi";

export type RiggedBoneKey =
  | "hips"
  | "spine"
  | "chest"
  | "neck"
  | "head"
  | "leftUpperArm"
  | "leftLowerArm"
  | "rightUpperArm"
  | "rightLowerArm"
  | "leftUpperLeg"
  | "leftLowerLeg"
  | "rightUpperLeg"
  | "rightLowerLeg";

export interface RiggedHumanoidHandle {
  bones: Record<RiggedBoneKey, THREE.Bone>;
  headWorldY: number;
  chestWorldY: number;
  profile: HumanoidRigProfile;
  /** True when the mesh has clearly separated legs below the skirt/hip line */
  hasSplitLegs: boolean;
  /** Normalized skirt hem height (0..1); leg motion is gently damped for long dresses */
  skirtHemNorm: number;
  /** Measured rest unit directions for exact quaternion retargeting */
  restUpperLeftDir: THREE.Vector3;
  restLowerLeftDir: THREE.Vector3;
  restUpperRightDir: THREE.Vector3;
  restLowerRightDir: THREE.Vector3;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(1e-5, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Projects 2D point (px, py) onto segment A -> B and returns:
 * - t in [0, 1] along segment
 * - dist perpendicular/endpoint distance to segment
 */
function pointToSegment2D(
  px: number,
  py: number,
  ax: number,
  ay: number,
  bx: number,
  by: number
): { t: number; dist: number; rawT: number } {
  const abx = bx - ax;
  const aby = by - ay;
  const lenSq = abx * abx + aby * aby;
  if (lenSq < 1e-8) {
    return { t: 0, rawT: 0, dist: Math.hypot(px - ax, py - ay) };
  }
  const rawT = ((px - ax) * abx + (py - ay) * aby) / lenSq;
  const t = clamp01(rawT);
  const cx = ax + abx * t;
  const cy = ay + aby * t;
  return { t, rawT, dist: Math.hypot(px - cx, py - cy) };
}

/**
 * Inspects a static (unskinned) GLB's proportions to decide whether it is an upright
 * humanoid figurine eligible for automatic 13-bone humanoid rigging (as opposed to a
 * sitting quadruped pet like a cat/dog).
 */
export function detectStaticHumanoidProfile(
  glbRoot: THREE.Object3D
): HumanoidRigProfile | null {
  let hasSkinned = false;
  let meshCount = 0;
  glbRoot.traverse((obj) => {
    if (obj instanceof THREE.SkinnedMesh) hasSkinned = true;
    if (obj instanceof THREE.Mesh) meshCount += 1;
  });
  if (hasSkinned || meshCount === 0) return null;

  glbRoot.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(glbRoot);
  if (box.isEmpty()) return null;
  const size = new THREE.Vector3();
  box.getSize(size);
  if (size.y < 0.2 || size.x < 0.05 || size.z < 0.05) return null;

  const hOverW = size.y / size.x;
  const hOverD = size.y / size.z;
  // Upright humanoids consistently have H/W >= 1.65 and H/D >= 2.15,
  // whereas sitting/standing 3D cats and dogs stay around H/W ~ 0.9..1.35.
  if (hOverW < 1.65 || hOverD < 2.15) return null;

  // Chibi blind-box figurines tend to have a slightly rounder top-head depth relative to height
  return hOverD < 3.1 && hOverW < 2.25 ? "chibi" : "anime";
}

/**
 * Converts a front-facing A-pose figurine GLB mesh (facing +Z, centered X/Z)
 * into a smoothly weighted THREE.SkinnedMesh with a silhouette-calibrated 13-bone
 * full-body humanoid skeleton (hips, spine, chest, neck, head, 4 arm bones, 4 leg bones).
 *
 * Automatically detects neck pinch (so tall hats like straw hats never pull shoulders upward)
 * and leg separation vs long dresses so full-body portable motion packs deform organically
 * without tearing.
 */
export function autoRigHumanoidGlb(
  glbRoot: THREE.Object3D,
  profile: HumanoidRigProfile = "anime"
): RiggedHumanoidHandle | null {
  glbRoot.updateMatrixWorld(true);
  const meshes: THREE.Mesh[] = [];
  glbRoot.traverse((obj) => {
    if (obj instanceof THREE.Mesh && !(obj instanceof THREE.SkinnedMesh)) {
      meshes.push(obj);
    }
  });
  if (meshes.length === 0) return null;

  // Bake all mesh geometries into glbRoot's LOCAL coordinate space first so bounds,
  // bone positions, and skinning weights share the exact same coordinate frame
  // regardless of glbRoot.position (e.g. after glbRoot.position.sub(boxCenter)).
  const invRoot = glbRoot.matrixWorld.clone().invert();
  const bakedEntries: { mesh: THREE.Mesh; geom: THREE.BufferGeometry }[] = [];
  const localBox = new THREE.Box3();
  const tmpV = new THREE.Vector3();

  for (const mesh of meshes) {
    const geom = mesh.geometry;
    const posAttr = geom.getAttribute("position");
    if (!posAttr) continue;
    const toRoot = new THREE.Matrix4().multiplyMatrices(invRoot, mesh.matrixWorld);
    const bakedGeom = geom.clone();
    bakedGeom.applyMatrix4(toRoot);
    const pos = bakedGeom.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      tmpV.fromBufferAttribute(pos, i);
      localBox.expandByPoint(tmpV);
    }
    bakedEntries.push({ mesh, geom: bakedGeom });
  }
  if (bakedEntries.length === 0 || localBox.isEmpty()) return null;

  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  localBox.getSize(size);
  localBox.getCenter(center);

  const H = Math.max(0.2, size.y);
  const yMin = localBox.min.y;
  const cx = center.x;

  // Measure actual torso Z center (avoid skewing skeleton backward on figurines with long tails/capes)
  let torsoZSum = 0;
  let torsoZCount = 0;
  for (const { geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    const step = Math.max(1, Math.floor(pos.count / 4000));
    for (let i = 0; i < pos.count; i += step) {
      tmpV.fromBufferAttribute(pos, i);
      const yn = (tmpV.y - yMin) / H;
      if (yn >= 0.54 && yn <= 0.72 && Math.abs(tmpV.x - cx) < 0.08 * H) {
        torsoZSum += tmpV.z;
        torsoZCount += 1;
      }
    }
  }
  const cz = torsoZCount > 20 ? torsoZSum / torsoZCount : center.z;

  // Silhouette Y-slice scan (40 bins) to calibrate neck pinch, arm reach, and skirt/leg split.
  // Track torso-plane width separately (excluding rear tails/capes behind cz - 0.075*H) so
  // tails like dragon/cat tails behind the legs never masquerade as a long skirt!
  const BINS = 40;
  const binMinX = new Float32Array(BINS).fill(Infinity);
  const binMaxX = new Float32Array(BINS).fill(-Infinity);
  const frontMinX = new Float32Array(BINS).fill(Infinity);
  const frontMaxX = new Float32Array(BINS).fill(-Infinity);
  const binTotal = new Uint32Array(BINS);
  const frontTotal = new Uint32Array(BINS);
  const binCenterCount = new Uint32Array(BINS);

  for (const { geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      tmpV.fromBufferAttribute(pos, i);
      const yn = clamp01((tmpV.y - yMin) / H);
      const b = Math.min(BINS - 1, Math.floor(yn * BINS));
      if (tmpV.x < binMinX[b]) binMinX[b] = tmpV.x;
      if (tmpV.x > binMaxX[b]) binMaxX[b] = tmpV.x;
      binTotal[b] += 1;
      if (tmpV.z > cz - 0.075 * H) {
        if (tmpV.x < frontMinX[b]) frontMinX[b] = tmpV.x;
        if (tmpV.x > frontMaxX[b]) frontMaxX[b] = tmpV.x;
        frontTotal[b] += 1;
        if (Math.abs(tmpV.x - cx) < 0.022 * H) {
          binCenterCount[b] += 1;
        }
      }
    }
  }

  const binWidthNorm = (b: number): number =>
    binTotal[b] > 0 && isFinite(binMinX[b]) && isFinite(binMaxX[b])
      ? (binMaxX[b] - binMinX[b]) / H
      : 0;
  const frontWidthNorm = (b: number): number =>
    frontTotal[b] > 0 && isFinite(frontMinX[b]) && isFinite(frontMaxX[b])
      ? (frontMaxX[b] - frontMinX[b]) / H
      : 0;

  const isChibi = profile === "chibi";
  const defaultNeckF = isChibi ? 0.645 : 0.742;

  // Detect neck pinch (local width minimum in the upper torso/head transition zone)
  // Handles figurines wearing tall hats/crowns whose top expands H by 8-15%
  const neckSearchLo = Math.floor((isChibi ? 0.58 : 0.66) * BINS);
  const neckSearchHi = Math.min(BINS - 2, Math.ceil((isChibi ? 0.72 : 0.8) * BINS));
  let bestNeckBin = -1;
  let bestNeckW = Infinity;
  for (let b = neckSearchLo; b <= neckSearchHi; b++) {
    const w = binWidthNorm(b);
    if (w > 0.08 && w < bestNeckW) {
      bestNeckW = w;
      bestNeckBin = b;
    }
  }
  const detectedNeckF =
    bestNeckBin >= 0 ? (bestNeckBin + 0.5) / BINS : defaultNeckF;
  // Blend softly & clamp so wide hair/scarves never push anatomy out of bounds
  const yNeckF = clamp(
    defaultNeckF * 0.45 + detectedNeckF * 0.55,
    defaultNeckF - 0.045,
    defaultNeckF + 0.025
  );
  const neckShift = yNeckF - defaultNeckF;

  const yHipsF = clamp((isChibi ? 0.4 : 0.435) + neckShift * 0.45, 0.36, 0.46);
  const ySpineF = clamp((isChibi ? 0.49 : 0.535) + neckShift * 0.65, 0.44, 0.56);
  const yChestF = clamp((isChibi ? 0.55 : 0.615) + neckShift * 0.85, 0.51, 0.64);
  const yShoulderF = clamp((isChibi ? 0.6 : 0.692) + neckShift * 0.95, 0.56, 0.715);
  const yHeadF = clamp(yNeckF + (isChibi ? 0.036 : 0.034), 0.65, 0.81);
  const yKneeF = yHipsF * 0.52;

  // Detect leg split vs long skirt using torso-plane slices (immune to rear tails/capes!)
  let splitBins = 0;
  let skirtHemNorm = yHipsF;
  for (let b = Math.floor(0.06 * BINS); b <= Math.floor(0.34 * BINS); b++) {
    const ratio = frontTotal[b] > 0 ? binCenterCount[b] / frontTotal[b] : 1;
    if (ratio < 0.04) {
      splitBins += 1;
    }
  }
  // Find lowest skirt flare bin above ankles (where front body width jumps > 0.24*H)
  for (let b = Math.floor(0.12 * BINS); b <= Math.floor(0.4 * BINS); b++) {
    if (frontWidthNorm(b) > 0.24) {
      skirtHemNorm = b / BINS;
      break;
    }
  }
  const hasSplitLegs = splitBins >= 4 && skirtHemNorm > 0.26;

  const yHips = yMin + yHipsF * H;
  const ySpine = yMin + ySpineF * H;
  const yChest = yMin + yChestF * H;
  const yShoulder = yMin + yShoulderF * H;
  const yNeck = yMin + yNeckF * H;
  const yHead = yMin + yHeadF * H;
  const yKnee = yMin + yKneeF * H;

  // Measure actual lateral arm reach in the front-facing arm/hand band
  let maxArmReachX = 0;
  for (const { geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      tmpV.fromBufferAttribute(pos, i);
      const yn = (tmpV.y - yMin) / H;
      if (yn >= yHipsF - 0.02 && yn <= yShoulderF - 0.04 && tmpV.z > cz - 0.07 * H) {
        const dx = Math.abs(tmpV.x - cx);
        if (dx > maxArmReachX) maxArmReachX = dx;
      }
    }
  }
  const maxArmReachNorm = maxArmReachX / H;
  const shoulderX = (isChibi ? 0.092 : 0.098) * H;
  const defaultHandDx = (isChibi ? 0.22 : 0.25) * H;
  const fittedHandDx =
    maxArmReachNorm > 0.135
      ? Math.max(
          0.055 * H,
          Math.min(defaultHandDx, maxArmReachX - shoulderX - 0.006 * H)
        )
      : defaultHandDx;
  const elbowDx = fittedHandDx * 0.43;
  const elbowDy = (isChibi ? -0.092 : -0.1) * H;
  const handDx = fittedHandDx;
  const handDy = (isChibi ? -0.24 : -0.265) * H;
  const hipWallNorm = Math.min(
    isChibi ? 0.115 : 0.148,
    maxArmReachNorm > 0.145 ? Math.max(0.118, maxArmReachNorm * 0.64) : 0.148
  );
  const legHipX = (isChibi ? 0.048 : 0.052) * H;

  // Bone indices (13 total):
  // 0: hips, 1: spine, 2: chest, 3: neck, 4: head,
  // 5: leftUpperArm (+X), 6: leftLowerArm, 7: rightUpperArm (-X), 8: rightLowerArm,
  // 9: leftUpperLeg (+X), 10: leftLowerLeg, 11: rightUpperLeg (-X), 12: rightLowerLeg
  const hips = new THREE.Bone();
  hips.name = "hips";
  hips.position.set(cx, yHips, cz);

  const spine = new THREE.Bone();
  spine.name = "spine";
  spine.position.set(0, ySpine - yHips, 0);
  hips.add(spine);

  const chest = new THREE.Bone();
  chest.name = "chest";
  chest.position.set(0, yChest - ySpine, 0);
  spine.add(chest);

  const neck = new THREE.Bone();
  neck.name = "neck";
  neck.position.set(0, yNeck - yChest, 0);
  chest.add(neck);

  const head = new THREE.Bone();
  head.name = "head";
  head.position.set(0, yHead - yNeck, 0);
  neck.add(head);

  const leftUpperArm = new THREE.Bone();
  leftUpperArm.name = "leftUpperArm";
  leftUpperArm.position.set(shoulderX, yShoulder - yChest, 0);
  chest.add(leftUpperArm);

  const leftLowerArm = new THREE.Bone();
  leftLowerArm.name = "leftLowerArm";
  leftLowerArm.position.set(elbowDx, elbowDy, 0);
  leftUpperArm.add(leftLowerArm);

  const rightUpperArm = new THREE.Bone();
  rightUpperArm.name = "rightUpperArm";
  rightUpperArm.position.set(-shoulderX, yShoulder - yChest, 0);
  chest.add(rightUpperArm);

  const rightLowerArm = new THREE.Bone();
  rightLowerArm.name = "rightLowerArm";
  rightLowerArm.position.set(-elbowDx, elbowDy, 0);
  rightUpperArm.add(rightLowerArm);

  const leftUpperLeg = new THREE.Bone();
  leftUpperLeg.name = "leftUpperLeg";
  leftUpperLeg.position.set(legHipX, -0.02 * H, 0);
  hips.add(leftUpperLeg);

  const leftLowerLeg = new THREE.Bone();
  leftLowerLeg.name = "leftLowerLeg";
  leftLowerLeg.position.set(0, yKnee - (yHips - 0.02 * H), 0);
  leftUpperLeg.add(leftLowerLeg);

  const rightUpperLeg = new THREE.Bone();
  rightUpperLeg.name = "rightUpperLeg";
  rightUpperLeg.position.set(-legHipX, -0.02 * H, 0);
  hips.add(rightUpperLeg);

  const rightLowerLeg = new THREE.Bone();
  rightLowerLeg.name = "rightLowerLeg";
  rightLowerLeg.position.set(0, yKnee - (yHips - 0.02 * H), 0);
  rightUpperLeg.add(rightLowerLeg);

  const boneList = [
    hips,
    spine,
    chest,
    neck,
    head,
    leftUpperArm,
    leftLowerArm,
    rightUpperArm,
    rightLowerArm,
    leftUpperLeg,
    leftLowerLeg,
    rightUpperLeg,
    rightLowerLeg,
  ];

  // Attach root bone to glbRoot so bone local coordinates match baked geometry local coordinates 1:1
  glbRoot.add(hips);
  glbRoot.updateMatrixWorld(true);

  const skeleton = new THREE.Skeleton(boneList);
  const vLocal = new THREE.Vector3();

  const armRadius = (isChibi ? 0.048 : 0.055) * H;
  const armFadeOuter = (isChibi ? 0.072 : 0.08) * H;

  for (const { mesh, geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    const count = pos.count;

    const skinIndices = new Uint16Array(count * 4);
    const skinWeights = new Float32Array(count * 4);
    const weights = new Float32Array(13);

    for (let i = 0; i < count; i++) {
      vLocal.fromBufferAttribute(pos, i);
      const x = vLocal.x;
      const y = vLocal.y;
      const z = vLocal.z;
      const yn = (y - yMin) / H;

      weights.fill(0);

      // 1. Check Left Arm (+X) and Right Arm (-X) outside torso/jacket wall
      let armTotal = 0;
      const dxFromCenter = x - cx;
      const absDx = Math.abs(dxFromCenter);
      const torsoT = clamp01((yn - yHipsF) / Math.max(0.05, yShoulderF - yHipsF));
      const torsoWall =
        (hipWallNorm * (1 - torsoT) + (isChibi ? 0.084 : 0.092) * torsoT) * H;

      if (
        yn >= yHipsF - 0.02 &&
        yn <= yShoulderF + 0.045 &&
        absDx > torsoWall - 0.012 * H
      ) {
        const isLeft = dxFromCenter > 0;
        const sign = isLeft ? 1 : -1;
        const sx = cx + sign * shoulderX;
        const sy = yShoulder;
        const hx = sx + sign * handDx;
        const hy = sy + handDy;
        const seg = pointToSegment2D(x, y, sx, sy, hx, hy);

        // Smooth depth gate keeps rear dragon/cat tails and long back hair 100% locked to torso/hips
        // (eliminates bat-wing tail/hair spikes when lifting arms!).
        const depthMask = smoothstep(cz - 0.072 * H, cz - 0.028 * H, z);
        // Tighter radial envelope near lower waist/jacket-hem keeps puffy jacket flaps anchored to torso
        const radialTightness = 0.84 + 0.32 * torsoT;
        const localFadeOuter = armFadeOuter * radialTightness;
        if (depthMask > 1e-4 && seg.rawT > -0.02 && seg.dist < localFadeOuter) {
          const wallMask = smoothstep(
            torsoWall - 0.008 * H,
            torsoWall + 0.028 * H,
            absDx
          );
          const alongMask = smoothstep(0.0, 0.18, seg.rawT);
          const radialMask =
            1 - smoothstep(armRadius * 0.8, localFadeOuter, seg.dist);
          armTotal = clamp01(depthMask * wallMask * alongMask * radialMask);
          const elbowBlend = smoothstep(0.32, 0.58, seg.t);
          if (isLeft) {
            weights[5] = armTotal * (1 - elbowBlend);
            weights[6] = armTotal * elbowBlend;
          } else {
            weights[7] = armTotal * (1 - elbowBlend);
            weights[8] = armTotal * elbowBlend;
          }
        }
      }

      // 2. Remaining weight goes to torso/neck/head or legs/skirt chain
      const bodyRem = Math.max(0, 1 - armTotal);
      if (bodyRem > 1e-5) {
        if (yn >= yNeckF + 0.028) {
          weights[4] += bodyRem; // head (includes hats & upper hair cleanly)
        } else if (yn >= yNeckF - 0.03) {
          const t = smoothstep(yNeckF - 0.03, yNeckF + 0.028, yn);
          weights[4] += bodyRem * t;
          weights[3] += bodyRem * (1 - t) * 0.55;
          weights[2] += bodyRem * (1 - t) * 0.45;
        } else if (yn >= yChestF - 0.04) {
          const t = smoothstep(yChestF - 0.04, yNeckF - 0.03, yn);
          const isBackHair =
            !isChibi && z < cz - 0.055 * H && absDx < 0.17 * H;
          if (isBackHair) {
            weights[4] += bodyRem * 0.28 * t;
            weights[2] += bodyRem * (1 - 0.28 * t);
          } else {
            weights[3] += bodyRem * 0.2 * t;
            weights[2] += bodyRem * (1 - 0.2 * t);
          }
        } else if (yn >= yHipsF) {
          const t = smoothstep(yHipsF, yChestF - 0.04, yn);
          weights[2] += bodyRem * t * 0.72;
          weights[1] += bodyRem * (t * 0.28 + (1 - t) * 0.55);
          weights[0] += bodyRem * (1 - t) * 0.45;
        } else if (hasSplitLegs && yn < skirtHemNorm - 0.01) {
          // Clearly separated legs below hip/skirt hem: weight front-plane legs to upper/lower legs,
          // while keeping rear tails (z < cz - 0.08*H) attached cleanly to hips!
          const legDepthMask = smoothstep(cz - 0.095 * H, cz - 0.055 * H, z);
          const hipBlend = smoothstep(skirtHemNorm - 0.06, skirtHemNorm, yn);
          const legWeight = bodyRem * legDepthMask * (1 - hipBlend * 0.55);
          weights[0] += bodyRem - legWeight;
          const kneeBlend = 1 - smoothstep(yKneeF - 0.035, yKneeF + 0.035, yn);
          const sideT = smoothstep(-0.015 * H, 0.015 * H, dxFromCenter); // 1 = left (+X), 0 = right (-X)
          weights[9] += legWeight * sideT * (1 - kneeBlend);
          weights[10] += legWeight * sideT * kneeBlend;
          weights[11] += legWeight * (1 - sideT) * (1 - kneeBlend);
          weights[12] += legWeight * (1 - sideT) * kneeBlend;
        } else {
          // Long skirt / dress / tails follow hips smoothly without tearing the hem
          weights[0] += bodyRem;
        }
      }

      // Pick top 4 bone influences & normalize strictly to 1.0
      const topIdx = [0, 0, 0, 0];
      const topVal = [0, 0, 0, 0];
      for (let b = 0; b < 13; b++) {
        const w = weights[b];
        if (w <= 1e-5) continue;
        let minSlot = 0;
        for (let s = 1; s < 4; s++) {
          if (topVal[s] < topVal[minSlot]) minSlot = s;
        }
        if (w > topVal[minSlot]) {
          topVal[minSlot] = w;
          topIdx[minSlot] = b;
        }
      }
      const sum = topVal[0] + topVal[1] + topVal[2] + topVal[3];
      const invSum = sum > 1e-6 ? 1 / sum : 1;
      const base = i * 4;
      for (let s = 0; s < 4; s++) {
        skinIndices[base + s] = topIdx[s];
        skinWeights[base + s] = sum > 1e-6 ? topVal[s] * invSum : s === 0 ? 1 : 0;
      }
    }

    bakedGeom.setAttribute(
      "skinIndex",
      new THREE.Uint16BufferAttribute(skinIndices, 4)
    );
    bakedGeom.setAttribute(
      "skinWeight",
      new THREE.Float32BufferAttribute(skinWeights, 4)
    );

    const skinned = new THREE.SkinnedMesh(bakedGeom, mesh.material);
    skinned.name = `${mesh.name || "figurine"}-rigged`;
    skinned.frustumCulled = false;

    const parent = mesh.parent;
    if (parent) {
      parent.remove(mesh);
    }
    mesh.geometry.dispose();
    glbRoot.add(skinned);
    glbRoot.updateMatrixWorld(true);
    skinned.bind(skeleton);
  }

  const restUpperLeftDir = new THREE.Vector3(elbowDx, elbowDy, 0).normalize();
  const restLowerLeftDir = new THREE.Vector3(
    handDx - elbowDx,
    handDy - elbowDy,
    0
  ).normalize();
  const restUpperRightDir = new THREE.Vector3(-elbowDx, elbowDy, 0).normalize();
  const restLowerRightDir = new THREE.Vector3(
    -(handDx - elbowDx),
    handDy - elbowDy,
    0
  ).normalize();

  return {
    bones: {
      hips,
      spine,
      chest,
      neck,
      head,
      leftUpperArm,
      leftLowerArm,
      rightUpperArm,
      rightLowerArm,
      leftUpperLeg,
      leftLowerLeg,
      rightUpperLeg,
      rightLowerLeg,
    },
    headWorldY: yHead,
    chestWorldY: yChest,
    profile,
    hasSplitLegs,
    skirtHemNorm,
    restUpperLeftDir,
    restLowerLeftDir,
    restUpperRightDir,
    restLowerRightDir,
  };
}
