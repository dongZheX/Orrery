import * as THREE from './three.module.min.js';

/**
 * Orrery Spatial macOS Desktop Diorama — Original 3D Interactive Software Architecture
 *
 * Directly visualizes what Orrery IS (zero abstract planets, zero server racks):
 * - Center: Floating chamfered macOS Workstation glass display with live multi-model UI + thinking timeline
 * - Right Wing (staggered 3D depth): 3 exploded Workbench glass sheets (Slides PPT, Self-Verifying Browser, OpenDesign)
 *   textured directly from real Orrery Retina captures!
 * - Foreground Right: Translucent floating 3D Desktop Companion card with live pixel-tight click-through hitbox wireframe
 *   & transparent pass-through click ray animation!
 * - Underneath (Exploded Cutaway): Brushed-titanium Rust + SQLite Local Vault housing 4 luminous data cartridges
 *   (Thinking+Messages, Artifact Versions+Checkpoints, Trajectory+Checklist, Auto-Dreaming DREAMS.md)
 * - Left Wing: Open RFC 4918 WebDAV Cloud Mirror (NAS / Nextcloud / OwnCloud / Alist / Nutstore) behind a
 *   macOS Keychain Privacy Shield that deflects API keys while letting clean snapshots pass.
 */

function createRoundedSlabGeometry(width, height, depth, radius = 0.2) {
  const shape = new THREE.Shape();
  const hw = width / 2;
  const hd = depth / 2;
  const r = Math.min(radius, hw * 0.45, hd * 0.45);
  shape.moveTo(-hw + r, -hd);
  shape.lineTo(hw - r, -hd);
  shape.quadraticCurveTo(hw, -hd, hw, -hd + r);
  shape.lineTo(hw, hd - r);
  shape.quadraticCurveTo(hw, hd, hw - r, hd);
  shape.lineTo(-hw + r, hd);
  shape.quadraticCurveTo(-hw, hd, -hw, hd - r);
  shape.lineTo(-hw, -hd + r);
  shape.quadraticCurveTo(-hw, -hd, -hw + r, -hd);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(0.03, height - 0.04),
    bevelEnabled: true,
    bevelSegments: 4,
    steps: 1,
    bevelSize: 0.025,
    bevelThickness: 0.02
  });
  geo.rotateX(-Math.PI / 2);
  geo.center();
  return geo;
}

function createStudioEnvironment(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x06070a);

  const strips = [
    { pos: [0, 12, 6], size: [20, 8], col: 0xf8f6f2 },
    { pos: [-11, 4, 4], size: [12, 5], col: 0x7cb8ff },
    { pos: [11, 5, 3], size: [12, 5], col: 0xf4a57a },
    { pos: [6, -3, 10], size: [10, 4], col: 0xf48fb1 },
    { pos: [-9, -3, -8], size: [10, 4], col: 0x34d399 }
  ];
  for (const s of strips) {
    const m = new THREE.Mesh(
      new THREE.PlaneGeometry(s.size[0], s.size[1]),
      new THREE.MeshBasicMaterial({ color: s.col })
    );
    m.position.set(s.pos[0], s.pos[1], s.pos[2]);
    m.lookAt(0, 0, 0);
    envScene.add(m);
  }

  const rt = pmrem.fromScene(envScene, 0.04);
  pmrem.dispose();
  return rt.texture;
}

function loadScreenTexture(url, fallbackDrawer) {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 640;
  const ctx = c.getContext('2d');
  if (fallbackDrawer) fallbackDrawer(ctx, 1024, 640);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;

  if (url) {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      ctx.clearRect(0, 0, 1024, 640);
      ctx.drawImage(img, 0, 0, 1024, 640);
      tex.needsUpdate = true;
    };
    img.src = url;
  }
  return tex;
}

