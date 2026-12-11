import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import type { ThreeAvatarAccessory } from "./ThreeAvatarRenderer";

export type Pet3DAnimalBreedId =
  | "pet3d:dog-golden"
  | "pet3d:dog-labrador"
  | "pet3d:dog-shiba"
  | "pet3d:dog-corgi"
  | "pet3d:cat-duo"
  | "pet3d:cat-abyssinian"
  | "pet3d:cat-bsh-cream"
  | "pet3d:cat-calico"
  | "pet3d:cat-ragdoll";

export interface ThreePetAnimalRendererProps {
  breedId: Pet3DAnimalBreedId;
  size: number;
  emotion?: string;
  pose?: string;
  accessory?: ThreeAvatarAccessory;
  eyeOffset?: { x: number; y: number };
  animate?: boolean;
  onError?: () => void;
}

type SingleAnimalBreedKey = Exclude<Pet3DAnimalBreedId, "pet3d:cat-duo">;

interface AnimalSpec {
  kind: "dog" | "cat";
  coatColor: number;
  secondaryCoatColor: number;
  bellyColor: number;
  muzzleColor: number;
  pawColor: number;
  earOuterColor: number;
  earOuterRightColor?: number;
  earInnerColor: number;
  noseColor: number;
  eyeIrisColor: number;
  eyePupilColor: number;
  blushColor: number;
  earStyle: "floppy" | "perky" | "radar" | "cupped" | "small";
  tailStyle: "feathered" | "otter" | "donut" | "nub" | "slender" | "plush";
  tailTipColor?: number;
  headScale: [number, number, number];
  bodyScale: [number, number, number];
  pawHeight: number;
  hasFluffyRuff?: boolean;
  hasChubbyCheeks?: boolean;
  hasUrajiro?: boolean;
  hasEyebrowDots?: boolean;
  hasForeheadBlaze?: boolean;
  hasDorsalStripe?: boolean;
  dorsalColor?: number;
  hasCalicoPatches?: boolean;
  hasRagdollMask?: boolean;
  hasWhiskers?: boolean;
  eyeScale?: number;
  catSlitPupil?: boolean;
}

const ANIMAL_SPECS: Record<SingleAnimalBreedKey, AnimalSpec> = {
  "pet3d:dog-golden": {
    kind: "dog",
    coatColor: 0xe3a84e,
    secondaryCoatColor: 0xd19036,
    bellyColor: 0xf9ebd0,
    muzzleColor: 0xf5dfb8,
    pawColor: 0xf2d9ae,
    earOuterColor: 0xc98632,
    earInnerColor: 0xe9b68b,
    noseColor: 0x2b1d17,
    eyeIrisColor: 0x4b2a16,
    eyePupilColor: 0x160e0a,
    blushColor: 0xf58e82,
    earStyle: "floppy",
    tailStyle: "feathered",
    tailTipColor: 0xf9ebd0,
    headScale: [1.04, 0.96, 1.0],
    bodyScale: [1.0, 1.02, 0.96],
    pawHeight: 0.24,
    hasFluffyRuff: true,
    eyeScale: 1.0,
  },
  "pet3d:dog-labrador": {
    kind: "dog",
    coatColor: 0xefe0bf,
    secondaryCoatColor: 0xdec89c,
    bellyColor: 0xfbf4e4,
    muzzleColor: 0xf6ebd4,
    pawColor: 0xf5e8cc,
    earOuterColor: 0xd2b583,
    earInnerColor: 0xe6c8a2,
    noseColor: 0x251a15,
    eyeIrisColor: 0x4a2d19,
    eyePupilColor: 0x140d09,
    blushColor: 0xf2968c,
    earStyle: "floppy",
    tailStyle: "otter",
    tailTipColor: 0xe3cda2,
    headScale: [1.06, 0.94, 1.02],
    bodyScale: [1.04, 1.0, 1.0],
    pawHeight: 0.24,
    hasFluffyRuff: false,
    eyeScale: 1.02,
  },
  "pet3d:dog-shiba": {
    kind: "dog",
    coatColor: 0xd87638,
    secondaryCoatColor: 0xc26126,
    bellyColor: 0xfff5e3,
    muzzleColor: 0xfff5e3,
    pawColor: 0xfff5e3,
    earOuterColor: 0xd06d31,
    earInnerColor: 0xfae6cf,
    noseColor: 0x241914,
    eyeIrisColor: 0x3a2114,
    eyePupilColor: 0x140c08,
    blushColor: 0xf78b7e,
    earStyle: "perky",
    tailStyle: "donut",
    tailTipColor: 0xfff5e3,
    headScale: [1.08, 0.94, 0.96],
    bodyScale: [0.98, 1.0, 0.94],
    pawHeight: 0.24,
    hasUrajiro: true,
    hasEyebrowDots: true,
    hasChubbyCheeks: true,
    eyeScale: 0.95,
  },
  "pet3d:dog-corgi": {
    kind: "dog",
    coatColor: 0xe49248,
    secondaryCoatColor: 0xd17c34,
    bellyColor: 0xfffbf2,
    muzzleColor: 0xfffbf2,
    pawColor: 0xfffbf2,
    earOuterColor: 0xdc853c,
    earInnerColor: 0xf6c2b2,
    noseColor: 0x251a15,
    eyeIrisColor: 0x452715,
    eyePupilColor: 0x150d09,
    blushColor: 0xf78d84,
    earStyle: "radar",
    tailStyle: "nub",
    tailTipColor: 0xfffbf2,
    headScale: [1.06, 0.92, 0.96],
    bodyScale: [1.08, 0.88, 1.02],
    pawHeight: 0.14,
    hasFluffyRuff: true,
    hasForeheadBlaze: true,
    hasChubbyCheeks: true,
    eyeScale: 1.02,
  },
  "pet3d:cat-abyssinian": {
    kind: "cat",
    coatColor: 0xb95f36,
    secondaryCoatColor: 0xa44d28,
    bellyColor: 0xe4aa82,
    muzzleColor: 0xf5dfc4,
    pawColor: 0xc97349,
    earOuterColor: 0x9c4623,
    earInnerColor: 0xeaa98c,
    noseColor: 0x8c4230,
    eyeIrisColor: 0xe5a428,
    eyePupilColor: 0x1a140d,
    blushColor: 0xf28d82,
    earStyle: "cupped",
    tailStyle: "slender",
    tailTipColor: 0x4f2515,
    headScale: [0.96, 0.92, 0.94],
    bodyScale: [0.84, 1.08, 0.86],
    pawHeight: 0.26,
    hasDorsalStripe: true,
    dorsalColor: 0x562918,
    hasWhiskers: true,
    eyeScale: 1.06,
    catSlitPupil: true,
  },
  "pet3d:cat-bsh-cream": {
    kind: "cat",
    coatColor: 0xf2d7b2,
    secondaryCoatColor: 0xe6c496,
    bellyColor: 0xfffbf4,
    muzzleColor: 0xfffbf4,
    pawColor: 0xfffbf4,
    earOuterColor: 0xe5c396,
    earInnerColor: 0xf6c9be,
    noseColor: 0xd87f6c,
    eyeIrisColor: 0xde8b26,
    eyePupilColor: 0x1a120c,
    blushColor: 0xf79694,
    earStyle: "small",
    tailStyle: "plush",
    tailTipColor: 0xedd0a6,
    headScale: [1.12, 0.94, 1.02],
    bodyScale: [1.08, 0.96, 1.04],
    pawHeight: 0.2,
    hasChubbyCheeks: true,
    hasWhiskers: true,
    eyeScale: 1.15,
    catSlitPupil: false,
  },
  "pet3d:cat-calico": {
    kind: "cat",
    coatColor: 0xfff7ec,
    secondaryCoatColor: 0xf4e8d8,
    bellyColor: 0xfffcf6,
    muzzleColor: 0xfffaf2,
    pawColor: 0xfffaf2,
    earOuterColor: 0x3d414c,
    earOuterRightColor: 0xde7a3e,
    earInnerColor: 0xf7b6b2,
    noseColor: 0xe48d8c,
    eyeIrisColor: 0x8fb04e,
    eyePupilColor: 0x171a12,
    blushColor: 0xf79496,
    earStyle: "perky",
    tailStyle: "plush",
    tailTipColor: 0x3d414c,
    headScale: [1.04, 0.93, 0.98],
    bodyScale: [0.98, 0.98, 0.96],
    pawHeight: 0.22,
    hasCalicoPatches: true,
    hasChubbyCheeks: true,
    hasWhiskers: true,
    eyeScale: 1.08,
    catSlitPupil: false,
  },
  "pet3d:cat-ragdoll": {
    kind: "cat",
    coatColor: 0xfaf6f0,
    secondaryCoatColor: 0xefe7dc,
    bellyColor: 0xffffff,
    muzzleColor: 0xfcf9f4,
    pawColor: 0x7b6154,
    earOuterColor: 0x6b5044,
    earInnerColor: 0xe6c7be,
    noseColor: 0xd68c88,
    eyeIrisColor: 0x4592ea,
    eyePupilColor: 0x102342,
    blushColor: 0xf796a0,
    earStyle: "perky",
    tailStyle: "feathered",
    tailTipColor: 0x6b5044,
    headScale: [1.05, 0.94, 0.98],
    bodyScale: [1.02, 1.0, 0.98],
    pawHeight: 0.22,
    hasFluffyRuff: true,
    hasRagdollMask: true,
    hasChubbyCheeks: true,
    hasWhiskers: true,
    eyeScale: 1.12,
    catSlitPupil: false,
  },
};

