import * as THREE from "three";
import type { VRM } from "@pixiv/three-vrm";
import type {
  CharacterPropSpec,
  CharacterStyleSpec,
} from "./aiCharacterAvatars";

export interface AnimatedCharacterProps {
  leftEar?: THREE.Object3D | null;
  rightEar?: THREE.Object3D | null;
  tailRoot?: THREE.Object3D | null;
  tailTip?: THREE.Object3D | null;
  ahoge?: THREE.Object3D | null;
  scarfTails?: THREE.Object3D[];
  dispose: () => void;
}

interface Rgb {
  r: number;
  g: number;
  b: number;
}

function hexToRgb(hex: string): Rgb {
  const clean = hex.replace("#", "").trim();
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean.padEnd(6, "0").slice(0, 6);
  const n = Number.parseInt(full, 16);
  return {
    r: (n >> 16) & 255,
    g: (n >> 8) & 255,
    b: n & 255,
  };
}

function lerpRgb(a: Rgb, b: Rgb, t: number): Rgb {
  const k = Math.max(0, Math.min(1, t));
  return {
    r: a.r + (b.r - a.r) * k,
    g: a.g + (b.g - a.g) * k,
    b: a.b + (b.b - a.b) * k,
  };
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / Math.max(0.0001, edge1 - edge0));
  return t * t * (3 - 2 * t);
}

function extractImageDimensions(
  image: unknown
): { width: number; height: number } | null {
  if (!image || typeof image !== "object") return null;
  const img = image as {
    naturalWidth?: number;
    naturalHeight?: number;
    width?: number;
    height?: number;
  };
  const width = img.naturalWidth || img.width || 0;
  const height = img.naturalHeight || img.height || 0;
  if (width <= 0 || height <= 0) return null;
  return { width, height };
}

function drawSourceTextureToCanvas(
  sourceTex: THREE.Texture,
  maxDim = 512
): { canvas: HTMLCanvasElement; ctx: CanvasRenderingContext2D; width: number; height: number } | null {
  if (typeof document === "undefined") return null;
  const dims = extractImageDimensions(sourceTex.image);
  if (!dims) return null;

  const scale = Math.min(1, maxDim / Math.max(dims.width, dims.height));
  const width = Math.max(4, Math.round(dims.width * scale));
  const height = Math.max(4, Math.round(dims.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return null;

  try {
    ctx.drawImage(sourceTex.image as CanvasImageSource, 0, 0, width, height);
    return { canvas, ctx, width, height };
  } catch {
    return null;
  }
}

function computeLuminanceRange(data: Uint8ClampedArray): {
  minLum: number;
  maxLum: number;
} {
  const hist = new Uint32Array(256);
  let count = 0;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] < 24) continue;
    const lum = Math.round(
      0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]
    );
    hist[lum < 0 ? 0 : lum > 255 ? 255 : lum]++;
    count++;
  }
  if (count === 0) return { minLum: 0.1, maxLum: 0.9 };
  const loTarget = Math.floor(count * 0.04);
  const hiTarget = Math.floor(count * 0.96);
  let acc = 0;
  let minIdx = 0;
  let maxIdx = 255;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= loTarget) {
      minIdx = i;
      break;
    }
  }
  acc = 0;
  for (let i = 0; i < 256; i++) {
    acc += hist[i];
    if (acc >= hiTarget) {
      maxIdx = i;
      break;
    }
  }
  const minLum = minIdx / 255;
  const maxLum = Math.max(minLum + 0.12, maxIdx / 255);
  return { minLum, maxLum };
}