function drawMainWorkstationUI(ctx, w, h) {
  // Crisp native macOS Orrery dark-mode workstation canvas with live Thinking + Tool Timeline + Multi-Model bar
  ctx.fillStyle = '#0d0f16';
  ctx.fillRect(0, 0, w, h);

  // macOS top bar
  ctx.fillStyle = '#141722';
  ctx.fillRect(0, 0, w, 46);
  ctx.fillStyle = 'rgba(255,255,255,0.08)';
  ctx.fillRect(0, 46, w, 1.5);
  ['#ef4444', '#f59e0b', '#10b981'].forEach((col, i) => {
    ctx.fillStyle = col;
    ctx.beginPath();
    ctx.arc(24 + i * 20, 23, 6, 0, Math.PI * 2);
    ctx.fill();
  });

  // Model selector pill in titlebar
  ctx.fillStyle = 'rgba(217,119,87,0.18)';
  ctx.beginPath();
  ctx.roundRect(102, 10, 345, 26, 13);
  ctx.fill();
  ctx.font = '600 13.5px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f2a07b';
  ctx.fillText('Claude · OpenAI · Qwen · DeepSeek · Ollama', 116, 28);

  // KV-Cache badge on right
  ctx.fillStyle = 'rgba(52,211,153,0.16)';
  ctx.beginPath();
  ctx.roundRect(790, 10, 212, 26, 13);
  ctx.fill();
  ctx.fillStyle = '#34d399';
  ctx.fillText('KV-CACHE 94.6% HIT', 814, 28);

  // Left sidebar
  ctx.fillStyle = '#11131c';
  ctx.fillRect(0, 48, 224, h - 48);
  ctx.fillStyle = 'rgba(255,255,255,0.07)';
  ctx.fillRect(224, 48, 1.5, h - 48);

  const navItems = ['+ 新建对话', '项目 & 文件夹', 'Artifacts 产物库', 'OpenDesign 画布', '定时任务', 'MCP / 23 Skills'];
  ctx.font = '500 14.5px -apple-system, "PingFang SC", sans-serif';
  navItems.forEach((txt, i) => {
    ctx.fillStyle = i === 0 ? '#f6f4f0' : '#969bae';
    ctx.fillText(txt, 22, 86 + i * 36);
  });

  // Companion sidebar card
  ctx.fillStyle = 'rgba(232,121,160,0.12)';
  ctx.beginPath();
  ctx.roundRect(16, 320, 192, 74, 12);
  ctx.fill();
  ctx.strokeStyle = 'rgba(232,121,160,0.35)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.fillStyle = '#fbcfe8';
  ctx.font = '600 14px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('私人伴侣 · 3D 悬浮中', 28, 349);
  ctx.fillStyle = '#a7a9b6';
  ctx.font = '400 12px "JetBrains Mono", monospace';
  ctx.fillText('Lv.18 · 永恒单会话', 28, 376);

  // WebDAV synced indicator at sidebar bottom
  ctx.fillStyle = '#34d399';
  ctx.font = '500 12px "JetBrains Mono", monospace';
  ctx.fillText('● WebDAV Synced · 100%', 22, h - 24);

  // Main chat pane: Thinking Chain + Live Tool Call Process Timeline + Assistant Response
  const cx = 256;
  // User prompt bubble
  ctx.fillStyle = '#1a1e2c';
  ctx.beginPath();
  ctx.roundRect(cx + 210, 74, 526, 46, 14);
  ctx.fill();
  ctx.fillStyle = '#f6f4f0';
  ctx.font = '500 15px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('帮我重构同步模块、生成汇报 PPT，并用内置浏览器自检效果', cx + 230, 102);

  // Thinking block card (persisted in SQLite!)
  ctx.fillStyle = 'rgba(167,139,250,0.11)';
  ctx.beginPath();
  ctx.roundRect(cx, 140, 736, 106, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(167,139,250,0.34)';
  ctx.stroke();
  ctx.fillStyle = '#c4b5fd';
  ctx.font = '600 13.5px "JetBrains Mono", monospace';
  ctx.fillText('◇ THINKING PROCESS · 2.4s · SAVED IN SQLITE', cx + 18, 168);
  ctx.fillStyle = '#b4b8cb';
  ctx.font = '400 13.5px "JetBrains Mono", monospace';
  ctx.fillText('1. Export artifact_versions, checkpoints, trajectory & checklist', cx + 18, 198);
  ctx.fillText('2. Redact API keys via macOS Keychain before WebDAV PUT', cx + 18, 224);

  // Live Tool-Call Process Timeline
  ctx.fillStyle = '#131622';
  ctx.beginPath();
  ctx.roundRect(cx, 264, 736, 176, 14);
  ctx.fill();
  ctx.strokeStyle = 'rgba(255,255,255,0.1)';
  ctx.stroke();
  ctx.fillStyle = '#f2a07b';
  ctx.font = '600 13px "JetBrains Mono", monospace';
  ctx.fillText('▸ LIVE TOOL-CALL TIMELINE (4 STEPS · 0 ERRORS)', cx + 18, 292);

  const tools = [
    ['#34d399', '✓', 'workspace_edit_file', 'crates/sync/src/lib.rs (+383/-38)', '140ms'],
    ['#34d399', '✓', 'slides_upsert_page', 'Q4 Architecture Review (4/4 排版正常)', '210ms'],
    ['#34d399', '✓', 'browser_inspect', 'http://127.0.0.1:4180 · 12/12 visual checks', '320ms'],
    ['#60a5fa', '●', 'webdav_sync', 'RFC 4918 WebDAV · 10 domains mirrored', 'LIVE']
  ];
  tools.forEach(([col, icon, name, desc, ms], i) => {
    const ty = 324 + i * 28;
    ctx.fillStyle = col;
    ctx.font = '600 13px "JetBrains Mono", monospace';
    ctx.fillText(`${icon} ${name}`, cx + 20, ty);
    ctx.fillStyle = '#9ea4b8';
    ctx.font = '400 12.5px "JetBrains Mono", monospace';
    ctx.fillText(desc, cx + 216, ty);
    ctx.fillStyle = col;
    ctx.fillText(ms, cx + 662, ty);
  });

  // Assistant crisp output + composer at bottom
  ctx.fillStyle = '#f6f4f0';
  ctx.font = '500 15.5px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('全部 144 项测试已通过，右侧工作台已同步打开 16:9 幻灯片与实时预览。', cx + 4, 480);

  // Composer input bar
  ctx.fillStyle = '#151824';
  ctx.beginPath();
  ctx.roundRect(cx, 520, 736, 84, 16);
  ctx.fill();
  ctx.strokeStyle = 'rgba(242,160,123,0.34)';
  ctx.stroke();
  ctx.fillStyle = '#73798e';
  ctx.font = '400 14.5px -apple-system, "PingFang SC", sans-serif';
  ctx.fillText('输入指令，或按 ⌘\\ 展开右侧创作工坊 · 支持中途 Steer 插入引导...', cx + 20, 558);
  ctx.fillStyle = '#d97757';
  ctx.beginPath();
  ctx.roundRect(cx + 642, 540, 76, 36, 18);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.font = '600 13px -apple-system, sans-serif';
  ctx.fillText('发送 ↵', cx + 660, 563);
}

function drawOpenDesignFallback(ctx, w, h) {
  ctx.fillStyle = '#11121a';
  ctx.fillRect(0, 0, w, h);
  ctx.fillStyle = '#1a1c28';
  ctx.fillRect(0, 0, w, 50);
  ctx.fillStyle = '#f2a07b';
  ctx.font = '600 22px "JetBrains Mono", monospace';
  ctx.fillText('OPENDESIGN CANVAS · 5 ARTBOARDS · 4-PANELIST JURY', 28, 33);
  const cards = [
    { x: 36, y: 82, w: 452, h: 516, accent: '#d97757', title: 'Landing Hero · Editorial' },
    { x: 528, y: 82, w: 458, h: 246, accent: '#e879a0', title: 'Design Tokens & Contrast' },
    { x: 528, y: 352, w: 458, h: 246, accent: '#34d399', title: 'Jury Score: 96 / 100 PASS' }
  ];
  for (const cd of cards) {
    ctx.fillStyle = '#181a24';
    ctx.beginPath();
    ctx.roundRect(cd.x, cd.y, cd.w, cd.h, 18);
    ctx.fill();
    ctx.strokeStyle = cd.accent;
    ctx.lineWidth = 2.5;
    ctx.stroke();
    ctx.fillStyle = cd.accent;
    ctx.fillRect(cd.x + 24, cd.y + 24, 72, 8);
    ctx.fillStyle = '#f6f4f0';
    ctx.font = '600 24px -apple-system, sans-serif';
    ctx.fillText(cd.title, cd.x + 24, cd.y + 72);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(cd.x + 24, cd.y + 102, cd.w - 48, cd.h - 134);
  }
}

function createCompanionFloatingTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 512;
  const ctx = c.getContext('2d');
  ctx.clearRect(0, 0, 512, 512);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;

  const img = new Image();
  img.crossOrigin = 'anonymous';
  img.onload = () => {
    ctx.clearRect(0, 0, 512, 512);
    // Soft translucent glass halo behind real 3D floating companion capture
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(18, 18, 476, 476, 44);
    ctx.fillStyle = 'rgba(252, 248, 246, 0.94)';
    ctx.fill();
    ctx.clip();
    const scale = Math.min(460 / img.width, 460 / img.height);
    const dw = img.width * scale;
    const dh = img.height * scale;
    ctx.drawImage(img, (512 - dw) / 2, (512 - dh) / 2, dw, dh);
    ctx.restore();

    // Subtle rose rim highlight
    ctx.strokeStyle = 'rgba(232, 121, 160, 0.72)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(18, 18, 476, 476, 44);
    ctx.stroke();
    tex.needsUpdate = true;
  };
  img.src = 'assets/companion-3d-floating.png';
  return tex;
}