interface AnimalRig {
  root: THREE.Group;
  bodyGroup: THREE.Group;
  headGroup: THREE.Group;
  leftEarPivot: THREE.Group;
  rightEarPivot: THREE.Group;
  tailPivot: THREE.Group;
  tailTipPivot: THREE.Group | null;
  eyelids: THREE.Mesh[];
  eyePupils: THREE.Group[];
  blushMaterial: THREE.MeshStandardMaterial;
  tongueMesh: THREE.Mesh | null;
  accessoryAnchor: THREE.Group;
  baseRootY: number;
  baseHeadY: number;
  baseHeadRotY: number;
  baseLeftEarRot: THREE.Euler;
  baseRightEarRot: THREE.Euler;
  baseTailRot: THREE.Euler;
  kind: "dog" | "cat";
  earStyle: AnimalSpec["earStyle"];
  tailStyle: AnimalSpec["tailStyle"];
  nextBlinkIn: number;
  blinkProgress: number;
  blinkWeight: number;
  nextEarTwitchIn: number;
  earTwitchProgress: number;
  earTwitchSide: -1 | 1;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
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

function makeFurMat(color: number, roughness = 0.72): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color,
    roughness,
    metalness: 0.03,
  });
}

function buildAnimal3DAccessory(
  accessory: ThreeAvatarAccessory,
  earStyle: AnimalSpec["earStyle"]
): THREE.Group | null {
  if (!accessory || accessory === "none") return null;

  const group = new THREE.Group();
  group.name = `pet3d-acc-${accessory}`;

  if (accessory === "crown") {
    const goldMat = new THREE.MeshStandardMaterial({
      color: 0xf4c45a,
      metalness: 0.65,
      roughness: 0.25,
      emissive: 0x4a2c08,
      emissiveIntensity: 0.22,
    });
    const pearlMat = new THREE.MeshStandardMaterial({
      color: 0xfff8e2,
      metalness: 0.15,
      roughness: 0.2,
      emissive: 0xffe49e,
      emissiveIntensity: 0.35,
    });
    const gemMat = new THREE.MeshStandardMaterial({
      color: 0xd96846,
      metalness: 0.25,
      roughness: 0.15,
      emissive: 0xb8381d,
      emissiveIntensity: 0.4,
    });

    const crownGroup = new THREE.Group();
    crownGroup.position.set(0, 0.34, 0.035);
    crownGroup.rotation.set(-0.08, 0, -0.06);

    const band = new THREE.Mesh(
      new THREE.CylinderGeometry(0.115, 0.1, 0.05, 24),
      goldMat
    );
    crownGroup.add(band);

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(0.104, 0.011, 10, 28),
      goldMat
    );
    rim.rotation.x = Math.PI / 2;
    rim.position.y = -0.022;
    crownGroup.add(rim);

    const spikeCount = 5;
    for (let i = 0; i < spikeCount; i++) {
      const angle = (i / spikeCount) * Math.PI * 2 - Math.PI / 2;
      const isFront = i === 0;
      const radius = 0.106;
      const h = isFront ? 0.088 : 0.068;
      const spike = new THREE.Mesh(
        new THREE.ConeGeometry(isFront ? 0.03 : 0.023, h, 4),
        goldMat
      );
      spike.position.set(
        Math.cos(angle) * radius,
        0.02 + h * 0.44,
        Math.sin(angle) * radius * -1
      );
      crownGroup.add(spike);

      const pearl = new THREE.Mesh(
        new THREE.SphereGeometry(isFront ? 0.016 : 0.0125, 12, 12),
        pearlMat
      );
      pearl.position.set(
        Math.cos(angle) * radius,
        0.02 + h * 0.94,
        Math.sin(angle) * radius * -1
      );
      crownGroup.add(pearl);
    }

    const centerGem = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.022, 0),
      gemMat
    );
    centerGem.position.set(0, 0.004, 0.115);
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
      emissiveIntensity: 0.38,
    });
    const glintMat = new THREE.MeshBasicMaterial({
      color: 0x9cf0ff,
      transparent: true,
      opacity: 0.88,
    });

    const gogGroup = new THREE.Group();
    gogGroup.position.set(0, 0.2, 0.02);
    gogGroup.rotation.x = -0.24;

    const strap = new THREE.Mesh(
      new THREE.TorusGeometry(0.32, 0.022, 10, 36),
      strapMat
    );
    strap.rotation.x = Math.PI / 2;
    strap.scale.set(1.02, 1.0, 1.0);
    gogGroup.add(strap);

    for (const side of [-1, 1]) {
      const eyePod = new THREE.Group();
      eyePod.position.set(side * 0.108, 0.01, 0.305);
      eyePod.rotation.y = side * 0.24;

      const rim = new THREE.Mesh(
        new THREE.TorusGeometry(0.072, 0.015, 12, 24),
        brassMat
      );
      eyePod.add(rim);

      const casing = new THREE.Mesh(
        new THREE.CylinderGeometry(0.072, 0.072, 0.04, 24, 1, true),
        brassMat
      );
      casing.rotation.x = Math.PI / 2;
      casing.position.z = -0.015;
      eyePod.add(casing);

      const lens = new THREE.Mesh(
        new THREE.CircleGeometry(0.065, 24),
        lensMat
      );
      lens.position.z = 0.005;
      eyePod.add(lens);

      const glint = new THREE.Mesh(
        new THREE.BoxGeometry(0.038, 0.011, 0.004),
        glintMat
      );
      glint.position.set(-0.018, 0.022, 0.011);
      glint.rotation.z = 0.55;
      eyePod.add(glint);

      gogGroup.add(eyePod);
    }

    const bridge = new THREE.Mesh(
      new THREE.BoxGeometry(0.065, 0.022, 0.02),
      brassMat
    );
    bridge.position.set(0, 0.01, 0.32);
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
    const highEars = earStyle === "radar" || earStyle === "cupped";
    beretGroup.position.set(-0.04, highEars ? 0.34 : 0.32, 0.01);
    beretGroup.rotation.set(-0.12, 0.05, 0.24);

    const crownDome = new THREE.Mesh(
      new THREE.SphereGeometry(0.24, 28, 18),
      beretMat
    );
    crownDome.scale.set(1.08, 0.42, 1.05);
    crownDome.position.y = 0.035;
    beretGroup.add(crownDome);

    const brim = new THREE.Mesh(
      new THREE.TorusGeometry(0.175, 0.024, 10, 28),
      brimMat
    );
    brim.rotation.x = Math.PI / 2;
    brim.position.y = -0.014;
    beretGroup.add(brim);

    const stem = new THREE.Mesh(
      new THREE.CylinderGeometry(0.01, 0.013, 0.056, 8),
      brimMat
    );
    stem.position.set(0.012, 0.145, -0.008);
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
      opacity: 0.3,
      side: THREE.DoubleSide,
    });

    const monoGroup = new THREE.Group();
    monoGroup.position.set(0.142, 0.04, 0.355);
    monoGroup.rotation.y = 0.26;

    const rim = new THREE.Mesh(
      new THREE.TorusGeometry(0.078, 0.01, 12, 28),
      goldMat
    );
    monoGroup.add(rim);

    const lens = new THREE.Mesh(new THREE.CircleGeometry(0.072, 24), glassMat);
    monoGroup.add(lens);

    for (let i = 0; i < 7; i++) {
      const t = i / 6;
      const bead = new THREE.Mesh(
        new THREE.SphereGeometry(0.0085, 8, 8),
        goldMat
      );
      bead.position.set(
        0.08 + Math.sin(t * 1.4) * 0.036,
        -0.012 - t * 0.2,
        -t * 0.045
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
    hpGroup.position.set(0, 0.02, 0.01);

    const headband = new THREE.Mesh(
      new THREE.TorusGeometry(0.365, 0.026, 12, 36, Math.PI),
      bandMat
    );
    hpGroup.add(headband);

    const trimArc = new THREE.Mesh(
      new THREE.TorusGeometry(0.382, 0.009, 8, 36, Math.PI * 0.92),
      goldTrimMat
    );
    trimArc.rotation.z = Math.PI * 0.04;
    hpGroup.add(trimArc);

    for (const side of [-1, 1]) {
      const cup = new THREE.Group();
      cup.position.set(side * 0.365, -0.018, 0.015);

      const shell = new THREE.Mesh(
        new THREE.CylinderGeometry(0.095, 0.105, 0.068, 24),
        bandMat
      );
      shell.rotation.z = side * (Math.PI / 2);
      shell.position.x = side * 0.018;
      cup.add(shell);

      const pad = new THREE.Mesh(
        new THREE.TorusGeometry(0.092, 0.026, 10, 24),
        cushionMat
      );
      pad.rotation.y = Math.PI / 2;
      pad.position.x = -side * 0.016;
      cup.add(pad);

      const ring = new THREE.Mesh(
        new THREE.TorusGeometry(0.072, 0.009, 8, 24),
        goldTrimMat
      );
      ring.rotation.y = Math.PI / 2;
      ring.position.x = side * 0.054;
      cup.add(ring);

      const led = new THREE.Mesh(
        new THREE.SphereGeometry(0.016, 10, 10),
        ledMat
      );
      led.position.x = side * 0.056;
      cup.add(led);

      hpGroup.add(cup);
    }

    group.add(hpGroup);
    return group;
  }

  return null;
}