function buildCanvasTextureLike(
  canvas: HTMLCanvasElement,
  sourceTex: THREE.Texture
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = sourceTex.flipY;
  tex.wrapS = sourceTex.wrapS;
  tex.wrapT = sourceTex.wrapT;
  tex.repeat.copy(sourceTex.repeat);
  tex.offset.copy(sourceTex.offset);
  tex.rotation = sourceTex.rotation;
  tex.center.copy(sourceTex.center);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function recolorHairTexture(
  sourceTex: THREE.Texture,
  hair: CharacterStyleSpec["hair"],
  useSecondary: boolean,
  isShadeMap: boolean,
  createdTextures: THREE.Texture[]
): THREE.Texture {
  const surface = drawSourceTextureToCanvas(sourceTex, 512);
  if (!surface) return sourceTex;
  const { canvas, ctx, width, height } = surface;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const { minLum, maxLum } = computeLuminanceRange(d);
  const span = Math.max(0.12, maxLum - minLum);

  const primary = hexToRgb(useSecondary ? hair.secondary : hair.primary);
  const secondary = hexToRgb(hair.secondary);
  const shade = hexToRgb(
    useSecondary && !isShadeMap
      ? hair.mode === "two_tone_split"
        ? "#CAD9EC"
        : hair.shade
      : hair.shade
  );
  const highlight = hexToRgb(hair.highlight);
  const shadeScale = isShadeMap ? 0.86 : 1.0;

  for (let y = 0; y < height; y++) {
    // In VRoid hair textures (flipY=false), root is typically near bottom/top depending on strand;
    // yRatio smoothly grades from root to lower tips (top half stays crisp primary, bottom half blends cleanly to secondary).
    const yRatio = y / Math.max(1, height - 1);
    const ombreT =
      hair.mode === "vertical_ombre"
        ? smoothstep(0.42, 0.9, yRatio)
        : 0;
    const rowBase =
      hair.mode === "vertical_ombre"
        ? lerpRgb(primary, secondary, ombreT)
        : primary;
    const rowShade =
      hair.mode === "vertical_ombre"
        ? lerpRgb(
            lerpRgb(primary, shade, 0.42),
            lerpRgb(secondary, shade, 0.55),
            ombreT
          )
        : shade;

    for (let x = 0; x < width; x++) {
      const idx = (y * width + x) * 4;
      if (d[idx + 3] < 8) continue;
      const lum = (0.299 * d[idx] + 0.587 * d[idx + 1] + 0.114 * d[idx + 2]) / 255;
      const t = clamp01((lum - minLum) / span);

      let col: Rgb;
      if (t < 0.42) {
        col = lerpRgb(rowShade, rowBase, t / 0.42);
      } else if (t < 0.84) {
        col = lerpRgb(rowBase, lerpRgb(rowBase, highlight, 0.32), (t - 0.42) / 0.42);
      } else {
        col = lerpRgb(lerpRgb(rowBase, highlight, 0.32), highlight, (t - 0.84) / 0.16);
      }

      d[idx] = Math.min(255, Math.round(col.r * shadeScale));
      d[idx + 1] = Math.min(255, Math.round(col.g * shadeScale));
      d[idx + 2] = Math.min(255, Math.round(col.b * shadeScale));
    }
  }

  ctx.putImageData(img, 0, 0);
  const out = buildCanvasTextureLike(canvas, sourceTex);
  createdTextures.push(out);
  return out;
}

function recolorEyeIrisTexture(
  sourceTex: THREE.Texture,
  eyes: CharacterStyleSpec["eyes"],
  createdTextures: THREE.Texture[]
): THREE.Texture {
  const surface = drawSourceTextureToCanvas(sourceTex, 256);
  if (!surface) return sourceTex;
  const { canvas, ctx, width, height } = surface;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;

  const iris = hexToRgb(eyes.iris);
  const shade = hexToRgb(eyes.shade);
  const bright = hexToRgb(eyes.bright);
  const isDoll = eyes.style === "doll";

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 12) continue;
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0.001 ? (maxC - minC) / maxC : 0;

    // Preserve crisp white specular catchlights
    if (lum > 0.86 && sat < 0.22) continue;

    if (isDoll) {
      // Smooth warm dark glossy vinyl-doll eyes
      const col =
        lum < 0.28
          ? lerpRgb(shade, iris, lum / 0.28)
          : lerpRgb(iris, bright, clamp01((lum - 0.28) / 0.58));
      d[i] = Math.round(col.r);
      d[i + 1] = Math.round(col.g);
      d[i + 2] = Math.round(col.b);
      continue;
    }

    if (lum < 0.16) {
      const col = lerpRgb({ r: 16, g: 20, b: 36 }, shade, lum / 0.16);
      d[i] = Math.round(col.r);
      d[i + 1] = Math.round(col.g);
      d[i + 2] = Math.round(col.b);
    } else if (lum < 0.55) {
      const col = lerpRgb(shade, iris, (lum - 0.16) / 0.39);
      d[i] = Math.round(col.r);
      d[i + 1] = Math.round(col.g);
      d[i + 2] = Math.round(col.b);
    } else {
      const col = lerpRgb(iris, bright, clamp01((lum - 0.55) / 0.35));
      d[i] = Math.round(col.r);
      d[i + 1] = Math.round(col.g);
      d[i + 2] = Math.round(col.b);
    }
  }

  ctx.putImageData(img, 0, 0);
  const out = buildCanvasTextureLike(canvas, sourceTex);
  createdTextures.push(out);
  return out;
}

function recolorClothTexture(
  sourceTex: THREE.Texture,
  primaryHex: string,
  secondaryHex: string,
  accentHex: string | undefined,
  uniformMix: number,
  isShadeMap: boolean,
  createdTextures: THREE.Texture[]
): THREE.Texture {
  const surface = drawSourceTextureToCanvas(sourceTex, 512);
  if (!surface) return sourceTex;
  const { canvas, ctx, width, height } = surface;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const { minLum, maxLum } = computeLuminanceRange(d);
  const span = Math.max(0.14, maxLum - minLum);

  const primary = hexToRgb(primaryHex);
  const secondary = hexToRgb(secondaryHex);
  const accent = hexToRgb(accentHex || secondaryHex);
  const shadeScale = isShadeMap ? 0.87 : 1.0;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 10) continue;
    const r = d[i] / 255;
    const g = d[i + 1] / 255;
    const b = d[i + 2] / 255;
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    const maxC = Math.max(r, g, b);
    const minC = Math.min(r, g, b);
    const sat = maxC > 0.001 ? (maxC - minC) / maxC : 0;

    // Normalize local fold luminance so cloth creases stay natural
    const normLum = clamp01((lum - minLum) / span);
    const foldMul = 0.78 + normLum * 0.26;

    let baseCol: Rgb;
    if (uniformMix > 0.01) {
      const splitCol =
        lum > 0.52 ? primary : sat > 0.28 ? accent : secondary;
      baseCol = lerpRgb(splitCol, primary, uniformMix);
    } else if (sat > 0.28 && lum > 0.22 && lum < 0.78) {
      // Colored ribbons/stripes/trim -> character accent
      baseCol = accent;
    } else {
      // Smooth two-tone split: bright parts (inner tee/shirt) -> primary, dark parts (jacket/blazer) -> secondary
      const lightMask = smoothstep(0.42, 0.64, lum);
      baseCol = lerpRgb(secondary, primary, lightMask);
    }

    d[i] = Math.min(255, Math.round(baseCol.r * foldMul * shadeScale));
    d[i + 1] = Math.min(255, Math.round(baseCol.g * foldMul * shadeScale));
    d[i + 2] = Math.min(255, Math.round(baseCol.b * foldMul * shadeScale));
  }

  ctx.putImageData(img, 0, 0);
  const out = buildCanvasTextureLike(canvas, sourceTex);
  createdTextures.push(out);
  return out;
}