function createCartridgeLabelTexture(title, sub, accentHex) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 192;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#131620';
  ctx.fillRect(0, 0, 512, 192);
  ctx.fillStyle = accentHex;
  ctx.fillRect(0, 0, 14, 192);
  ctx.font = '600 30px "JetBrains Mono", monospace';
  ctx.fillStyle = '#f6f4f0';
  ctx.fillText(title, 34, 82);
  ctx.font = '500 22px "JetBrains Mono", monospace';
  ctx.fillStyle = accentHex;
  ctx.fillText(sub, 34, 134);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWebDavTexture() {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 384;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#0d1514';
  ctx.fillRect(0, 0, 512, 384);
  ctx.strokeStyle = 'rgba(52,211,153,0.45)';
  ctx.lineWidth = 4;
  ctx.strokeRect(10, 10, 492, 364);

  ctx.fillStyle = '#34d399';
  ctx.font = '700 26px "JetBrains Mono", monospace';
  ctx.fillText('OPEN WEBDAV · RFC 4918', 34, 62);

  const hosts = [
    '● Nextcloud / OwnCloud',
    '● Synology / QNAP NAS',
    '● Alist / Self-Hosted DAV',
    '● Nutstore (坚果云) & Any DAV'
  ];
  ctx.font = '500 21px "JetBrains Mono", monospace';
  hosts.forEach((h, i) => {
    ctx.fillStyle = '#d1fae5';
    ctx.fillText(h, 34, 128 + i * 48);
  });

  ctx.fillStyle = 'rgba(52,211,153,0.16)';
  ctx.fillRect(30, 314, 452, 42);
  ctx.fillStyle = '#6ee7b7';
  ctx.font = '600 18px "JetBrains Mono", monospace';
  ctx.fillText('10 DOMAINS · ETAG + TOMBSTONE MERGE', 46, 341);

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export function initOrrery3D({ canvas, wrap, pinsLayer, onSelectScene, onInitError }) {
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'high-performance'
    });
  } catch (err) {
    if (onInitError) onInitError(err);
    return null;
  }

  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.22;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));

  const scene = new THREE.Scene();
  scene.environment = createStudioEnvironment(renderer);

  const camera = new THREE.PerspectiveCamera(34, 16 / 9, 0.1, 140);

  // Studio Architectural Lighting
  scene.add(new THREE.AmbientLight(0xd8dde8, 0.42));

  const keyLight = new THREE.DirectionalLight(0xfff7ee, 2.2);
  keyLight.position.set(7, 13, 11);
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(0x88b8ff, 0.9);
  fillLight.position.set(-10, 6, 6);
  scene.add(fillLight);

  const warmUnderLight = new THREE.PointLight(0xd97757, 14, 15, 1.6);
  warmUnderLight.position.set(0, -2.0, 1.5);
  scene.add(warmUnderLight);

  const companionGlow = new THREE.PointLight(0xe879a0, 10, 11, 1.8);
  companionGlow.position.set(3.2, -0.3, 2.4);
  scene.add(companionGlow);

  const webdavGlow = new THREE.PointLight(0x34d399, 10, 12, 1.8);
  webdavGlow.position.set(-5.8, -0.8, 0.2);
  scene.add(webdavGlow);

  // Subtle architectural studio floor grid (gives clear grounded spatial depth)
  const floorGrid = new THREE.GridHelper(24, 24, 0x262938, 0x141620);
  floorGrid.position.y = -3.0;
  floorGrid.material.transparent = true;
  floorGrid.material.opacity = 0.38;
  scene.add(floorGrid);

  const clickTargets = [];
  function markClickable(obj, targetScene) {
    obj.traverse(ch => {
      if (ch.isMesh) {
        ch.userData.sceneTarget = targetScene;
        clickTargets.push(ch);
      }
    });
  }

  const bezelMat = new THREE.MeshStandardMaterial({
    color: 0x202430,
    metalness: 0.84,
    roughness: 0.24
  });

  // =========================================================================
  // 1. CENTERPIECE: FLOATING MACOS ORRERY MAIN WORKSTATION WINDOW
  // =========================================================================
  const desktopGroup = new THREE.Group();
  desktopGroup.position.set(-0.35, 0.85, 0);
  scene.add(desktopGroup);

  const mainFrame = new THREE.Mesh(
    createRoundedSlabGeometry(5.6, 0.14, 3.55, 0.18),
    bezelMat
  );
  mainFrame.rotation.x = Math.PI / 2;
  desktopGroup.add(mainFrame);

  // Thin terracotta brushed edge highlight along top of macOS window
  const mainAccent = new THREE.Mesh(
    new THREE.BoxGeometry(5.1, 0.032, 0.04),
    new THREE.MeshStandardMaterial({
      color: 0xf2a07b,
      emissive: 0xd97757,
      emissiveIntensity: 1.25,
      roughness: 0.2
    })
  );
  mainAccent.position.set(0, 1.79, 0.06);
  desktopGroup.add(mainAccent);

  const mainTex = loadScreenTexture(null, drawMainWorkstationUI);
  const mainScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(5.36, 3.34),
    new THREE.MeshStandardMaterial({
      map: mainTex,
      emissiveMap: mainTex,
      emissive: 0xffffff,
      emissiveIntensity: 0.72,
      roughness: 0.16,
      metalness: 0.08
    })
  );
  mainScreen.position.z = 0.085;
  desktopGroup.add(mainScreen);
  markClickable(desktopGroup, 'overview');

  // =========================================================================
  // 2. RIGHT WING: EXPLODED 3-LAYER WORKBENCH GLASS SHEETS (REAL RETINA UI!)
  // =========================================================================
  const workbenchGroup = new THREE.Group();
  workbenchGroup.position.set(4.15, 0.95, -0.55);
  scene.add(workbenchGroup);

  const wbSpecs = [
    {
      name: 'slides',
      url: 'assets/workbench-slides.png',
      accent: 0xd97757,
      compactPos: [-0.25, 0.28, -0.75],
      expandedPos: [-0.85, 0.48, -1.15],
      rotY: -0.34
    },
    {
      name: 'browser',
      url: 'assets/workbench-browser.png',
      accent: 0x34d399,
      compactPos: [0.05, 0.0, 0.0],
      expandedPos: [0.15, 0.02, 0.08],
      rotY: -0.26
    },
    {
      name: 'design',
      url: null,
      fallback: drawOpenDesignFallback,
      accent: 0xe879a0,
      compactPos: [0.35, -0.26, 0.72],
      expandedPos: [1.05, -0.38, 1.22],
      rotY: -0.18
    }
  ];

  const wbLayers = [];
  for (const spec of wbSpecs) {
    const g = new THREE.Group();
    const frame = new THREE.Mesh(
      createRoundedSlabGeometry(3.25, 0.09, 2.08, 0.14),
      new THREE.MeshPhysicalMaterial({
        color: 0x1b1e29,
        metalness: 0.72,
        roughness: 0.18,
        clearcoat: 1.0
      })
    );
    frame.rotation.x = Math.PI / 2;
    g.add(frame);

    const tex = loadScreenTexture(spec.url, spec.fallback);
    const screen = new THREE.Mesh(
      new THREE.PlaneGeometry(3.08, 1.92),
      new THREE.MeshStandardMaterial({
        map: tex,
        emissiveMap: tex,
        emissive: 0xffffff,
        emissiveIntensity: 0.72,
        roughness: 0.18,
        metalness: 0.06
      })
    );
    screen.position.z = 0.058;
    g.add(screen);

    const rim = new THREE.Mesh(
      new THREE.BoxGeometry(2.7, 0.026, 0.03),
      new THREE.MeshStandardMaterial({
        color: spec.accent,
        emissive: spec.accent,
        emissiveIntensity: 1.35
      })
    );
    rim.position.set(0, 1.05, 0.04);
    g.add(rim);

    g.position.set(spec.compactPos[0], spec.compactPos[1], spec.compactPos[2]);
    g.rotation.y = spec.rotY;
    workbenchGroup.add(g);
    wbLayers.push({ group: g, spec });
  }
  markClickable(workbenchGroup, 'workbench');

  // =========================================================================
  // 3. FOREGROUND: FLOATING 3D COMPANION + PIXEL-TIGHT CLICK-THROUGH DEMO
  // =========================================================================
  const companionGroup = new THREE.Group();
  companionGroup.position.set(2.45, -0.55, 2.35);
  companionGroup.rotation.y = -0.22;
  scene.add(companionGroup);

  // Outer transparent window bounds (shows the click-through transparent zone!)
  const passZoneMat = new THREE.MeshPhysicalMaterial({
    color: 0x60a5fa,
    transparent: true,
    opacity: 0.05,
    roughness: 0.12,
    side: THREE.DoubleSide
  });
  const passZone = new THREE.Mesh(new THREE.PlaneGeometry(2.75, 2.75), passZoneMat);
  passZone.position.z = -0.04;
  companionGroup.add(passZone);

  const passEdgeMat = new THREE.LineBasicMaterial({
    color: 0x60a5fa,
    transparent: true,
    opacity: 0.25
  });
  const passEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(2.75, 2.75)),
    passEdgeMat
  );
  passEdge.position.z = -0.04;
  companionGroup.add(passEdge);

  // Actual floating 3D Companion card (real capture!)
  const petCard = new THREE.Mesh(
    new THREE.PlaneGeometry(1.92, 1.92),
    new THREE.MeshStandardMaterial({
      map: createCompanionFloatingTexture(),
      emissiveMap: createCompanionFloatingTexture(),
      emissive: 0xffffff,
      emissiveIntensity: 0.42,
      transparent: true,
      roughness: 0.2,
      side: THREE.DoubleSide
    })
  );
  petCard.position.z = 0.02;
  companionGroup.add(petCard);

  // Tight interactive hitbox highlight around the companion (lights up emerald in 'companion' scene!)
  const hitboxMat = new THREE.LineBasicMaterial({
    color: 0x34d399,
    transparent: true,
    opacity: 0.45
  });
  const hitboxEdge = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.PlaneGeometry(1.76, 1.78)),
    hitboxMat
  );
  hitboxEdge.position.z = 0.05;
  companionGroup.add(hitboxEdge);

  // Animated pass-through click ray piercing the transparent margin straight into the desktop behind!
  const clickRayMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.0
  });
  const clickRay = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 2.4, 10), clickRayMat);
  clickRay.rotation.x = Math.PI / 2;
  clickRay.position.set(-1.12, 0.72, -1.05);
  companionGroup.add(clickRay);

  const clickPulseMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    transparent: true,
    opacity: 0.0,
    side: THREE.DoubleSide
  });
  const clickPulse = new THREE.Mesh(new THREE.RingGeometry(0.14, 0.22, 32), clickPulseMat);
  clickPulse.position.set(-1.12, 0.72, -0.02);
  companionGroup.add(clickPulse);
  markClickable(companionGroup, 'companion');

  // =========================================================================
  // 4. UNDERNEATH: LOCAL-FIRST RUST + SQLITE VAULT & 4 DATA CARTRIDGES
  // =========================================================================
  const vaultGroup = new THREE.Group();
  vaultGroup.position.set(-0.35, -2.08, 0.05);
  scene.add(vaultGroup);

  const vaultBase = new THREE.Mesh(
    createRoundedSlabGeometry(5.55, 0.34, 2.75, 0.22),
    new THREE.MeshStandardMaterial({
      color: 0x261d1c,
      metalness: 0.84,
      roughness: 0.28,
      emissive: 0x2a120a,
      emissiveIntensity: 0.45
    })
  );
  vaultGroup.add(vaultBase);

  const vaultStrip = new THREE.Mesh(
    new THREE.BoxGeometry(4.8, 0.05, 0.05),
    new THREE.MeshStandardMaterial({
      color: 0xf2a07b,
      emissive: 0xd97757,
      emissiveIntensity: 1.45
    })
  );
  vaultStrip.position.set(0, 0.02, 1.38);
  vaultGroup.add(vaultStrip);

  // 4 Labeled Data Cartridges representing 100% session recovery
  const cartridgeSpecs = [
    { x: -1.92, title: 'THINKING', sub: 'Messages + Tools', col: '#a78bfa' },
    { x: -0.64, title: 'VERSIONS', sub: 'Artifacts + Checkpts', col: '#f2a07b' },
    { x: 0.64, title: 'TRAJECTORY', sub: 'Harness + Checklist', col: '#60a5fa' },
    { x: 1.92, title: 'DREAMS.md', sub: 'Auto-Dreaming Vault', col: '#e879a0' }
  ];
  const cartridges = [];
  for (const cs of cartridgeSpecs) {
    const cg = new THREE.Group();
    const block = new THREE.Mesh(
      createRoundedSlabGeometry(1.16, 0.36, 1.55, 0.1),
      new THREE.MeshStandardMaterial({
        color: 0x171a24,
        metalness: 0.72,
        roughness: 0.25
      })
    );
    cg.add(block);

    const labelPlane = new THREE.Mesh(
      new THREE.PlaneGeometry(1.06, 0.42),
      new THREE.MeshStandardMaterial({
        map: createCartridgeLabelTexture(cs.title, cs.sub, cs.col),
        emissiveMap: createCartridgeLabelTexture(cs.title, cs.sub, cs.col),
        emissive: 0xffffff,
        emissiveIntensity: 0.75,
        roughness: 0.2
      })
    );
    labelPlane.rotation.x = -Math.PI / 2;
    labelPlane.position.y = 0.195;
    cg.add(labelPlane);

    const led = new THREE.Mesh(
      new THREE.BoxGeometry(0.86, 0.04, 0.04),
      new THREE.MeshStandardMaterial({
        color: cs.col,
        emissive: cs.col,
        emissiveIntensity: 1.6
      })
    );
    led.position.set(0, 0.02, 0.78);
    cg.add(led);

    cg.position.set(cs.x, 0.34, 0.15);
    vaultGroup.add(cg);
    cartridges.push({ group: cg, baseY: 0.34 });
  }
  markClickable(vaultGroup, 'vault');

  // =========================================================================
  // 5. LEFT WING: OPEN RFC 4918 WEBDAV CLOUD + MACOS KEYCHAIN PRIVACY SHIELD
  // =========================================================================
  const webdavGroup = new THREE.Group();
  webdavGroup.position.set(-5.95, -0.55, 0.15);
  webdavGroup.rotation.y = 0.34;
  scene.add(webdavGroup);

  const webdavChassis = new THREE.Mesh(
    createRoundedSlabGeometry(2.85, 0.16, 2.2, 0.16),
    new THREE.MeshStandardMaterial({
      color: 0x142220,
      metalness: 0.76,
      roughness: 0.24
    })
  );
  webdavChassis.rotation.x = Math.PI / 2;
  webdavGroup.add(webdavChassis);

  const webdavScreen = new THREE.Mesh(
    new THREE.PlaneGeometry(2.68, 2.02),
    new THREE.MeshStandardMaterial({
      map: createWebDavTexture(),
      emissiveMap: createWebDavTexture(),
      emissive: 0xffffff,
      emissiveIntensity: 0.76,
      roughness: 0.2
    })
  );
  webdavScreen.position.z = 0.095;
  webdavGroup.add(webdavScreen);
  markClickable(webdavGroup, 'webdav');

  // Translucent Keychain Shield Glass Pane between Local Vault and Open WebDAV
  const shieldGroup = new THREE.Group();
  shieldGroup.position.set(-3.85, -0.78, 0.15);
  shieldGroup.rotation.y = 0.16;
  scene.add(shieldGroup);

  const shieldGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0xf43f5e,
    transparent: true,
    opacity: 0.08,
    roughness: 0.14,
    side: THREE.DoubleSide
  });
  shieldGroup.add(new THREE.Mesh(new THREE.BoxGeometry(0.06, 2.85, 2.45), shieldGlassMat));

  const shieldEdgeMat = new THREE.LineBasicMaterial({
    color: 0xfb7185,
    transparent: true,
    opacity: 0.32
  });
  shieldGroup.add(
    new THREE.LineSegments(
      new THREE.EdgesGeometry(new THREE.BoxGeometry(0.06, 2.85, 2.45)),
      shieldEdgeMat
    )
  );

  // =========================================================================
  // 3D LUMINOUS DATA CONDUITS (CLEAN ARCHITECTURAL BUSES)
  // =========================================================================
  const conduits = [];
  function addConduit(id, pts, colorHex, count = 3, speed = 0.42) {
    const curve = new THREE.CatmullRomCurve3(pts.map(p => new THREE.Vector3(p[0], p[1], p[2])));
    const tubeMat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.28
    });
    const tube = new THREE.Mesh(new THREE.TubeGeometry(curve, 36, 0.022, 8, false), tubeMat);
    scene.add(tube);

    const beads = [];
    const geo = new THREE.SphereGeometry(0.06, 10, 10);
    const mat = new THREE.MeshBasicMaterial({ color: colorHex });
    for (let i = 0; i < count; i++) {
      const m = new THREE.Mesh(geo, mat);
      scene.add(m);
      beads.push({ mesh: m, offset: i / count });
    }
    const rec = { id, curve, tubeMat, beads, speed };
    conduits.push(rec);
    return rec;
  }

  addConduit('desktop_vault', [[-0.35, -0.9, 0.05], [-0.35, -1.35, 0.05], [-0.35, -1.78, 0.05]], 0xf2a07b, 3, 0.55);
  addConduit('desktop_wb', [[2.42, 0.9, -0.05], [3.05, 0.92, -0.28], [3.55, 0.95, -0.45]], 0xf59e0b, 3, 0.44);
  addConduit('desktop_pet', [[1.15, -0.1, 0.15], [1.75, -0.35, 1.15], [2.1, -0.5, 2.0]], 0xe879a0, 3, 0.46);
  addConduit('vault_webdav', [[-3.12, -1.75, 0.1], [-3.85, -1.15, 0.15], [-4.72, -0.72, 0.18]], 0x34d399, 4, 0.5);

  // Crimson API-Key particles deflecting off the Keychain Shield in 'webdav' mode
  const keyDeflects = [];
  for (let i = 0; i < 3; i++) {
    const m = new THREE.Mesh(
      new THREE.OctahedronGeometry(0.08, 0),
      new THREE.MeshBasicMaterial({ color: 0xfb7185 })
    );
    m.visible = false;
    scene.add(m);
    keyDeflects.push({ mesh: m, offset: i / 3 });
  }

  // =========================================================================
  // CLICKABLE GLASS CALLOUT PINS
  // =========================================================================
  const PIN_SPECS = [
    { id: 'overview', sceneTarget: 'overview', pos: new THREE.Vector3(-0.35, 2.82, 0.08), dot: '#f2a07b', title: 'ORRERY WORKSTATION', sub: 'MULTI-MODEL · THINKING + TOOLS' },
    { id: 'workbench', sceneTarget: 'workbench', pos: new THREE.Vector3(4.35, 2.38, -0.45), dot: '#f59e0b', title: 'CREATIVE WORKBENCH', sub: 'SLIDES · BROWSER · OPENDESIGN' },
    { id: 'companion', sceneTarget: 'companion', pos: new THREE.Vector3(2.55, 0.85, 2.35), dot: '#e879a0', title: '3D FLOATING COMPANION', sub: '18 ACTIONS · CLICK-THROUGH' },
    { id: 'vault', sceneTarget: 'vault', pos: new THREE.Vector3(-0.35, -2.55, 1.38), dot: '#a78bfa', title: 'RUST + SQLITE VAULT', sub: 'THINKING · VERSIONS · DREAMS.md' },
    { id: 'webdav', sceneTarget: 'webdav', pos: new THREE.Vector3(-5.95, 0.88, 0.18), dot: '#34d399', title: 'OPEN WEBDAV SYNC', sub: 'NAS · NEXTCLOUD · ANY RFC 4918' },
    { id: 'shield', sceneTarget: 'webdav', pos: new THREE.Vector3(-3.85, 0.92, 0.18), dot: '#fb7185', title: 'MACOS KEYCHAIN SHIELD', sub: '0 API KEYS UPLOADED' }
  ];

  pinsLayer.innerHTML = '';
  const pinEls = {};
  for (const ps of PIN_SPECS) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'pin-3d';
    btn.innerHTML = `
      <div class="pin-row"><span class="pin-dot" style="background:${ps.dot}"></span><span class="pin-t">${ps.title}</span></div>
      <div class="pin-sub">${ps.sub}</div>
    `;
    btn.addEventListener('click', e => {
      e.stopPropagation();
      setSceneMode(ps.sceneTarget);
      if (onSelectScene) onSelectScene(ps.sceneTarget);
    });
    pinsLayer.appendChild(btn);
    pinEls[ps.id] = { el: btn, spec: ps };
  }

  // =========================================================================
  // CAMERA DIRECTOR PRESETS & RAYCAST CLICK-TO-INSPECT
  // =========================================================================
  const PRESETS = {
    overview: {
      theta: 0.18, phi: 0.22, radius: 15.0, lookAt: [-0.25, 0.05, 0.2],
      focus: ['overview', 'workbench', 'companion', 'vault', 'webdav']
    },
    workbench: {
      theta: -0.34, phi: 0.14, radius: 8.8, lookAt: [3.65, 0.72, -0.35],
      focus: ['workbench', 'overview']
    },
    companion: {
      theta: 0.34, phi: 0.14, radius: 6.8, lookAt: [2.15, -0.35, 1.95],
      focus: ['companion', 'overview']
    },
    vault: {
      theta: 0.14, phi: 0.42, radius: 9.4, lookAt: [-0.35, -1.52, 0.25],
      focus: ['vault', 'overview']
    },
    webdav: {
      theta: -0.44, phi: 0.18, radius: 9.8, lookAt: [-4.15, -0.68, 0.15],
      focus: ['webdav', 'shield', 'vault']
    }
  };

  let activeScene = 'overview';
  let userDragged = false;
  let dragging = false;
  let downX = 0, downY = 0, lastX = 0, lastY = 0;

  const cur = { theta: 0.18, phi: 0.22, radius: 15.0, lx: -0.25, ly: 0.05, lz: 0.2 };
  const tgt = { theta: 0.18, phi: 0.22, radius: 15.0, lx: -0.25, ly: 0.05, lz: 0.2 };

  function setSceneMode(mode) {
    activeScene = mode;
    userDragged = false;
    const p = PRESETS[mode] || PRESETS.overview;
    tgt.theta = p.theta;
    tgt.phi = p.phi;
    tgt.radius = p.radius;
    tgt.lx = p.lookAt[0];
    tgt.ly = p.lookAt[1];
    tgt.lz = p.lookAt[2];
  }

  function resetCamera() {
    setSceneMode(activeScene);
  }

  const raycaster = new THREE.Raycaster();
  const pointerNdc = new THREE.Vector2();

  wrap.addEventListener('pointerdown', e => {
    if (e.target.closest('button')) return;
    dragging = true;
    downX = lastX = e.clientX;
    downY = lastY = e.clientY;
    wrap.setPointerCapture(e.pointerId);
  });
  wrap.addEventListener('pointermove', e => {
    if (!dragging) return;
    const dx = e.clientX - lastX;
    const dy = e.clientY - lastY;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 5) userDragged = true;
    lastX = e.clientX;
    lastY = e.clientY;
    tgt.theta -= dx * 0.006;
    tgt.phi = Math.max(-0.08, Math.min(0.85, tgt.phi + dy * 0.005));
  });
  wrap.addEventListener('pointerup', e => {
    if (!dragging) return;
    dragging = false;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) <= 5) {
      const rect = wrap.getBoundingClientRect();
      pointerNdc.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
      raycaster.setFromCamera(pointerNdc, camera);
      const hits = raycaster.intersectObjects(clickTargets, false);
      if (hits.length > 0 && hits[0].object.userData.sceneTarget) {
        const target = hits[0].object.userData.sceneTarget;
        setSceneMode(target);
        if (onSelectScene) onSelectScene(target);
      }
    }
  });
  wrap.addEventListener('pointercancel', () => { dragging = false; });

  function handleResize() {
    const rect = wrap.getBoundingClientRect();
    const w = Math.max(1, rect.width);
    const h = Math.max(1, rect.height);
    camera.aspect = w / h;
    camera.fov = camera.aspect < 1.15 ? 45 : 34;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
  }
  handleResize();
  window.addEventListener('resize', handleResize);

  const tmpVec = new THREE.Vector3();
  let prevMs = performance.now();

  function animate(nowMs) {
    const t = nowMs * 0.001;
    const dt = Math.min(0.05, Math.max(0.001, (nowMs - prevMs) * 0.001));
    prevMs = nowMs;
    const ease = 1 - Math.exp(-5.4 * dt);

    // 1. Exploded Layer Choreography per Active Scene
    // Lift main desktop slightly when inspecting Local SQLite Vault underneath
    const desktopTargetY = activeScene === 'vault' ? 1.38 : 0.85;
    desktopGroup.position.y += (desktopTargetY - desktopGroup.position.y) * ease;

    // Fan out Right Workbench glass layers cleanly when inspecting 'workbench'
    const wbExpanded = activeScene === 'workbench';
    wbLayers.forEach((l, idx) => {
      const target = wbExpanded ? l.spec.expandedPos : l.spec.compactPos;
      l.group.position.x += (target[0] - l.group.position.x) * ease;
      l.group.position.y += (target[1] + Math.sin(t * 1.6 + idx) * 0.03 - l.group.position.y) * ease;
      l.group.position.z += (target[2] - l.group.position.z) * ease;
    });

    // Floating 3D Companion gentle hover + Pixel-Tight Click-Through Ray Animation
    companionGroup.position.y = -0.55 + Math.sin(t * 1.9) * 0.07;
    const compFocus = activeScene === 'companion';
    passZoneMat.opacity += ((compFocus ? 0.13 : 0.03) - passZoneMat.opacity) * ease;
    passEdgeMat.opacity += ((compFocus ? 0.78 : 0.16) - passEdgeMat.opacity) * ease;
    hitboxMat.opacity += ((compFocus ? 0.95 : 0.25) - hitboxMat.opacity) * ease;
    if (compFocus) {
      const p = (t * 0.85) % 1;
      clickRayMat.opacity = Math.sin(p * Math.PI) * 0.78;
      clickPulseMat.opacity = (1 - p) * 0.85;
      clickPulse.scale.setScalar(0.6 + p * 1.45);
    } else {
      clickRayMat.opacity = 0;
      clickPulseMat.opacity = 0;
    }

    // Vault data cartridges gently rise & illuminate in 'vault' mode
    cartridges.forEach((c, idx) => {
      const lift = activeScene === 'vault' ? 0.24 + Math.sin(t * 2.2 + idx * 0.9) * 0.05 : 0;
      c.group.position.y += (c.baseY + lift - c.group.position.y) * ease;
    });

    // Open WebDAV Keychain Shield emphasis + crimson API-Key deflection
    const davFocus = activeScene === 'webdav';
    shieldGlassMat.opacity += ((davFocus ? 0.24 : 0.05) - shieldGlassMat.opacity) * ease;
    shieldEdgeMat.opacity += ((davFocus ? 0.9 : 0.22) - shieldEdgeMat.opacity) * ease;

    keyDeflects.forEach(k => {
      k.mesh.visible = davFocus;
      if (!davFocus) return;
      const u = (t * 0.75 + k.offset) % 1;
      if (u < 0.5) {
        const s = u / 0.5;
        k.mesh.position.set(-2.3 - s * 1.45, -1.5 + s * 0.65, 0.15);
      } else {
        const s = (u - 0.5) / 0.5;
        k.mesh.position.set(-3.75 + s * 1.25, -0.85 + s * 1.05, 0.15 + s * 0.4);
      }
      k.mesh.rotation.x = t * 5;
      k.mesh.rotation.y = t * 6;
    });

    // Update data buses
    for (const c of conduits) {
      for (const b of c.beads) {
        const u = (t * c.speed + b.offset) % 1;
        c.curve.getPointAt(u, b.mesh.position);
      }
    }

    // 2. Smooth Frame-Rate-Independent Camera Orbit
    const idleTheta = userDragged || activeScene !== 'overview' ? 0 : Math.sin(t * 0.22) * 0.06;
    cur.theta += (tgt.theta + idleTheta - cur.theta) * ease;
    cur.phi += (tgt.phi - cur.phi) * ease;
    cur.radius += (tgt.radius - cur.radius) * ease;
    cur.lx += (tgt.lx - cur.lx) * ease;
    cur.ly += (tgt.ly - cur.ly) * ease;
    cur.lz += (tgt.lz - cur.lz) * ease;

    const rect = wrap.getBoundingClientRect();
    const isNarrow = rect.width < 560;
    const effRadius = isNarrow ? cur.radius * 1.28 : cur.radius;
    const rHoriz = effRadius * Math.cos(cur.phi);
    camera.position.set(
      cur.lx + rHoriz * Math.sin(cur.theta),
      cur.ly + effRadius * Math.sin(cur.phi),
      cur.lz + rHoriz * Math.cos(cur.theta)
    );
    camera.lookAt(cur.lx, cur.ly, cur.lz);

    renderer.render(scene, camera);

    // 3. Project Callout Pins with Anti-Overlap Separation
    const focusSet = new Set((PRESETS[activeScene] || PRESETS.overview).focus);
    const pinMargin = isNarrow ? 72 : 98;
    const projected = [];

    for (const ps of PIN_SPECS) {
      const rec = pinEls[ps.id];
      if (ps.id === 'shield' && activeScene !== 'webdav') {
        rec.el.style.opacity = '0';
        rec.el.style.pointerEvents = 'none';
        continue;
      }
      rec.el.style.pointerEvents = 'auto';
      tmpVec.copy(ps.pos).project(camera);
      if (tmpVec.z > 1) {
        rec.el.style.opacity = '0';
        continue;
      }
      const rawX = (tmpVec.x * 0.5 + 0.5) * rect.width;
      const rawY = (-tmpVec.y * 0.5 + 0.5) * rect.height;
      const sx = Math.max(pinMargin, Math.min(rect.width - pinMargin, rawX));
      const sy = Math.max(106, Math.min(rect.height - 96, rawY));
      const inFocus = focusSet.has(ps.id);
      projected.push({ rec, sx, sy, inFocus });
    }

    for (let pass = 0; pass < 3; pass++) {
      for (let i = 0; i < projected.length; i++) {
        for (let j = i + 1; j < projected.length; j++) {
          const a = projected[i];
          const b = projected[j];
          if (Math.abs(a.sx - b.sx) < 175 && Math.abs(a.sy - b.sy) < 46) {
            const push = (46 - Math.abs(a.sy - b.sy)) * 0.55;
            if (a.sy <= b.sy) {
              a.sy = Math.max(104, a.sy - push);
              b.sy = Math.min(rect.height - 96, b.sy + push);
            } else {
              b.sy = Math.max(104, b.sy - push);
              a.sy = Math.min(rect.height - 96, a.sy + push);
            }
          }
        }
      }
    }

    for (const p of projected) {
      p.rec.el.style.transform = `translate3d(${p.sx.toFixed(1)}px, ${p.sy.toFixed(1)}px, 0) translate(-50%, -100%)`;
      p.rec.el.classList.toggle('is-focus', p.inFocus && activeScene !== 'overview');
      p.rec.el.classList.toggle('is-dim', !p.inFocus);
      p.rec.el.style.opacity = p.inFocus ? '1' : '0.25';
    }

    requestAnimationFrame(animate);
  }

  requestAnimationFrame(animate);
  return { setSceneMode, resetCamera };
}