function buildAnimalRig(
  spec: AnimalSpec,
  options?: {
    offsetX?: number;
    offsetY?: number;
    offsetZ?: number;
    baseRotY?: number;
    scale?: number;
    blinkPhase?: number;
    tailSideBias?: number;
  }
): AnimalRig {
  const root = new THREE.Group();
  const baseRootY = options?.offsetY ?? 0;
  root.position.set(options?.offsetX ?? 0, baseRootY, options?.offsetZ ?? 0);
  if (options?.scale) {
    root.scale.setScalar(options.scale);
  }
  const baseHeadRotY = options?.baseRotY ?? 0;
  root.rotation.y = baseHeadRotY;

  const coatMat = makeFurMat(spec.coatColor, 0.72);
  const secondaryCoatMat = makeFurMat(spec.secondaryCoatColor, 0.74);
  const bellyMat = makeFurMat(spec.bellyColor, 0.76);
  const muzzleMat = makeFurMat(spec.muzzleColor, 0.74);
  const pawMat = makeFurMat(spec.pawColor, 0.74);
  const earLeftMat = makeFurMat(spec.earOuterColor, 0.7);
  const earRightMat = makeFurMat(
    spec.earOuterRightColor ?? spec.earOuterColor,
    0.7
  );
  const earInnerMat = makeFurMat(spec.earInnerColor, 0.78);
  const noseMat = new THREE.MeshStandardMaterial({
    color: spec.noseColor,
    roughness: 0.22,
    metalness: 0.08,
  });
  const irisMat = new THREE.MeshStandardMaterial({
    color: spec.eyeIrisColor,
    roughness: 0.14,
    metalness: 0.05,
  });
  const pupilMat = new THREE.MeshStandardMaterial({
    color: spec.eyePupilColor,
    roughness: 0.08,
    metalness: 0.1,
  });
  const catchlightMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const mouthMat = new THREE.MeshStandardMaterial({
    color: 0x3b241d,
    roughness: 0.55,
    metalness: 0.02,
  });
  const blushMat = new THREE.MeshStandardMaterial({
    color: spec.blushColor,
    roughness: 0.85,
    metalness: 0,
    transparent: true,
    opacity: 0.22,
  });

  // ---- BODY GROUP ----
  const bodyGroup = new THREE.Group();
  root.add(bodyGroup);

  const [bx, by, bz] = spec.bodyScale;
  const torso = new THREE.Mesh(
    new THREE.SphereGeometry(0.3, 28, 22),
    coatMat
  );
  torso.scale.set(0.95 * bx, 1.12 * by, 0.92 * bz);
  torso.position.set(0, -0.14, -0.02);
  bodyGroup.add(torso);

  // Soft cream/white chest & belly patch
  const belly = new THREE.Mesh(
    new THREE.SphereGeometry(0.23, 24, 18),
    bellyMat
  );
  belly.scale.set(0.84 * bx, 1.0 * by, 0.65 * bz);
  belly.position.set(0, -0.15, 0.14 * bz);
  bodyGroup.add(belly);

  // Fluffy chest ruff (Golden Retriever, Corgi, Ragdoll)
  if (spec.hasFluffyRuff) {
    const ruffMat = bellyMat;
    const ruffCoords: [number, number, number, number][] = [
      [0, 0.05, 0.2, 0.135],
      [-0.11, 0.06, 0.16, 0.11],
      [0.11, 0.06, 0.16, 0.11],
      [0, -0.03, 0.22, 0.12],
    ];
    for (const [rx, ry, rz, rad] of ruffCoords) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(rad, 16, 14), ruffMat);
      puff.scale.set(1.08, 0.86, 0.82);
      puff.position.set(rx, ry, rz);
      bodyGroup.add(puff);
    }
  }

  // Dorsal stripe (Abyssinian)
  if (spec.hasDorsalStripe && spec.dorsalColor !== undefined) {
    const dorsalMat = makeFurMat(spec.dorsalColor, 0.72);
    const spinePatch = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.065, 0.34, 8, 14),
      dorsalMat
    );
    spinePatch.position.set(0, -0.12, -0.22 * bz);
    spinePatch.rotation.x = 0.2;
    bodyGroup.add(spinePatch);
  }

  // Calico body patches
  if (spec.hasCalicoPatches) {
    const orangePatchMat = makeFurMat(0xde7a3e, 0.74);
    const slatePatchMat = makeFurMat(0x3d414c, 0.74);
    const leftSaddle = new THREE.Mesh(
      new THREE.SphereGeometry(0.16, 18, 14),
      orangePatchMat
    );
    leftSaddle.scale.set(0.85, 1.0, 0.9);
    leftSaddle.position.set(-0.15, -0.14, -0.06);
    bodyGroup.add(leftSaddle);

    const rightHip = new THREE.Mesh(
      new THREE.SphereGeometry(0.155, 18, 14),
      slatePatchMat
    );
    rightHip.scale.set(0.82, 0.95, 0.9);
    rightHip.position.set(0.16, -0.22, -0.08);
    bodyGroup.add(rightHip);
  }

  // Seated front legs & cute paws
  const pawY = -0.44 + (0.24 - spec.pawHeight) * 0.25;
  for (const side of [-1, 1]) {
    const leg = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.068, Math.max(0.06, spec.pawHeight - 0.08), 8, 14),
      spec.hasUrajiro || spec.kind === "cat" ? coatMat : coatMat
    );
    leg.position.set(side * 0.135 * bx, -0.32, 0.14 * bz);
    leg.rotation.x = -0.1;
    bodyGroup.add(leg);

    const paw = new THREE.Mesh(
      new THREE.SphereGeometry(0.078, 16, 12),
      pawMat
    );
    paw.scale.set(0.95, 0.62, 1.18);
    paw.position.set(side * 0.14 * bx, pawY, 0.19 * bz);
    bodyGroup.add(paw);

    // Tucked seated haunches on sides
    const haunch = new THREE.Mesh(
      new THREE.SphereGeometry(0.145, 16, 14),
      secondaryCoatMat
    );
    haunch.scale.set(0.76, 0.88, 1.02);
    haunch.position.set(side * 0.21 * bx, -0.31, -0.05);
    bodyGroup.add(haunch);

    const backPaw = new THREE.Mesh(
      new THREE.SphereGeometry(0.072, 14, 12),
      pawMat
    );
    backPaw.scale.set(0.92, 0.56, 1.2);
    backPaw.position.set(side * 0.22 * bx, pawY - 0.005, 0.07);
    bodyGroup.add(backPaw);
  }

  // ---- TAIL PIVOT ----
  const tailPivot = new THREE.Group();
  const tailBias = options?.tailSideBias ?? 1;
  tailPivot.position.set(
    spec.tailStyle === "donut" || spec.tailStyle === "nub" ? 0 : tailBias * 0.05,
    -0.3,
    -0.24 * bz
  );
  if (spec.tailStyle !== "donut" && spec.tailStyle !== "nub") {
    tailPivot.rotation.z = tailBias * -0.42;
    tailPivot.rotation.y = tailBias * 0.32;
  }
  bodyGroup.add(tailPivot);

  let tailTipPivot: THREE.Group | null = null;
  const tailTipMat = makeFurMat(spec.tailTipColor ?? spec.coatColor, 0.74);

  if (spec.tailStyle === "donut") {
    // Shiba signature curled cinnamon donut tail
    const donut = new THREE.Mesh(
      new THREE.TorusGeometry(0.115, 0.056, 14, 24, Math.PI * 1.65),
      coatMat
    );
    donut.position.set(0, 0.16, -0.04);
    donut.rotation.set(0.12, Math.PI / 2, -0.35);
    tailPivot.add(donut);

    const donutTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.058, 14, 12),
      tailTipMat
    );
    donutTip.position.set(0, 0.26, 0.01);
    tailPivot.add(donutTip);
  } else if (spec.tailStyle === "nub") {
    // Corgi fluffy happy nub
    const nub = new THREE.Mesh(
      new THREE.SphereGeometry(0.078, 14, 12),
      coatMat
    );
    nub.scale.set(0.95, 0.9, 1.12);
    nub.position.set(0, 0.04, -0.05);
    tailPivot.add(nub);

    const nubTip = new THREE.Mesh(
      new THREE.SphereGeometry(0.052, 12, 10),
      tailTipMat
    );
    nubTip.position.set(0, 0.06, -0.09);
    tailPivot.add(nubTip);
  } else if (spec.tailStyle === "otter") {
    // Labrador sturdy otter tail
    const baseSeg = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.058, 0.22, 8, 14),
      coatMat
    );
    baseSeg.position.set(0, 0.11, -0.09);
    baseSeg.rotation.x = -0.68;
    tailPivot.add(baseSeg);

    tailTipPivot = new THREE.Group();
    tailTipPivot.position.set(0, 0.2, -0.18);
    tailPivot.add(tailTipPivot);

    const tipSeg = new THREE.Mesh(
      new THREE.ConeGeometry(0.056, 0.18, 14),
      tailTipMat
    );
    tipSeg.position.set(0, 0.07, -0.04);
    tipSeg.rotation.x = -0.45;
    tailTipPivot.add(tipSeg);
  } else if (spec.tailStyle === "feathered") {
    // Golden Retriever / Ragdoll plush feathered tail
    const baseSeg = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.062, 0.22, 10, 14),
      coatMat
    );
    baseSeg.position.set(0, 0.12, -0.08);
    baseSeg.rotation.x = -0.58;
    tailPivot.add(baseSeg);

    tailTipPivot = new THREE.Group();
    tailTipPivot.position.set(0, 0.24, -0.15);
    tailPivot.add(tailTipPivot);

    const plume1 = new THREE.Mesh(
      new THREE.SphereGeometry(0.082, 14, 12),
      tailTipMat
    );
    plume1.scale.set(0.85, 1.25, 0.9);
    plume1.position.set(0, 0.08, -0.02);
    plume1.rotation.x = -0.2;
    tailTipPivot.add(plume1);

    const plume2 = new THREE.Mesh(
      new THREE.SphereGeometry(0.064, 12, 10),
      tailTipMat
    );
    plume2.position.set(0, 0.17, 0.01);
    tailTipPivot.add(plume2);
  } else if (spec.tailStyle === "slender") {
    // Abyssinian graceful slender S-curve tail
    const seg1 = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.036, 0.24, 8, 12),
      coatMat
    );
    seg1.position.set(0, 0.11, -0.09);
    seg1.rotation.x = -0.65;
    tailPivot.add(seg1);

    tailTipPivot = new THREE.Group();
    tailTipPivot.position.set(0, 0.22, -0.17);
    tailPivot.add(tailTipPivot);

    const seg2 = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.032, 0.2, 8, 12),
      coatMat
    );
    seg2.position.set(0, 0.11, 0.0);
    seg2.rotation.x = 0.12;
    tailTipPivot.add(seg2);

    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.035, 10, 10),
      tailTipMat
    );
    tip.position.set(0, 0.22, 0.02);
    tailTipPivot.add(tip);
  } else {
    // Plush thick cat tail (BSH Cream / Calico)
    const seg1 = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.058, 0.22, 10, 14),
      coatMat
    );
    seg1.position.set(0, 0.1, -0.09);
    seg1.rotation.x = -0.7;
    tailPivot.add(seg1);

    tailTipPivot = new THREE.Group();
    tailTipPivot.position.set(0, 0.2, -0.17);
    tailPivot.add(tailTipPivot);

    const midMat = spec.hasCalicoPatches ? makeFurMat(0xde7a3e, 0.74) : coatMat;
    const seg2 = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.056, 0.18, 10, 14),
      midMat
    );
    seg2.position.set(0, 0.1, 0.01);
    seg2.rotation.x = 0.1;
    tailTipPivot.add(seg2);

    const tip = new THREE.Mesh(
      new THREE.SphereGeometry(0.058, 12, 12),
      tailTipMat
    );
    tip.position.set(0, 0.2, 0.03);
    tailTipPivot.add(tip);
  }
  const baseTailRot = tailPivot.rotation.clone();

  // ---- HEAD GROUP ----
  const headGroup = new THREE.Group();
  const baseHeadY = spec.kind === "cat" && spec.earStyle === "cupped" ? 0.36 : 0.32;
  headGroup.position.set(0, baseHeadY, 0.03);
  root.add(headGroup);

  const [hx, hy, hz] = spec.headScale;
  const cranium = new THREE.Mesh(
    new THREE.SphereGeometry(0.34, 32, 24),
    coatMat
  );
  cranium.scale.set(hx, hy, hz);
  headGroup.add(cranium);

  // Chubby cheeks (Shiba, Corgi, BSH, Calico, Ragdoll)
  if (spec.hasChubbyCheeks) {
    const cheekMat =
      spec.hasUrajiro || spec.muzzleColor !== spec.coatColor
        ? muzzleMat
        : coatMat;
    for (const side of [-1, 1]) {
      const cheek = new THREE.Mesh(
        new THREE.SphereGeometry(0.145, 18, 14),
        cheekMat
      );
      cheek.scale.set(1.12, 0.85, 0.85);
      cheek.position.set(side * 0.205 * hx, -0.095, 0.16 * hz);
      headGroup.add(cheek);
    }
  }

  // Forehead blaze (Corgi)
  if (spec.hasForeheadBlaze) {
    const blaze = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.048, 0.18, 8, 12),
      muzzleMat
    );
    blaze.scale.set(1.0, 1.0, 0.45);
    blaze.position.set(0, 0.11, 0.315 * hz);
    blaze.rotation.x = -0.32;
    headGroup.add(blaze);
  }

  // Shiba eyebrow dots (maeyu)
  if (spec.hasEyebrowDots) {
    for (const side of [-1, 1]) {
      const browDot = new THREE.Mesh(
        new THREE.SphereGeometry(0.032, 12, 10),
        muzzleMat
      );
      browDot.scale.set(1.15, 0.72, 0.45);
      browDot.position.set(side * 0.118, 0.138, 0.292 * hz);
      browDot.rotation.z = side * -0.18;
      headGroup.add(browDot);
    }
  }

  // Calico head patches
  if (spec.hasCalicoPatches) {
    const orangeMat = makeFurMat(0xde7a3e, 0.74);
    const slateMat = makeFurMat(0x3d414c, 0.74);

    const rightForehead = new THREE.Mesh(
      new THREE.SphereGeometry(0.17, 18, 14),
      orangeMat
    );
    rightForehead.scale.set(0.95, 0.85, 0.85);
    rightForehead.position.set(0.16, 0.14, 0.12);
    headGroup.add(rightForehead);

    const leftCrown = new THREE.Mesh(
      new THREE.SphereGeometry(0.165, 18, 14),
      slateMat
    );
    leftCrown.scale.set(0.92, 0.85, 0.85);
    leftCrown.position.set(-0.17, 0.13, 0.08);
    headGroup.add(leftCrown);
  }

  // Ragdoll seal-brown soft face mask
  if (spec.hasRagdollMask) {
    const maskMat = makeFurMat(0x7c5f52, 0.74);
    for (const side of [-1, 1]) {
      const maskWing = new THREE.Mesh(
        new THREE.SphereGeometry(0.155, 18, 14),
        maskMat
      );
      maskWing.scale.set(0.9, 0.88, 0.72);
      maskWing.position.set(side * 0.155, 0.04, 0.21);
      headGroup.add(maskWing);
    }
    // Soft ivory inverted-V blaze on center nose bridge
    const ivoryV = new THREE.Mesh(
      new THREE.ConeGeometry(0.085, 0.16, 14),
      muzzleMat
    );
    ivoryV.scale.set(1.0, 1.0, 0.35);
    ivoryV.position.set(0, 0.05, 0.325);
    headGroup.add(ivoryV);
  }

  // Muzzle & Snout
  let tongueMesh: THREE.Mesh | null = null;
  if (spec.kind === "dog") {
    const snout = new THREE.Mesh(
      new THREE.SphereGeometry(0.15, 22, 16),
      muzzleMat
    );
    snout.scale.set(1.08, 0.78, 1.12);
    snout.position.set(0, -0.085, 0.28 * hz);
    headGroup.add(snout);

    // Nose
    const nose = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 12), noseMat);
    nose.scale.set(1.22, 0.82, 0.9);
    nose.position.set(0, -0.032, 0.42 * hz);
    headGroup.add(nose);

    // Cute smiling muzzle creases
    for (const side of [-1, 1]) {
      const smileArc = new THREE.Mesh(
        new THREE.TorusGeometry(0.042, 0.0085, 8, 16, Math.PI * 0.82),
        mouthMat
      );
      smileArc.position.set(side * 0.038, -0.105, 0.395 * hz);
      smileArc.rotation.z = Math.PI + side * 0.2;
      headGroup.add(smileArc);
    }

    // Happy peeking pink tongue
    const tongueMat = new THREE.MeshStandardMaterial({
      color: 0xf47f86,
      roughness: 0.42,
      metalness: 0.02,
    });
    tongueMesh = new THREE.Mesh(
      new THREE.CapsuleGeometry(0.032, 0.045, 8, 12),
      tongueMat
    );
    tongueMesh.scale.set(1.0, 1.0, 0.45);
    tongueMesh.position.set(0, -0.155, 0.385 * hz);
    tongueMesh.rotation.x = 0.28;
    headGroup.add(tongueMesh);
  } else {
    // Cute rounded cat whisker pads (:3)
    for (const side of [-1, 1]) {
      const pad = new THREE.Mesh(
        new THREE.SphereGeometry(0.085, 16, 12),
        muzzleMat
      );
      pad.scale.set(1.08, 0.82, 0.88);
      pad.position.set(side * 0.068, -0.095, 0.295 * hz);
      headGroup.add(pad);
    }
    const chin = new THREE.Mesh(
      new THREE.SphereGeometry(0.072, 14, 12),
      muzzleMat
    );
    chin.scale.set(1.05, 0.72, 0.8);
    chin.position.set(0, -0.155, 0.275 * hz);
    headGroup.add(chin);

    // Tiny triangular-rounded cat nose
    const nose = new THREE.Mesh(
      new THREE.SphereGeometry(0.036, 14, 12),
      noseMat
    );
    nose.scale.set(1.25, 0.85, 0.78);
    nose.position.set(0, -0.052, 0.355 * hz);
    headGroup.add(nose);

    // Delicate :3 cat mouth
    for (const side of [-1, 1]) {
      const smileArc = new THREE.Mesh(
        new THREE.TorusGeometry(0.032, 0.007, 8, 14, Math.PI * 0.85),
        mouthMat
      );
      smileArc.position.set(side * 0.03, -0.105, 0.352 * hz);
      smileArc.rotation.z = Math.PI + side * 0.16;
      headGroup.add(smileArc);
    }

    // Whiskers
    if (spec.hasWhiskers) {
      const whiskerMat = new THREE.MeshStandardMaterial({
        color: spec.coatColor === 0xb95f36 ? 0xf5e5d0 : 0xffffff,
        roughness: 0.5,
        metalness: 0.05,
        transparent: true,
        opacity: 0.78,
      });
      for (const side of [-1, 1]) {
        for (let w = -1; w <= 1; w++) {
          const whisker = new THREE.Mesh(
            new THREE.CylinderGeometry(0.0035, 0.002, 0.17, 6),
            whiskerMat
          );
          whisker.rotation.z = Math.PI / 2 + side * w * 0.15;
          whisker.rotation.y = side * -0.22;
          whisker.position.set(
            side * 0.2,
            -0.085 + w * 0.025,
            0.285 * hz
          );
          headGroup.add(whisker);
        }
      }
    }
  }

  // ---- EYES + PUPIL TRACKING + EYELIDS ----
  const eyeScale = spec.eyeScale ?? 1.0;
  const eyeSpacing = spec.kind === "cat" ? 0.142 : 0.135;
  const eyeY = spec.kind === "cat" ? 0.032 : 0.048;
  const eyeZ = 0.282 * hz;

  const eyelids: THREE.Mesh[] = [];
  const eyePupils: THREE.Group[] = [];
  const eyelidMat = makeFurMat(spec.coatColor, 0.72);

  for (const side of [-1, 1]) {
    const eyeSocket = new THREE.Group();
    eyeSocket.position.set(side * eyeSpacing * hx, eyeY, eyeZ);
    eyeSocket.rotation.y = side * 0.22;
    headGroup.add(eyeSocket);

    // Outer iris sphere
    const iris = new THREE.Mesh(
      new THREE.SphereGeometry(0.068 * eyeScale, 20, 16),
      irisMat
    );
    iris.scale.set(1.0, 1.04, 0.72);
    eyeSocket.add(iris);

    // Moving pupil + sparkle catchlights group
    const pupilGroup = new THREE.Group();
    eyeSocket.add(pupilGroup);
    eyePupils.push(pupilGroup);

    const pupil = new THREE.Mesh(
      new THREE.SphereGeometry(0.048 * eyeScale, 16, 14),
      pupilMat
    );
    pupil.scale.set(spec.catSlitPupil ? 0.62 : 0.92, 0.98, 0.45);
    pupil.position.set(0, 0, 0.034 * eyeScale);
    pupilGroup.add(pupil);

    // Primary big bright specular catchlight
    const catchBig = new THREE.Mesh(
      new THREE.SphereGeometry(0.019 * eyeScale, 10, 10),
      catchlightMat
    );
    catchBig.position.set(-0.018 * eyeScale, 0.022 * eyeScale, 0.056 * eyeScale);
    pupilGroup.add(catchBig);

    // Secondary tiny twinkle dot
    const catchSmall = new THREE.Mesh(
      new THREE.SphereGeometry(0.009 * eyeScale, 8, 8),
      catchlightMat
    );
    catchSmall.position.set(0.018 * eyeScale, -0.018 * eyeScale, 0.054 * eyeScale);
    pupilGroup.add(catchSmall);

    // Upper eyelid dome (scales down/rotates over eye when blinking or sleeping)
    const eyelid = new THREE.Mesh(
      new THREE.SphereGeometry(
        0.075 * eyeScale,
        18,
        12,
        0,
        Math.PI * 2,
        0,
        Math.PI * 0.56
      ),
      eyelidMat
    );
    eyelid.scale.set(1.04, 1.06, 0.84);
    eyelid.rotation.x = -1.25; // open by default (tucked behind brow)
    eyeSocket.add(eyelid);
    eyelids.push(eyelid);
  }

  // ---- ROSY CHEEK BLUSH SPHERES ----
  for (const side of [-1, 1]) {
    const blush = new THREE.Mesh(
      new THREE.SphereGeometry(0.052, 12, 10),
      blushMat
    );
    blush.scale.set(1.28, 0.72, 0.35);
    blush.position.set(side * 0.215 * hx, -0.052, 0.27 * hz);
    blush.rotation.y = side * 0.36;
    headGroup.add(blush);
  }

  // ---- EARS ----
  const leftEarPivot = new THREE.Group();
  const rightEarPivot = new THREE.Group();
  headGroup.add(leftEarPivot);
  headGroup.add(rightEarPivot);

  const buildEar = (side: -1 | 1, pivot: THREE.Group, outerMat: THREE.Material) => {
    if (spec.earStyle === "floppy") {
      pivot.position.set(side * 0.31 * hx, 0.13, -0.02);
      pivot.rotation.set(0.08, side * 0.14, side * -0.18);

      const flap = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.095, 0.2, 10, 14),
        outerMat
      );
      flap.scale.set(0.55, 1.0, 0.95);
      flap.position.set(side * 0.03, -0.14, 0.02);
      flap.rotation.z = side * 0.16;
      pivot.add(flap);

      const inner = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.06, 0.13, 8, 12),
        earInnerMat
      );
      inner.scale.set(0.35, 0.95, 0.8);
      inner.position.set(side * 0.01, -0.14, 0.04);
      pivot.add(inner);
    } else if (spec.earStyle === "radar") {
      // Corgi giant expressive radar ears
      pivot.position.set(side * 0.2 * hx, 0.24, -0.02);
      pivot.rotation.set(-0.08, side * 0.18, side * -0.34);

      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(0.145, 0.34, 18),
        outerMat
      );
      outer.scale.set(1.0, 1.0, 0.45);
      outer.position.set(0, 0.16, 0);
      pivot.add(outer);

      const tipRound = new THREE.Mesh(
        new THREE.SphereGeometry(0.044, 12, 10),
        outerMat
      );
      tipRound.scale.set(1.0, 1.0, 0.52);
      tipRound.position.set(0, 0.3, 0);
      pivot.add(tipRound);

      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(0.098, 0.24, 14),
        earInnerMat
      );
      inner.scale.set(1.0, 1.0, 0.28);
      inner.position.set(0, 0.14, 0.036);
      pivot.add(inner);
    } else if (spec.earStyle === "cupped") {
      // Abyssinian large cupped noble ears
      pivot.position.set(side * 0.185 * hx, 0.23, 0.0);
      pivot.rotation.set(-0.06, side * 0.24, side * -0.32);

      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(0.132, 0.3, 18),
        outerMat
      );
      outer.scale.set(1.0, 1.0, 0.54);
      outer.position.set(0, 0.14, 0);
      pivot.add(outer);

      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(0.09, 0.22, 14),
        earInnerMat
      );
      inner.scale.set(1.0, 1.0, 0.32);
      inner.position.set(0, 0.125, 0.036);
      pivot.add(inner);
    } else if (spec.earStyle === "small") {
      // British Shorthair cute small rounded ears
      pivot.position.set(side * 0.23 * hx, 0.23, -0.01);
      pivot.rotation.set(-0.04, side * 0.15, side * -0.4);

      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(0.105, 0.175, 16),
        outerMat
      );
      outer.scale.set(1.0, 1.0, 0.56);
      outer.position.set(0, 0.08, 0);
      pivot.add(outer);

      const tipRound = new THREE.Mesh(
        new THREE.SphereGeometry(0.036, 10, 10),
        outerMat
      );
      tipRound.scale.set(1.0, 0.85, 0.6);
      tipRound.position.set(0, 0.15, 0);
      pivot.add(tipRound);

      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(0.068, 0.12, 12),
        earInnerMat
      );
      inner.scale.set(1.0, 1.0, 0.3);
      inner.position.set(0, 0.075, 0.028);
      pivot.add(inner);
    } else {
      // Perky pointed ears (Shiba, Calico, Ragdoll)
      pivot.position.set(side * 0.205 * hx, 0.23, -0.01);
      pivot.rotation.set(-0.06, side * 0.18, side * -0.34);

      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(0.118, 0.24, 16),
        outerMat
      );
      outer.scale.set(1.0, 1.0, 0.52);
      outer.position.set(0, 0.115, 0);
      pivot.add(outer);

      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(0.078, 0.17, 14),
        earInnerMat
      );
      inner.scale.set(1.0, 1.0, 0.3);
      inner.position.set(0, 0.105, 0.032);
      pivot.add(inner);
    }
  };

  buildEar(-1, leftEarPivot, earLeftMat);
  buildEar(1, rightEarPivot, earRightMat);

  const baseLeftEarRot = leftEarPivot.rotation.clone();
  const baseRightEarRot = rightEarPivot.rotation.clone();

  // ---- ACCESSORY ANCHOR (attached to headGroup so accessories move with head) ----
  const accessoryAnchor = new THREE.Group();
  accessoryAnchor.name = "pet3d-accessory-anchor";
  const avgHeadScale = (hx + hy + hz) / 3;
  accessoryAnchor.scale.setScalar(avgHeadScale);
  headGroup.add(accessoryAnchor);

  const blinkPhase = options?.blinkPhase ?? Math.random() * 2.4;

  return {
    root,
    bodyGroup,
    headGroup,
    leftEarPivot,
    rightEarPivot,
    tailPivot,
    tailTipPivot,
    eyelids,
    eyePupils,
    blushMaterial: blushMat,
    tongueMesh,
    accessoryAnchor,
    baseRootY,
    baseHeadY,
    baseHeadRotY,
    baseLeftEarRot,
    baseRightEarRot,
    baseTailRot,
    kind: spec.kind,
    earStyle: spec.earStyle,
    tailStyle: spec.tailStyle,
    nextBlinkIn: 2.8 + blinkPhase,
    blinkProgress: -1,
    blinkWeight: 0,
    nextEarTwitchIn: 3.2 + Math.random() * 4.5,
    earTwitchProgress: -1,
    earTwitchSide: Math.random() > 0.5 ? 1 : -1,
  };
}