function recolorSolidTexture(
  sourceTex: THREE.Texture,
  targetHex: string,
  isShadeMap: boolean,
  createdTextures: THREE.Texture[]
): THREE.Texture {
  const surface = drawSourceTextureToCanvas(sourceTex, 256);
  if (!surface) return sourceTex;
  const { canvas, ctx, width, height } = surface;
  const img = ctx.getImageData(0, 0, width, height);
  const d = img.data;
  const { minLum, maxLum } = computeLuminanceRange(d);
  const span = Math.max(0.14, maxLum - minLum);
  const target = hexToRgb(targetHex);
  const shadeScale = isShadeMap ? 0.85 : 1.0;

  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 10) continue;
    const lum = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) / 255;
    const t = clamp01((lum - minLum) / span);
    const mul = (0.68 + t * 0.38) * shadeScale;
    d[i] = Math.min(255, Math.round(target.r * mul));
    d[i + 1] = Math.min(255, Math.round(target.g * mul));
    d[i + 2] = Math.min(255, Math.round(target.b * mul));
  }

  ctx.putImageData(img, 0, 0);
  const out = buildCanvasTextureLike(canvas, sourceTex);
  createdTextures.push(out);
  return out;
}

function applyMaterialColorReset(
  mat: THREE.Material,
  shadeTintHex = "#DCDCE6",
  outlineHex?: string
): void {
  const m = mat as THREE.Material & {
    color?: THREE.Color;
    shadeColorFactor?: THREE.Color;
    outlineColorFactor?: THREE.Color;
    shadingToonyFactor?: number;
    shadingShiftFactor?: number;
    update?: (delta: number) => void;
  };
  if (m.color instanceof THREE.Color) {
    m.color.setHex(0xffffff);
  }
  if (m.shadeColorFactor instanceof THREE.Color) {
    m.shadeColorFactor.set(shadeTintHex);
  }
  if (outlineHex && m.outlineColorFactor instanceof THREE.Color) {
    m.outlineColorFactor.set(outlineHex);
  }
  if (typeof m.update === "function") {
    m.update(0);
  }
  mat.needsUpdate = true;
}

function setMToonTextures(
  mat: THREE.Material,
  newMap: THREE.Texture | null,
  newShadeMap: THREE.Texture | null
): void {
  const m = mat as THREE.Material & {
    map?: THREE.Texture | null;
    shadeMultiplyTexture?: THREE.Texture | null;
    uniforms?: Record<string, { value: unknown }>;
    update?: (delta: number) => void;
  };
  if (newMap) {
    m.map = newMap;
    if (m.uniforms?.map) {
      m.uniforms.map.value = newMap;
    }
  }
  if (newShadeMap) {
    m.shadeMultiplyTexture = newShadeMap;
    if (m.uniforms?.shadeMultiplyTexture) {
      m.uniforms.shadeMultiplyTexture.value = newShadeMap;
    }
  }
  if (typeof m.update === "function") {
    m.update(0);
  }
  mat.needsUpdate = true;
}

function parseHairGroupIndex(matName: string): number | null {
  const m = matName.match(/hair_(\d+)/i);
  if (!m) return null;
  const idx = Number.parseInt(m[1], 10);
  return Number.isFinite(idx) ? Math.max(0, idx - 1) : null;
}

function createCameraAlignedAnchor(
  bone: THREE.Object3D,
  scale = 1
): THREE.Group {
  const anchor = new THREE.Group();
  anchor.scale.setScalar(scale);
  bone.updateMatrixWorld(true);
  const worldPos = new THREE.Vector3();
  bone.getWorldPosition(worldPos);
  const localForward = bone
    .worldToLocal(worldPos.clone().add(new THREE.Vector3(0, 0, 1)))
    .normalize();
  if (localForward.z < 0) {
    anchor.rotation.y = Math.PI;
  }
  bone.add(anchor);
  return anchor;
}

function makeToonishMat(
  color: string,
  opts?: { roughness?: number; metalness?: number; emissive?: string; emissiveIntensity?: number }
): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    color: new THREE.Color(color),
    roughness: opts?.roughness ?? 0.42,
    metalness: opts?.metalness ?? 0.08,
    emissive: opts?.emissive ? new THREE.Color(opts.emissive) : new THREE.Color(0x000000),
    emissiveIntensity: opts?.emissiveIntensity ?? 0,
  });
}

