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
  | "rightLowerArm";

export interface RiggedHumanoidHandle {
  bones: Record<RiggedBoneKey, THREE.Bone>;
  headWorldY: number;
  chestWorldY: number;
  profile: HumanoidRigProfile;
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
 * Converts a front-facing A-pose figurine GLB mesh (facing +Z, centered X/Z, feet at Y=0)
 * into a smoothly weighted THREE.SkinnedMesh with an articulated 9-bone humanoid skeleton
 * so full-body animations (wave, cheer, dance, bow, nod, shy, think, stretch, spin, gaze)
 * deform head, torso, and arms organically without tearing.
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
  const cz = center.z;

  // Anatomical proportions calibrated for our front-facing A-pose anime & Pop Mart chibi figurines
  const isChibi = profile === "chibi";
  const yHipsF = isChibi ? 0.4 : 0.44;
  const ySpineF = isChibi ? 0.49 : 0.54;
  const yChestF = isChibi ? 0.55 : 0.62;
  const yShoulderF = isChibi ? 0.6 : 0.695;
  const yNeckF = isChibi ? 0.645 : 0.742;
  const yHeadF = isChibi ? 0.68 : 0.775;

  const yHips = yMin + yHipsF * H;
  const ySpine = yMin + ySpineF * H;
  const yChest = yMin + yChestF * H;
  const yShoulder = yMin + yShoulderF * H;
  const yNeck = yMin + yNeckF * H;
  const yHead = yMin + yHeadF * H;

  // Measure actual lateral arm reach in the arm/hand height band so compact A-poses
  // (e.g. dresses with ruffled sleeves or tall hats) align bones dead-center through the sleeves & hands
  let maxArmReachX = 0;
  for (const { geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    for (let i = 0; i < pos.count; i++) {
      tmpV.fromBufferAttribute(pos, i);
      const yn = (tmpV.y - yMin) / H;
      if (yn >= yHipsF - 0.08 && yn <= yShoulderF - 0.06 && tmpV.z > cz - 0.11 * H) {
        const dx = Math.abs(tmpV.x - cx);
        if (dx > maxArmReachX) maxArmReachX = dx;
      }
    }
  }
  const maxArmReachNorm = maxArmReachX / H;
  const shoulderX = (isChibi ? 0.095 : 0.102) * H;
  const defaultHandDx = (isChibi ? 0.22 : 0.25) * H;
  const fittedHandDx =
    maxArmReachNorm > 0.14
      ? Math.max(
          0.055 * H,
          Math.min(defaultHandDx, maxArmReachX - shoulderX - 0.008 * H)
        )
      : defaultHandDx;
  const elbowDx = fittedHandDx * 0.42;
  const elbowDy = (isChibi ? -0.092 : -0.098) * H;
  const handDx = fittedHandDx;
  const handDy = (isChibi ? -0.24 : -0.26) * H;
  const hipWallNorm = Math.min(
    isChibi ? 0.112 : 0.138,
    maxArmReachNorm > 0.14 ? Math.max(0.108, maxArmReachNorm * 0.65) : 0.138
  );

  // Bone indices:
  // 0: hips, 1: spine, 2: chest, 3: neck, 4: head,
  // 5: leftUpperArm (+X), 6: leftLowerArm, 7: rightUpperArm (-X), 8: rightLowerArm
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
  ];

  // Attach root bone to glbRoot so bone local coordinates match baked geometry local coordinates 1:1
  glbRoot.add(hips);
  glbRoot.updateMatrixWorld(true);

  const skeleton = new THREE.Skeleton(boneList);
  const vLocal = new THREE.Vector3();

  const armRadius = (isChibi ? 0.046 : 0.052) * H;
  const armFadeOuter = (isChibi ? 0.068 : 0.076) * H;