export default function ThreePetAnimalRenderer({
  breedId,
  size,
  emotion = "happy",
  pose = "idle",
  accessory = "none",
  eyeOffset,
  animate = true,
  onError,
}: ThreePetAnimalRendererProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  const emotionRef = useRef(emotion);
  const poseRef = useRef(pose);
  const accessoryRef = useRef<ThreeAvatarAccessory>(accessory);
  const eyeOffsetRef = useRef(eyeOffset ?? { x: 0, y: 0 });
  const animateRef = useRef(animate);
  const onErrorRef = useRef(onError);
  const sizeRef = useRef(size);

  const rendererRef = useRef<THREE.WebGLRenderer | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const rigsRef = useRef<AnimalRig[]>([]);
  const activeAccessoryObjsRef = useRef<Map<THREE.Group, THREE.Group>>(
    new Map()
  );
  const renderNowRef = useRef<(() => void) | null>(null);
  const ensureLoopRef = useRef<(() => void) | null>(null);

  emotionRef.current = emotion;
  poseRef.current = pose;
  accessoryRef.current = accessory;
  eyeOffsetRef.current = eyeOffset ?? { x: 0, y: 0 };
  animateRef.current = animate;
  onErrorRef.current = onError;
  sizeRef.current = size;

  const syncAccessories = (nextAccessory: ThreeAvatarAccessory) => {
    const rigs = rigsRef.current;
    if (rigs.length === 0) return;

    for (const [anchor, prevObj] of activeAccessoryObjsRef.current.entries()) {
      anchor.remove(prevObj);
      disposeObject3D(prevObj);
    }
    activeAccessoryObjsRef.current.clear();

    if (!nextAccessory || nextAccessory === "none") return;

    for (const rig of rigs) {
      const built = buildAnimal3DAccessory(nextAccessory, rig.earStyle);
      if (built) {
        rig.accessoryAnchor.add(built);
        activeAccessoryObjsRef.current.set(rig.accessoryAnchor, built);
      }
    }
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

  // Hot-swap 3D accessory without recreating WebGL context
  useEffect(() => {
    if (!loaded) return;
    syncAccessories(accessory);
    renderNowRef.current?.();
  }, [accessory, loaded]);

  // Redraw immediately when emotion or pose changes in static mode
  useEffect(() => {
    if (!loaded) return;
    renderNowRef.current?.();
  }, [emotion, pose, loaded]);

  // Resume RAF loop cleanly when animate switches false -> true
  useEffect(() => {
    if (!loaded) return;
    if (animate) {
      ensureLoopRef.current?.();
    } else {
      renderNowRef.current?.();
    }
  }, [animate, loaded]);

  // Main WebGL procedural animal lifecycle (re-runs only when breedId changes)
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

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
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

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
    const isDuo = breedId === "pet3d:cat-duo";
    const fov = 30;
    const camera = new THREE.PerspectiveCamera(fov, 1, 0.1, 40);
    if (isDuo) {
      camera.position.set(0, 0.25, 3.85);
      camera.lookAt(0, 0.14, 0);
    } else {
      camera.position.set(0, 0.24, 3.05);
      camera.lookAt(0, 0.14, 0);
    }
    cameraRef.current = camera;

    // Soft warm 3-point studio lighting tailored for stylized fur & glossy eyes
    const hemiLight = new THREE.HemisphereLight(0xfff9f2, 0xd9c6b8, 1.08);
    hemiLight.position.set(0, 4, 0);
    scene.add(hemiLight);

    const keyLight = new THREE.DirectionalLight(0xfff3e4, 1.38);
    keyLight.position.set(1.8, 2.8, 2.8);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0xffe0bc, 0.72);
    rimLight.position.set(-2.0, 1.9, -2.2);
    scene.add(rimLight);

    const fillLight = new THREE.DirectionalLight(0xffe9dc, 0.44);
    fillLight.position.set(-1.5, 0.7, 2.0);
    scene.add(fillLight);

    const stageGroup = new THREE.Group();
    scene.add(stageGroup);

    // Subtle soft ground shadow disc
    const shadowMat = new THREE.MeshBasicMaterial({
      color: 0x3b2a22,
      transparent: true,
      opacity: 0.11,
      depthWrite: false,
    });
    const shadowDisc = new THREE.Mesh(
      new THREE.CircleGeometry(isDuo ? 0.88 : 0.44, 32),
      shadowMat
    );
    shadowDisc.rotation.x = -Math.PI / 2;
    shadowDisc.position.set(0, -0.49, 0.02);
    shadowDisc.scale.set(1, isDuo ? 0.56 : 0.72, 1);
    stageGroup.add(shadowDisc);

    // Build breed rig(s)
    const builtRigs: AnimalRig[] = [];
    if (isDuo) {
      // Left: sleek ruddy-cinnamon Abyssinian
      const leftCat = buildAnimalRig(ANIMAL_SPECS["pet3d:cat-abyssinian"], {
        offsetX: -0.41,
        offsetY: -0.01,
        offsetZ: 0.02,
        baseRotY: 0.16,
        scale: 0.94,
        blinkPhase: 0.4,
        tailSideBias: -1,
      });
      // Right: chubby round-cheeked cream-and-white British Shorthair
      const rightCat = buildAnimalRig(ANIMAL_SPECS["pet3d:cat-bsh-cream"], {
        offsetX: 0.41,
        offsetY: -0.02,
        offsetZ: 0.04,
        baseRotY: -0.16,
        scale: 0.94,
        blinkPhase: 2.1,
        tailSideBias: 1,
      });
      builtRigs.push(leftCat, rightCat);
      stageGroup.add(leftCat.root);
      stageGroup.add(rightCat.root);
    } else {
      const spec =
        ANIMAL_SPECS[breedId as SingleAnimalBreedKey] ??
        ANIMAL_SPECS["pet3d:dog-golden"];
      const singleRig = buildAnimalRig(spec, {
        offsetX: 0,
        offsetY: -0.02,
        offsetZ: 0,
        baseRotY: 0,
        scale: 1.0,
        blinkPhase: 0.8,
      });
      builtRigs.push(singleRig);
      stageGroup.add(singleRig.root);
    }

    rigsRef.current = builtRigs;
    syncAccessories(accessoryRef.current);

    let rafId: number | null = null;
    let smoothYaw = 0;
    let smoothPitch = 0;
    let elapsed = 0;
    let lastTime = performance.now();
    let staticRendered = false;
    let isDocVisible =
      typeof document === "undefined" ? true : !document.hidden;
    let isInViewport = true;

    const canAnimateNow = () =>
      !cancelled && animateRef.current && isDocVisible && isInViewport;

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
      const gazeLerp = isAnim ? 1 - Math.exp(-delta * 6.8) : 1;
      smoothYaw += (nx - smoothYaw) * gazeLerp;
      smoothPitch += (ny - smoothPitch) * gazeLerp;

      const curEmotion = emotionRef.current;
      const curPose = poseRef.current;
      const isSleeping = curPose === "sleeping" || curEmotion === "sleepy";
      const isExcited =
        curPose === "celebrate" ||
        curEmotion === "ecstatic" ||
        curEmotion === "affectionate";
      const isHappy =
        isExcited || curPose === "happy" || curEmotion === "happy";
      const isBlushy =
        isHappy || curEmotion === "shy" || curEmotion === "affectionate";
      const isPouty = curEmotion === "pouty" && !isSleeping && !isExcited;

      for (let i = 0; i < builtRigs.length; i++) {
        const rig = builtRigs[i];
        const phaseOffset = i * 1.15;

        // Breathing & celebratory hop
        const breathRate = isSleeping ? 1.15 : 2.15;
        const breath = isAnim ? Math.sin(elapsed * breathRate + phaseOffset) : 0;
        const hop =
          isAnim && isExcited
            ? Math.abs(Math.sin(elapsed * 5.2 + phaseOffset)) * 0.055
            : 0;

        rig.root.position.y = rig.baseRootY + breath * 0.012 + hop;
        rig.bodyGroup.scale.set(
          1 + breath * 0.018,
          1 - breath * 0.014,
          1 + breath * 0.018
        );

        // Head gaze tracking + sleepy droop + gentle living sway
        const slowSway = isAnim ? Math.sin(elapsed * 0.95 + phaseOffset) : 0;
        const sleepyPitch = isSleeping ? 0.24 : 0;
        const happyTilt = isHappy ? Math.sin(elapsed * 1.9 + phaseOffset) * 0.045 : 0;
        rig.headGroup.position.y =
          rig.baseHeadY + breath * 0.008 - (isSleeping ? 0.032 : 0);
        rig.headGroup.rotation.y = smoothYaw * 0.34 + slowSway * 0.04;
        rig.headGroup.rotation.x =
          smoothPitch * 0.2 + sleepyPitch + breath * 0.018;
        rig.headGroup.rotation.z =
          -smoothYaw * 0.08 + slowSway * 0.035 + (isAnim ? happyTilt : 0);

        // Pupils gently track mouse gaze
        for (const pupil of rig.eyePupils) {
          pupil.position.x = smoothYaw * 0.015;
          pupil.position.y = -smoothPitch * 0.012;
        }

        // Natural auto-blink every 2.8–5.5s, or closed eyelids when sleepy/sleeping
        let targetBlink = 0;
        if (isSleeping) {
          targetBlink = 1;
        } else if (isAnim) {
          if (rig.blinkProgress >= 0) {
            rig.blinkProgress += delta / 0.16;
            if (rig.blinkProgress >= 1) {
              rig.blinkProgress = -1;
              rig.nextBlinkIn = 2.8 + Math.random() * 2.7;
              targetBlink = 0;
            } else {
              targetBlink = Math.sin(rig.blinkProgress * Math.PI);
            }
          } else {
            rig.nextBlinkIn -= delta;
            if (rig.nextBlinkIn <= 0) {
              rig.blinkProgress = 0;
            }
          }
        }
        const blinkLerp = isAnim
          ? isSleeping
            ? 1 - Math.exp(-delta * 6)
            : 1 - Math.exp(-delta * 26)
          : 1;
        rig.blinkWeight += (targetBlink - rig.blinkWeight) * blinkLerp;

        // Eyelid rotation: -1.25 = wide open, 0.12 = gently closed
        const lidRotX = -1.25 + rig.blinkWeight * 1.37;
        for (const lid of rig.eyelids) {
          lid.rotation.x = lidRotX;
        }

        // Cheek blush intensity
        const targetBlushOpacity = isBlushy ? 0.52 : isPouty ? 0.32 : 0.14;
        rig.blushMaterial.opacity +=
          (targetBlushOpacity - rig.blushMaterial.opacity) *
          (isAnim ? 1 - Math.exp(-delta * 6) : 1);

        // Happy dog tongue visibility
        if (rig.tongueMesh) {
          const showTongue = isHappy && !isSleeping && !isPouty;
          const targetTongueScale = showTongue ? 1 : 0.001;
          const curScale = rig.tongueMesh.scale.y;
          const nextScale =
            curScale +
            (targetTongueScale - curScale) * (isAnim ? 1 - Math.exp(-delta * 10) : 1);
          rig.tongueMesh.scale.set(
            nextScale > 0.05 ? 1 : 0.001,
            nextScale,
            nextScale > 0.05 ? 0.45 : 0.001
          );
          if (showTongue && isAnim) {
            rig.tongueMesh.rotation.x = 0.28 + Math.sin(elapsed * 8.5) * 0.08;
          }
        }

        // Ear twitch / perk / pouty tilt-back / sleepy droop
        let twitchOffsetL = 0;
        let twitchOffsetR = 0;
        if (isAnim && !isSleeping) {
          if (rig.earTwitchProgress >= 0) {
            rig.earTwitchProgress += delta / 0.24;
            if (rig.earTwitchProgress >= 1) {
              rig.earTwitchProgress = -1;
              rig.nextEarTwitchIn = 3.0 + Math.random() * 4.5;
            } else {
              const pulse = Math.sin(rig.earTwitchProgress * Math.PI * 2) * 0.16;
              if (rig.earTwitchSide < 0) twitchOffsetL = pulse;
              else twitchOffsetR = -pulse;
            }
          } else {
            rig.nextEarTwitchIn -= delta;
            if (rig.nextEarTwitchIn <= 0) {
              rig.earTwitchProgress = 0;
              rig.earTwitchSide = Math.random() > 0.5 ? 1 : -1;
            }
          }
        }

        const poutBackX = isPouty ? -0.34 : isSleeping ? 0.14 : 0;
        const poutSplayZ = isPouty ? 0.22 : isExcited ? -0.08 : 0;
        const floppyBounce =
          rig.earStyle === "floppy" && isAnim
            ? Math.sin(elapsed * (isExcited ? 5.2 : 2.15) + phaseOffset) *
              (isExcited ? 0.12 : 0.03)
            : 0;

        rig.leftEarPivot.rotation.set(
          rig.baseLeftEarRot.x + poutBackX,
          rig.baseLeftEarRot.y,
          rig.baseLeftEarRot.z + poutSplayZ + twitchOffsetL + floppyBounce
        );
        rig.rightEarPivot.rotation.set(
          rig.baseRightEarRot.x + poutBackX,
          rig.baseRightEarRot.y,
          rig.baseRightEarRot.z - poutSplayZ + twitchOffsetR - floppyBounce
        );

        // Continuous tail wag (dogs) / graceful swish (cats)
        const wagFreq =
          rig.kind === "dog"
            ? isExcited
              ? 12.5
              : isHappy
              ? 8.5
              : isSleeping
              ? 1.5
              : 5.5
            : isExcited
            ? 5.2
            : isHappy
            ? 3.4
            : isSleeping
            ? 0.9
            : 2.3;
        const wagAmp =
          rig.tailStyle === "donut"
            ? isExcited
              ? 0.26
              : 0.14
            : rig.tailStyle === "nub"
            ? isExcited
              ? 0.45
              : 0.25
            : isSleeping
            ? 0.06
            : isExcited
            ? 0.46
            : 0.28;
        const tailWave = isAnim
          ? Math.sin(elapsed * wagFreq + phaseOffset) * wagAmp
          : 0.08;
        rig.tailPivot.rotation.z = rig.baseTailRot.z + tailWave;
        rig.tailPivot.rotation.y =
          rig.baseTailRot.y + tailWave * (rig.kind === "cat" ? 0.55 : 0.35);
        if (rig.tailTipPivot) {
          const tipWave = isAnim
            ? Math.sin(elapsed * wagFreq - 0.8 + phaseOffset) * wagAmp * 0.72
            : 0.06;
          rig.tailTipPivot.rotation.z = tipWave;
        }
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
      if (cancelled) return;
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
        } else {
          renderNow();
        }
      });
      io.observe(container);
    }

    setLoaded(true);
    lastTime = performance.now();
    rafId = window.requestAnimationFrame(updateFrame);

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
      for (const prevObj of activeAccessoryObjsRef.current.values()) {
        disposeObject3D(prevObj);
      }
      activeAccessoryObjsRef.current.clear();
      rigsRef.current = [];
      disposeObject3D(stageGroup);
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
    };
  }, [breedId]);

  return (
    <div
      style={{ width: size, height: size }}
      className="relative select-none overflow-hidden"
    >
      <div
        ref={containerRef}
        className={`w-full h-full transition-opacity duration-200 ${
          loaded ? "opacity-100" : "opacity-0"
        }`}
      />
    </div>
  );
}