function createKnitTexture(
  baseHex: string,
  darkHex: string,
  createdTextures: THREE.Texture[]
): THREE.CanvasTexture | null {
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = 128;
  canvas.height = 128;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = baseHex;
  ctx.fillRect(0, 0, 128, 128);
  ctx.strokeStyle = darkHex;
  ctx.lineWidth = 2.5;
  for (let y = 4; y < 128; y += 8) {
    for (let x = 0; x < 128; x += 12) {
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x + 6, y + 4);
      ctx.lineTo(x + 12, y);
      ctx.stroke();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(6, 2);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  createdTextures.push(tex);
  return tex;
}

function buildChestBadgeMesh(
  prop: CharacterPropSpec,
  createdTextures: THREE.Texture[]
): THREE.Mesh | null {
  if (typeof document === "undefined" || !prop.text) return null;
  const canvas = document.createElement("canvas");
  canvas.width = 256;
  canvas.height = 96;
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;

  ctx.clearRect(0, 0, 256, 96);
  // Crisp rounded pill badge
  const r = 24;
  ctx.fillStyle = prop.color;
  ctx.beginPath();
  ctx.roundRect(10, 14, 236, 68, r);
  ctx.fill();

  ctx.lineWidth = 5;
  ctx.strokeStyle = prop.accentColor || prop.secondaryColor || "#3B82F6";
  ctx.stroke();

  ctx.fillStyle = prop.secondaryColor || "#111827";
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  const fontSize = prop.text.length > 6 ? 32 : prop.text.length > 4 ? 36 : 42;
  ctx.font = `800 ${fontSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(prop.text, 128, 50);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  createdTextures.push(tex);

  const mat = new THREE.MeshBasicMaterial({
    map: tex,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(0.1, 0.037), mat);
  mesh.position.set(0, 0.028, 0.122);
  mesh.rotation.x = -0.06;
  return mesh;
}

function buildHeadProp(
  prop: CharacterPropSpec,
  handles: AnimatedCharacterProps
): THREE.Object3D | null {
  const sideSign = prop.side === "right" ? -1 : 1; // +X is viewer's right (character's left temple)

  if (prop.kind === "cat_ears") {
    const group = new THREE.Group();
    const outerMat = makeToonishMat(prop.color, { roughness: 0.52 });
    const innerMat = makeToonishMat(prop.secondaryColor || "#E5DAFF", {
      roughness: 0.6,
    });
    const tipMat = makeToonishMat(prop.accentColor || "#3D1F82", {
      roughness: 0.5,
    });

    const makeEar = (sign: number) => {
      const earPivot = new THREE.Group();
      earPivot.position.set(sign * 0.07, 0.132, 0.01);
      earPivot.rotation.set(0.06, sign * -0.18, sign * -0.35);
      earPivot.scale.setScalar(0.78);

      // Plump rounded triangular cat ear
      const outer = new THREE.Mesh(
        new THREE.ConeGeometry(0.046, 0.095, 16),
        outerMat
      );
      outer.scale.set(1.05, 1.0, 0.54);
      outer.position.y = 0.042;
      earPivot.add(outer);

      const inner = new THREE.Mesh(
        new THREE.ConeGeometry(0.03, 0.064, 14),
        innerMat
      );
      inner.scale.set(0.95, 1.0, 0.38);
      inner.position.set(0, 0.036, 0.014);
      earPivot.add(inner);

      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.015, 0.025, 12),
        tipMat
      );
      tip.scale.set(1.0, 1.0, 0.55);
      tip.position.y = 0.082;
      earPivot.add(tip);

      return earPivot;
    };

    const leftEar = makeEar(1);
    const rightEar = makeEar(-1);
    group.add(leftEar, rightEar);
    handles.leftEar = leftEar;
    handles.rightEar = rightEar;
    return group;
  }

  if (prop.kind === "devil_horns") {
    const group = new THREE.Group();
    const hornMat = makeToonishMat(prop.color, {
      roughness: 0.28,
      metalness: 0.18,
      emissive: prop.secondaryColor || "#1E3A8A",
      emissiveIntensity: 0.12,
    });

    for (const sign of [-1, 1]) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(sign * 0.014, 0.032, 0.008),
        new THREE.Vector3(sign * 0.012, 0.066, 0.014),
        new THREE.Vector3(sign * 0.003, 0.084, 0.006),
      ]);
      const hornGeo = new THREE.TubeGeometry(curve, 14, 0.012, 12, false);
      // Taper horn along Y smoothly
      const pos = hornGeo.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const y = pos.getY(i);
        const taper = clamp01(1 - y / 0.09);
        const cx = sign * 0.012 * Math.sin(clamp01(y / 0.084) * Math.PI * 0.7);
        pos.setX(i, cx + (pos.getX(i) - cx) * (0.18 + taper * 0.82));
        pos.setZ(i, pos.getZ(i) * (0.2 + taper * 0.8));
      }
      hornGeo.computeVertexNormals();
      const horn = new THREE.Mesh(hornGeo, hornMat);
      horn.position.set(sign * 0.064, 0.166, 0.02);
      horn.scale.setScalar(0.84);
      group.add(horn);
    }
    return group;
  }

  if (prop.kind === "ahoge") {
    const pivot = new THREE.Group();
    pivot.position.set(0.005, 0.186, -0.004);
    const mat = makeToonishMat(prop.color, { roughness: 0.45 });
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-0.011, 0.032, 0.004),
      new THREE.Vector3(0.012, 0.056, 0.006),
      new THREE.Vector3(0.04, 0.052, 0.003),
      new THREE.Vector3(0.05, 0.034, 0),
    ]);
    const tube = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 22, 0.0068, 10, false),
      mat
    );
    pivot.add(tube);

    if (prop.secondaryColor) {
      const accentTip = new THREE.Mesh(
        new THREE.SphereGeometry(0.0068, 10, 10),
        makeToonishMat(prop.secondaryColor, { roughness: 0.4 })
      );
      accentTip.position.set(0.05, 0.034, 0);
      pivot.add(accentTip);
    }
    handles.ahoge = pivot;
    return pivot;
  }

  if (prop.kind === "whale_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.086, 0.145, 0.074);
    clip.rotation.set(0.08, sideSign * 0.42, sideSign * -0.18);

    const bodyMat = makeToonishMat(prop.color, {
      roughness: 0.25,
      emissive: prop.color,
      emissiveIntensity: 0.12,
    });
    const bellyMat = makeToonishMat(prop.secondaryColor || "#EAF6FF", {
      roughness: 0.3,
    });

    const body = new THREE.Mesh(new THREE.SphereGeometry(0.024, 16, 14), bodyMat);
    body.scale.set(1.32, 0.88, 0.72);
    clip.add(body);

    const belly = new THREE.Mesh(
      new THREE.SphereGeometry(0.019, 14, 10),
      bellyMat
    );
    belly.scale.set(1.18, 0.5, 0.65);
    belly.position.set(0.003, -0.009, 0.004);
    clip.add(belly);

    // Cute whale tail fluke on clip
    for (const s of [-1, 1]) {
      const fluke = new THREE.Mesh(
        new THREE.ConeGeometry(0.009, 0.022, 8),
        bodyMat
      );
      fluke.position.set(-0.032, s * 0.007, 0);
      fluke.rotation.z = s > 0 ? 0.65 : 2.45;
      fluke.scale.set(0.8, 1, 0.35);
      clip.add(fluke);
    }

    const eyeDot = new THREE.Mesh(
      new THREE.SphereGeometry(0.0032, 8, 8),
      makeToonishMat("#0F172A")
    );
    eyeDot.position.set(0.015, 0.002, 0.015);
    clip.add(eyeDot);

    return clip;
  }

  if (prop.kind === "star_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.076, 0.122, 0.076);
    clip.rotation.set(0.06, sideSign * 0.38, sideSign * -0.2);

    const outerMat = makeToonishMat(prop.color, {
      roughness: 0.26,
      emissive: prop.color,
      emissiveIntensity: 0.16,
    });
    const innerMat = makeToonishMat(prop.secondaryColor || "#FFFFFF", {
      roughness: 0.22,
      emissive: "#FFFFFF",
      emissiveIntensity: 0.2,
    });

    for (let i = 0; i < 4; i++) {
      const ray = new THREE.Mesh(
        new THREE.ConeGeometry(0.01, 0.032, 4),
        outerMat
      );
      const a = (i * Math.PI) / 2 + Math.PI / 4;
      ray.position.set(Math.cos(a) * 0.012, Math.sin(a) * 0.012, 0);
      ray.rotation.z = a - Math.PI / 2;
      ray.scale.set(1, 1, 0.35);
      clip.add(ray);
    }
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.011, 0), innerMat);
    core.scale.set(1, 1, 0.45);
    core.position.z = 0.004;
    clip.add(core);
    return clip;
  }

  if (prop.kind === "k_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.082, 0.148, 0.078);
    clip.rotation.set(0.08, sideSign * 0.4, sideSign * -0.24);
    const mat = makeToonishMat(prop.color, {
      roughness: 0.22,
      emissive: prop.color,
      emissiveIntensity: 0.28,
    });
    const stem = new THREE.Mesh(new THREE.BoxGeometry(0.009, 0.044, 0.008), mat);
    stem.position.set(-0.011, 0, 0);
    const up = new THREE.Mesh(new THREE.BoxGeometry(0.0085, 0.029, 0.008), mat);
    up.position.set(0.003, 0.01, 0);
    up.rotation.z = -0.72;
    const down = new THREE.Mesh(new THREE.BoxGeometry(0.0085, 0.029, 0.008), mat);
    down.position.set(0.004, -0.01, 0);
    down.rotation.z = 0.72;
    clip.add(stem, up, down);
    return clip;
  }

  if (prop.kind === "hex_swirl_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.086, 0.146, 0.078);
    clip.rotation.set(0.06, sideSign * 0.38, sideSign * -0.15);
    const blueMat = makeToonishMat(prop.color, {
      roughness: 0.24,
      emissive: prop.color,
      emissiveIntensity: 0.18,
    });
    const whiteMat = makeToonishMat(prop.secondaryColor || "#FFFFFF", {
      roughness: 0.2,
      emissive: "#FFFFFF",
      emissiveIntensity: 0.22,
    });

    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.022, 0.006, 10, 6), blueMat);
    clip.add(ring);
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const petal = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0048, 0.016, 4, 8),
        blueMat
      );
      petal.position.set(Math.cos(a) * 0.013, Math.sin(a) * 0.013, 0.003);
      petal.rotation.z = a + 0.55;
      clip.add(petal);
    }
    const center = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.008, 6), whiteMat);
    center.rotation.x = Math.PI / 2;
    center.position.z = 0.003;
    clip.add(center);
    return clip;
  }

  if (prop.kind === "claude_spark_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.086, 0.148, 0.078);
    clip.rotation.set(0.06, sideSign * 0.38, sideSign * -0.12);
    const sparkMat = makeToonishMat(prop.color, {
      roughness: 0.26,
      emissive: prop.color,
      emissiveIntensity: 0.2,
    });

    // Iconic 8-ray Anthropic/Claude starburst asterisk
    for (let i = 0; i < 4; i++) {
      const bar = new THREE.Mesh(
        new THREE.CapsuleGeometry(0.0046, 0.038, 4, 8),
        sparkMat
      );
      bar.rotation.z = (i * Math.PI) / 4;
      clip.add(bar);
    }
    const core = new THREE.Mesh(new THREE.SphereGeometry(0.009, 12, 10), sparkMat);
    core.scale.set(1, 1, 0.65);
    clip.add(core);
    return clip;
  }

  if (prop.kind === "glm_ring_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.088, 0.15, 0.076);
    clip.rotation.set(0.05, sideSign * 0.38, sideSign * -0.15);
    const ringMat = makeToonishMat(prop.color, {
      roughness: 0.2,
      metalness: 0.12,
      emissive: prop.color,
      emissiveIntensity: 0.24,
    });
    const innerMat = makeToonishMat(prop.secondaryColor || "#93D5FF", {
      roughness: 0.2,
      emissive: prop.secondaryColor || "#93D5FF",
      emissiveIntensity: 0.3,
    });
    const outer = new THREE.Mesh(new THREE.TorusGeometry(0.024, 0.0072, 12, 24), ringMat);
    const inner = new THREE.Mesh(new THREE.TorusGeometry(0.015, 0.0026, 8, 20), innerMat);
    inner.position.z = 0.003;
    clip.add(outer, inner);
    return clip;
  }

  if (prop.kind === "hex_clip") {
    const clip = new THREE.Group();
    clip.position.set(sideSign * 0.086, 0.146, 0.078);
    clip.rotation.set(0.06, sideSign * 0.4, sideSign * -0.16);
    const outerMat = makeToonishMat(prop.color, {
      roughness: 0.22,
      emissive: prop.color,
      emissiveIntensity: 0.18,
    });
    const innerMat = makeToonishMat(prop.secondaryColor || "#7DD3FC", {
      roughness: 0.2,
      emissive: prop.secondaryColor || "#7DD3FC",
      emissiveIntensity: 0.35,
    });
    const hex = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.008, 6), outerMat);
    hex.rotation.x = Math.PI / 2;
    const innerRing = new THREE.Mesh(new THREE.TorusGeometry(0.013, 0.0032, 8, 6), innerMat);
    innerRing.position.z = 0.005;
    clip.add(hex, innerRing);
    return clip;
  }

  return null;
}

function buildNeckScarf(
  prop: CharacterPropSpec,
  createdTextures: THREE.Texture[],
  handles: AnimatedCharacterProps
): THREE.Group {
  const scarf = new THREE.Group();
  const knitTex = createKnitTexture(
    prop.color,
    prop.secondaryColor || "#991B1B",
    createdTextures
  );
  const scarfMat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(knitTex ? "#FFFFFF" : prop.color),
    map: knitTex ?? undefined,
    roughness: 0.84,
    metalness: 0.02,
  });

  // Layered cozy red knitted collar wrap around neck
  const wrapLower = new THREE.Mesh(
    new THREE.TorusGeometry(0.078, 0.028, 16, 32),
    scarfMat
  );
  wrapLower.rotation.x = Math.PI / 2 + 0.08;
  wrapLower.position.set(0, -0.022, 0.008);
  scarf.add(wrapLower);

  const wrapUpper = new THREE.Mesh(
    new THREE.TorusGeometry(0.072, 0.024, 16, 32),
    scarfMat
  );
  wrapUpper.rotation.x = Math.PI / 2 - 0.06;
  wrapUpper.position.set(0, 0.005, 0.008);
  scarf.add(wrapUpper);

  // Knot at front-left of neck
  const knot = new THREE.Mesh(new THREE.SphereGeometry(0.032, 14, 12), scarfMat);
  knot.scale.set(1.25, 0.9, 0.9);
  knot.position.set(0.024, -0.028, 0.078);
  scarf.add(knot);

  // Two draped front scarf tails positioned clearly in front of the sweater
  const tails: THREE.Object3D[] = [];
  const makeTail = (
    x: number,
    y: number,
    z: number,
    length: number,
    width: number,
    rotZ: number
  ) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, z);
    pivot.rotation.set(-0.22, 0, rotZ);
    const panel = new THREE.Mesh(
      new THREE.BoxGeometry(width, length, 0.018),
      scarfMat
    );
    panel.position.y = -length / 2;
    pivot.add(panel);

    // Soft rounded end cap
    const tip = new THREE.Mesh(
      new THREE.CylinderGeometry(0.009, 0.009, width, 10),
      scarfMat
    );
    tip.rotation.z = Math.PI / 2;
    tip.position.y = -length;
    pivot.add(tip);
    tails.push(pivot);
    return pivot;
  };

  scarf.add(makeTail(0.032, -0.026, 0.106, 0.125, 0.054, 0.08));
  scarf.add(makeTail(0.004, -0.032, 0.098, 0.095, 0.046, -0.14));
  handles.scarfTails = tails;
  return scarf;
}

function buildTailProp(
  prop: CharacterPropSpec,
  handles: AnimatedCharacterProps
): THREE.Group {
  const root = new THREE.Group();
  root.position.set(0, 0.06, -0.07);

  const mainMat = makeToonishMat(prop.color, { roughness: 0.36 });
  const subMat = makeToonishMat(prop.secondaryColor || "#BFDBFE", {
    roughness: 0.4,
  });

  if (prop.kind === "whale_tail") {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-0.08, -0.02, -0.08),
      new THREE.Vector3(-0.22, -0.01, -0.06),
      new THREE.Vector3(-0.34, 0.05, 0.02),
    ]);
    const stem = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 20, 0.032, 12, false),
      mainMat
    );
    root.add(stem);

    const tipGroup = new THREE.Group();
    tipGroup.position.set(-0.34, 0.05, 0.02);
    tipGroup.rotation.set(0.1, 0.45, 0.35);

    // Forked whale flukes
    for (const s of [-1, 1]) {
      const fluke = new THREE.Mesh(
        new THREE.ConeGeometry(0.048, 0.135, 12),
        mainMat
      );
      fluke.scale.set(0.95, 1.0, 0.25);
      fluke.position.set(-0.05, s * 0.048, 0);
      fluke.rotation.z = s > 0 ? 0.62 : 2.52;
      tipGroup.add(fluke);
    }
    const bellyPatch = new THREE.Mesh(
      new THREE.SphereGeometry(0.03, 10, 10),
      subMat
    );
    bellyPatch.scale.set(1.2, 0.8, 0.5);
    tipGroup.add(bellyPatch);

    root.add(tipGroup);
    handles.tailRoot = root;
    handles.tailTip = tipGroup;
    return root;
  }

  if (prop.kind === "cat_tail") {
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.08, -0.04, -0.09),
      new THREE.Vector3(0.2, 0.02, -0.06),
      new THREE.Vector3(0.28, 0.14, 0.01),
      new THREE.Vector3(0.26, 0.23, 0.04),
    ]);
    const tailMesh = new THREE.Mesh(
      new THREE.TubeGeometry(curve, 24, 0.022, 12, false),
      mainMat
    );
    const tipBall = new THREE.Mesh(
      new THREE.SphereGeometry(0.024, 12, 10),
      subMat
    );
    tipBall.position.set(0.26, 0.23, 0.04);
    root.add(tailMesh, tipBall);
    handles.tailRoot = root;
    handles.tailTip = tipBall;
    return root;
  }

  // dragon_tail (ERNIE / 文心一言)
  const curve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.11, -0.05, -0.09),
    new THREE.Vector3(0.25, -0.06, -0.03),
    new THREE.Vector3(0.36, 0.03, 0.06),
  ]);
  const body = new THREE.Mesh(
    new THREE.TubeGeometry(curve, 24, 0.044, 12, false),
    mainMat
  );
  root.add(body);
  const fin = new THREE.Mesh(
    new THREE.ConeGeometry(0.042, 0.12, 10),
    subMat
  );
  fin.scale.set(0.85, 1.0, 0.3);
  fin.position.set(0.39, 0.06, 0.07);
  fin.rotation.z = -0.95;
  root.add(fin);
  handles.tailRoot = root;
  handles.tailTip = fin;
  return root;
}

/**
 * Applies a CharacterStyleSpec onto a loaded VRM scene:
 * 1. Luminance-preserving MToon/Standard texture recoloring for hair, eyes, brows, outfit, and skin
 * 2. Sculpted 3D bone-mounted character signature props (ears, horns, hairpins, tails, knitted scarf, chest badge)
 */
export function applyCharacterStyleToVrm(
  vrm: VRM,
  style: CharacterStyleSpec
): AnimatedCharacterProps {
  const createdTextures: THREE.Texture[] = [];
  const mountedObjects: THREE.Object3D[] = [];
  const handledMaterials = new Set<THREE.Material>();

  const handles: AnimatedCharacterProps = {
    leftEar: null,
    rightEar: null,
    tailRoot: null,
    tailTip: null,
    ahoge: null,
    scarfTails: [],
    dispose: () => {
      for (const obj of mountedObjects) {
        obj.parent?.remove(obj);
        obj.traverse((child) => {
          if (child instanceof THREE.Mesh) {
            child.geometry?.dispose();
            const mat = child.material;
            if (Array.isArray(mat)) {
              for (const m of mat) m?.dispose();
            } else {
              mat?.dispose();
            }
          }
        });
      }
      mountedObjects.length = 0;
      for (const tex of createdTextures) {
        tex.dispose();
      }
      createdTextures.length = 0;
    },
  };

  vrm.scene.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh || obj instanceof THREE.SkinnedMesh)) return;
    const materials = Array.isArray(obj.material)
      ? obj.material
      : [obj.material];

    for (const mat of materials) {
      if (!mat || handledMaterials.has(mat)) continue;
      handledMaterials.add(mat);

      const lower = (mat.name || "").toLowerCase();
      const m = mat as THREE.Material & {
        map?: THREE.Texture | null;
        shadeMultiplyTexture?: THREE.Texture | null;
        shadingToonyFactor?: number;
        shadingShiftFactor?: number;
        outlineWidthFactor?: number;
      };

      // Hide neck bow/tie if requested (e.g. for Doubao's knitted red scarf or streetwear tees)
      if (lower.includes("accessoryneck")) {
        if (style.outfit.hideNeckAccessory) {
          mat.visible = false;
          continue;
        }
        if (style.outfit.neckAccessoryColor && m.map) {
          const newMap = recolorSolidTexture(
            m.map,
            style.outfit.neckAccessoryColor,
            false,
            createdTextures
          );
          const newShade = m.shadeMultiplyTexture
            ? recolorSolidTexture(
                m.shadeMultiplyTexture,
                style.outfit.neckAccessoryColor,
                true,
                createdTextures
              )
            : null;
          setMToonTextures(mat, newMap, newShade);
          applyMaterialColorReset(mat, "#D8DFEE");
        }
        continue;
      }

      // Hair materials
      if (lower.includes("_hair") || lower.includes("hairback")) {
        const isBack = lower.includes("hairback");
        const groupIdx = parseHairGroupIndex(lower);
        const useSecondary =
          (isBack && Boolean(style.hair.backUsesSecondary)) ||
          (groupIdx !== null &&
            Boolean(style.hair.secondaryGroups?.includes(groupIdx)));

        if (m.map) {
          const newMap = recolorHairTexture(
            m.map,
            style.hair,
            useSecondary,
            false,
            createdTextures
          );
          const newShade = m.shadeMultiplyTexture
            ? recolorHairTexture(
                m.shadeMultiplyTexture,
                style.hair,
                useSecondary,
                true,
                createdTextures
              )
            : null;
          setMToonTextures(mat, newMap, newShade);
          applyMaterialColorReset(mat, "#DDE2EE", style.hair.shade);
        }
        continue;
      }

      // Eye iris
      if (lower.includes("eyeiris")) {
        if (m.map) {
          const newMap = recolorEyeIrisTexture(
            m.map,
            style.eyes,
            createdTextures
          );
          const newShade = m.shadeMultiplyTexture
            ? recolorEyeIrisTexture(
                m.shadeMultiplyTexture,
                style.eyes,
                createdTextures
              )
            : null;
          setMToonTextures(mat, newMap, newShade);
          applyMaterialColorReset(mat, "#E6EBF5");
        }
        continue;
      }

      // Eyebrows
      if (lower.includes("facebrow")) {
        if (m.map) {
          const newMap = recolorSolidTexture(
            m.map,
            style.brows.color,
            false,
            createdTextures
          );
          setMToonTextures(mat, newMap, null);
          applyMaterialColorReset(mat, "#D8DCE8");
        }
        continue;
      }

      // Tops (shirt / jacket / sweater)
      if (lower.includes("_tops_")) {
        if (m.map) {
          const uniformMix = style.outfit.uniformTopsMix ?? 0;
          const newMap = recolorClothTexture(
            m.map,
            style.outfit.topsPrimary,
            style.outfit.topsSecondary,
            style.outfit.topsAccent,
            uniformMix,
            false,
            createdTextures
          );
          const newShade = m.shadeMultiplyTexture
            ? recolorClothTexture(
                m.shadeMultiplyTexture,
                style.outfit.topsPrimary,
                style.outfit.topsSecondary,
                style.outfit.topsAccent,
                uniformMix,
                true,
                createdTextures
              )
            : null;
          setMToonTextures(mat, newMap, newShade);
          applyMaterialColorReset(mat, "#D8DCE6");
        }
        continue;
      }

      // Bottoms
      if (lower.includes("_bottoms_")) {
        if (m.map) {
          const newMap = recolorSolidTexture(
            m.map,
            style.outfit.bottomsColor,
            false,
            createdTextures
          );
          const newShade = m.shadeMultiplyTexture
            ? recolorSolidTexture(
                m.shadeMultiplyTexture,
                style.outfit.bottomsColor,
                true,
                createdTextures
              )
            : null;
          setMToonTextures(mat, newMap, newShade);
          applyMaterialColorReset(mat, "#D4D8E2");
        }
        continue;
      }

      // Shoes
      if (lower.includes("_shoes_")) {
        if (m.map) {
          const newMap = recolorClothTexture(
            m.map,
            style.outfit.shoesPrimary,
            style.outfit.shoesSecondary,
            undefined,
            0,
            false,
            createdTextures
          );
          setMToonTextures(mat, newMap, null);
          applyMaterialColorReset(mat, "#D4D8E2");
        }
        continue;
      }

      // Vinyl / clay-doll skin finish for Doubao
      if (style.skin?.mode === "vinyl_doll" && lower.includes("_skin")) {
        if (typeof m.shadingToonyFactor === "number") {
          m.shadingToonyFactor = 0.28;
        }
        if (typeof m.shadingShiftFactor === "number") {
          m.shadingShiftFactor = -0.14;
        }
        if (typeof m.outlineWidthFactor === "number") {
          m.outlineWidthFactor = Math.min(m.outlineWidthFactor, 0.0008);
        }
        if (style.skin.tint) {
          const colored = mat as THREE.Material & { color?: THREE.Color };
          colored.color?.set(style.skin.tint);
        }
        mat.needsUpdate = true;
      }
    }
  });

  // Mount sculpted 3D signature props onto normalized humanoid bones
  vrm.scene.updateMatrixWorld(true);
  const headNode = vrm.humanoid?.getNormalizedBoneNode("head");
  const neckNode = vrm.humanoid?.getNormalizedBoneNode("neck");
  const chestNode =
    vrm.humanoid?.getNormalizedBoneNode("upperChest") ??
    vrm.humanoid?.getNormalizedBoneNode("chest") ??
    vrm.humanoid?.getNormalizedBoneNode("spine");
  const hipsNode = vrm.humanoid?.getNormalizedBoneNode("hips");

  // Compute head scale consistently with accessory anchor
  let headScale = 1.0;
  if (headNode) {
    const box = new THREE.Box3().setFromObject(vrm.scene);
    const headPos = new THREE.Vector3();
    headNode.getWorldPosition(headPos);
    const headHeight = Math.max(0.17, Math.min(0.28, box.max.y - headPos.y));
    headScale = Math.max(0.86, Math.min(1.15, headHeight / 0.22));
  }

  let headAnchor: THREE.Group | null = null;
  let neckAnchor: THREE.Group | null = null;
  let chestAnchor: THREE.Group | null = null;
  let hipsAnchor: THREE.Group | null = null;

  for (const prop of style.props) {
    if (prop.kind === "red_scarf") {
      if (neckNode) {
        if (!neckAnchor) {
          neckAnchor = createCameraAlignedAnchor(neckNode, headScale);
          mountedObjects.push(neckAnchor);
        }
        neckAnchor.add(buildNeckScarf(prop, createdTextures, handles));
      }
      continue;
    }

    if (
      prop.kind === "whale_tail" ||
      prop.kind === "cat_tail" ||
      prop.kind === "dragon_tail"
    ) {
      if (hipsNode) {
        if (!hipsAnchor) {
          hipsAnchor = createCameraAlignedAnchor(hipsNode, 1.0);
          mountedObjects.push(hipsAnchor);
        }
        hipsAnchor.add(buildTailProp(prop, handles));
      }
      continue;
    }

    if (prop.kind === "chest_badge") {
      if (chestNode) {
        if (!chestAnchor) {
          chestAnchor = createCameraAlignedAnchor(chestNode, 1.0);
          mountedObjects.push(chestAnchor);
        }
        const badge = buildChestBadgeMesh(prop, createdTextures);
        if (badge) chestAnchor.add(badge);
      }
      continue;
    }

    // Head-mounted props (cat ears, devil horns, hairpins, ahoge)
    if (headNode) {
      if (!headAnchor) {
        headAnchor = createCameraAlignedAnchor(headNode, headScale);
        mountedObjects.push(headAnchor);
      }
      const mesh = buildHeadProp(prop, handles);
      if (mesh) headAnchor.add(mesh);
    }
  }

  return handles;
}