  for (const { mesh, geom: bakedGeom } of bakedEntries) {
    const pos = bakedGeom.getAttribute("position");
    const count = pos.count;

    const skinIndices = new Uint16Array(count * 4);
    const skinWeights = new Float32Array(count * 4);
    const weights = new Float32Array(9);

    for (let i = 0; i < count; i++) {
      vLocal.fromBufferAttribute(pos, i);
      const x = vLocal.x;
      const y = vLocal.y;
      const z = vLocal.z;
      const yn = (y - yMin) / H;

      weights.fill(0);

      // 1. Check Left Arm (+X) and Right Arm (-X) strictly outside torso/jacket wall
      let armTotal = 0;
      const dxFromCenter = x - cx;
      const absDx = Math.abs(dxFromCenter);
      const torsoT = clamp01((yn - yHipsF) / Math.max(0.05, yShoulderF - yHipsF));
      // Wider torso/jacket exclusion at hip/hem, tapering cleanly up to shoulder socket
      const torsoWall =
        (hipWallNorm * (1 - torsoT) + (isChibi ? 0.088 : 0.098) * torsoT) * H;

      if (
        yn >= yHipsF - 0.095 &&
        yn <= yShoulderF + 0.05 &&
        absDx > torsoWall - 0.015 * H
      ) {
        const isLeft = dxFromCenter > 0;
        const sign = isLeft ? 1 : -1;
        const sx = cx + sign * shoulderX;
        const sy = yShoulder;
        const hx = sx + sign * handDx;
        const hy = sy + handDy;
        const seg = pointToSegment2D(x, y, sx, sy, hx, hy);

        // Keep back hair locks & lower animal tails cleanly out of arm weights
        const depthOk = z > cz - 0.11 * H;
        // Everything well outside torsoWall in the arm/hand height band is strictly sleeve/hand
        // (extends down to yHipsF - 0.095 to cover fingertips even on tall-hat figurines)
        const clearlyLateral =
          absDx > torsoWall + 0.022 * H && yn >= yHipsF - 0.095;
        if (depthOk && (clearlyLateral || (seg.rawT > 0.0 && seg.dist < armFadeOuter * 1.4))) {
          const wallMask = smoothstep(torsoWall - 0.012 * H, torsoWall + 0.02 * H, absDx);
          const alongMask = clearlyLateral ? 1.0 : smoothstep(0.0, 0.22, seg.rawT);
          const radialMask = clearlyLateral
            ? 1.0
            : 1 - smoothstep(armRadius * 0.85, armFadeOuter * 1.4, seg.dist);
          armTotal = clamp01(wallMask * alongMask * radialMask);
          const elbowBlend = smoothstep(0.28, 0.52, seg.t);
          if (isLeft) {
            weights[5] = armTotal * (1 - elbowBlend);
            weights[6] = armTotal * elbowBlend;
          } else {
            weights[7] = armTotal * (1 - elbowBlend);
            weights[8] = armTotal * elbowBlend;
          }
        }
      }

      // 2. Remaining weight goes to torso/neck/head chain
      const bodyRem = Math.max(0, 1 - armTotal);
      if (bodyRem > 1e-5) {
        if (yn >= yNeckF + 0.03) {
          weights[4] += bodyRem; // head
        } else if (yn >= yNeckF - 0.03) {
          const t = smoothstep(yNeckF - 0.03, yNeckF + 0.03, yn);
          weights[4] += bodyRem * t;
          weights[3] += bodyRem * (1 - t) * 0.55;
          weights[2] += bodyRem * (1 - t) * 0.45;
        } else if (yn >= yChestF - 0.04) {
          const t = smoothstep(yChestF - 0.04, yNeckF - 0.03, yn);
          // Back long hair below neck blends subtly with head so hair moves naturally
          const isBackHair = !isChibi && z < cz - 0.055 * H && Math.abs(dxFromCenter) < 0.17 * H;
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
        } else {
          // Legs & lower tails follow hips cleanly
          weights[0] += bodyRem;
        }
      }

      // Pick top 4 bone influences & normalize strictly to 1.0
      const topIdx = [0, 0, 0, 0];
      const topVal = [0, 0, 0, 0];
      for (let b = 0; b < 9; b++) {
        const w = weights[b];
        if (w <= 1e-5) continue;
        // Find smallest slot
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
    },
    headWorldY: yHead,
    chestWorldY: yChest,
    profile,
  };
}
