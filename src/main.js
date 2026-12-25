import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { SnowField } from './snowfield.js';
import { GiftSystem } from './gifts.js';
import { TreeDresser, createTreeMaterial, TREE_WIND_VERTEX } from './treeDressing.js';
import { Snowman } from './snowman.js';
import { Snowfall } from './snowfall.js';
import { SkyDome, computeSkyState } from './sky.js';

const BASE_SCALE = 1.96;
const RIG_ORIGIN = new THREE.Vector3(0, -0.30, 0.52);
const HOME = [
  [-0.801, 1.229], [-0.636, 1.267], [-0.499, 1.362], [-0.404, 1.263], [-0.261, 1.293], [-0.245, 1.154],
  [-0.770, 0.946], [-0.453, 0.965], [-0.279, 0.965], [-0.598, 0.808], [-0.396, 0.811],
];
// Authored footprints, in world XZ, of the three snowbound cottages.
const HOUSE_RECTS = [
  { x: -0.98, z: -0.46, w: 0.62, d: 0.86 },
  { x: -0.36, z: -0.46, w: 0.60, d: 0.80 },
  { x: 0.24, z: -0.46, w: 0.56, d: 0.67 },
];
const LAMP_RECT = { x: 0.779, z: 1.302, w: 0.11, d: 0.11 };
const PLAY_BOUNDS = { minX: -0.92, maxX: 0.42, minZ: 0.62, maxZ: 1.45 };
const TREE_SPHERES = [
  [0.085, 0.110], [0.210, 0.125], [0.340, 0.098], [0.450, 0.062], [0.535, 0.035],
];
const CAMERA_START = { yaw: THREE.MathUtils.degToRad(-14), pitch: THREE.MathUtils.degToRad(45), distance: 6.80 };
const CAMERA_TARGET = new THREE.Vector3(0.02, 0.78, 0.64);
const asset = (p) => new URL(`../assets/${p}`, import.meta.url).href;
const $ = (id) => document.getElementById(id);
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;
const smoothstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

const app = {
  ready: false, error: null, clock: 0,
  timeOfDay: 22, timeFlow: false, warmGlow: 1.0,
  practicalLights: true, fairyLights: true, ambientSnow: true,
  stats: {}, events: [],
};
window.__YULE__ = app;

const els = {};
const state = {
  mode: 'idle', activePointer: null, orbitLastX: 0, orbitLastY: 0,
  pointerNdc: new THREE.Vector2(), pointerClient: { x: 0, y: 0 }, pointerInside: false,
  holdDistance: 0, strokeActive: false, keys: new Set(),
  lastHudUpdate: 0, statusUntil: 0, hoverKind: 'none',
};
const clockText = (t) => {
  const mins = Math.round((((t % 24) + 24) % 24) * 60) % 1440;
  return `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(mins % 60).padStart(2, '0')}`;
};
const phaseName = (s, t) => {
  if (s.daylight > 0.78) return '晴昼';
  if (s.daylight > 0.36) return t < 12 ? '晨曦' : '暮光';
  if (s.twilight > 0.42) return t < 12 ? '破晓' : '晚霞';
  if (t < 5) return '深夜';
  return '极光夜';
};

function setBoot(progress, label) {
  if (els.bootBar) els.bootBar.style.width = `${Math.round(progress * 100)}%`;
  if (els.bootStep && label) els.bootStep.textContent = label;
}

function setStatus(text, urgent = false) {
  if (!els.statusText) return;
  els.statusText.textContent = text;
  els.statusText.classList.remove('is-fresh');
  // Restart the small highlight sweep for each new piece of feedback.
  void els.statusText.offsetWidth;
  els.statusText.classList.add('is-fresh');
  if (urgent) els.statusText.classList.add('is-warm'); else els.statusText.classList.remove('is-warm');
}

async function init() {
  try {
    els.boot = $('boot'); els.bootBar = $('bootBar'); els.bootStep = $('bootStep');
    els.statusText = $('statusText');
    setBoot(0.04, '点亮极光');
    await new Promise((r) => requestAnimationFrame(() => r()));
    const canvas = $('stage');
    const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance', stencil: false });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.16;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.setClearColor(0x050a1a, 1);
    app.renderer = renderer;

    const scene = new THREE.Scene();
    scene.name = 'Yule_Hearth_ThreeJS';
    app.scene = scene;
    const camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.05, 180);
    camera.position.set(0, 2, 8);
    camera.lookAt(CAMERA_TARGET);
    scene.add(camera);
    app.camera = camera;
    app.cameraOrbit = { ...CAMERA_START };

    const sky = new SkyDome(scene);
    app.sky = sky;
    const snowfall = new Snowfall(scene);
    app.snowfall = snowfall;

    // ---- Shared authored textures and baked snow terrain -------------------
    setBoot(0.12, '读取手绘材质');
    const texLoader = new THREE.TextureLoader();
    const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
    const [atlas, emissiveMap, groundAlbedo, heightBuf, maskBuf] = await Promise.all([
      texLoader.loadAsync(asset('tex/yule_atlas_2048.png')),
      texLoader.loadAsync(asset('tex/yule_atlas_2048_emissive.png')),
      texLoader.loadAsync(asset('tex/yule_ground_base_albedo.png')),
      fetch(asset('tex/yule_ground_height.bin')).then((r) => { if (!r.ok) throw new Error('ground height missing'); return r.arrayBuffer(); }),
      fetch(asset('tex/yule_ground_mask.bin')).then((r) => { if (!r.ok) throw new Error('ground mask missing'); return r.arrayBuffer(); }),
    ]);
    for (const t of [atlas, emissiveMap]) {
      t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = anisotropy;
      t.wrapS = t.wrapT = THREE.RepeatWrapping; t.needsUpdate = true;
    }
    const heightData = new Float32Array(heightBuf);
    const maskFloat = new Float32Array(maskBuf);
    if (heightData.length !== 512 * 512 || maskFloat.length !== 512 * 512) throw new Error('Invalid snow bake resolution');
    // The baker stores both fields as little-endian Float32. The GPU depth and
    // shader mask are R8, so quantize only the cover mask here.
    const maskBytes = new Uint8Array(512 * 512);
    for (let i = 0; i < maskBytes.length; i++) maskBytes[i] = Math.round(clamp(maskFloat[i], 0, 1) * 255);
    const depthBytes = new Uint8Array(SnowField.COLS * SnowField.ROWS);
    const depthTexture = new THREE.DataTexture(depthBytes, SnowField.COLS, SnowField.ROWS, THREE.RedFormat, THREE.UnsignedByteType);
    depthTexture.flipY = false; depthTexture.minFilter = depthTexture.magFilter = THREE.NearestFilter;
    depthTexture.wrapS = depthTexture.wrapT = THREE.ClampToEdgeWrapping; depthTexture.generateMipmaps = false;
    depthTexture.unpackAlignment = 1; depthTexture.needsUpdate = true;
    const snow = new SnowField({ heightData, maskFloat, maskBytes, depthTexture, albedoTexture: groundAlbedo });
    app.snow = snow;
    scene.add(snow.mesh);

    // ---- Studio materials -------------------------------------------------
    // One atlas decode feeds every painted part: six GLBs share the same 2048² sheets.
    const painted = new THREE.MeshStandardMaterial({
      map: atlas, emissiveMap, emissive: new THREE.Color(1, 1, 1), emissiveIntensity: 1.05,
      roughness: 0.95, metalness: 0, envMapIntensity: 0,
    });
    painted.name = 'Yule_Unified_PalettePaintedSnow';
    app.paintedMaterial = painted;
    const treeMaterial = createTreeMaterial(atlas, emissiveMap);
    treeMaterial.name = 'Yule_WindPaintedTree';
    treeMaterial.emissiveIntensity = 1.05;
    app.treeMaterial = treeMaterial;

    function createStarMaterial() {
      const m = new THREE.MeshStandardMaterial({
        color: new THREE.Color(1.0, 0.82, 0.40), emissive: new THREE.Color(1.0, 0.66, 0.22),
        emissiveIntensity: 1.65, roughness: 0.38, metalness: 0.0,
      });
      const wind = { value: 0 };
      m.userData.windTime = wind;
      m.onBeforeCompile = (shader) => {
        shader.uniforms.yWindTime = wind;
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', `#include <common>\nuniform float yWindTime;\n${TREE_WIND_VERTEX}`)
          .replace('#include <begin_vertex>', /* glsl */ `
            vec3 transformed = vec3(position);
            vec3 yWindPosition = transformed + vec3(0.0, 0.562281, 0.0);
            yWindPosition = yuleWind(yWindPosition, yWindTime, 1.35, 0.040);
            transformed = yWindPosition - vec3(0.0, 0.562281, 0.0);
          `);
      };
      m.customProgramCacheKey = () => 'yule-star-golden-wind-v1';
      return m;
    }
    const starMaterial = createStarMaterial();
    app.starMaterial = starMaterial;

    // ---- Central loading of six split, optimized GLB parts ----------------
    const gltfLoader = new GLTFLoader();
    const partNames = ['backdrop', 'ground', 'tree', 'star', 'snowman', 'gifts'];
    const models = {};
    let loadedCount = 0;
    await Promise.all(partNames.map(async (name) => {
      const gltf = await gltfLoader.loadAsync(asset(`models/yule_${name}_pixel.glb`));
      gltf.scene.updateMatrixWorld(true);
      const meshes = [];
      gltf.scene.traverse((o) => { if (o.isMesh) meshes.push(o); });
      models[name] = { gltf, meshes };
      loadedCount++;
      setBoot(0.2 + 0.46 * (loadedCount / partNames.length), `装配手绘部件 ${loadedCount}/6`);
    }));
    app.models = models;
    const releaseEmbedded = (mesh) => {
      const old = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
      for (const m of old) {
        if (!m) continue;
        for (const key of ['map', 'emissiveMap', 'roughnessMap', 'metalnessMap', 'normalMap', 'aoMap']) {
          if (m[key] && m[key] !== atlas && m[key] !== emissiveMap) m[key].dispose();
        }
        m.dispose();
      }
    };

    // ---- Village rig: authored backdrop + sculpted plinth ------------------
    setBoot(0.70, '铺开山谷与屋顶');
    const villageRig = new THREE.Group();
    villageRig.name = 'Backdrop_Rig';
    villageRig.position.copy(RIG_ORIGIN);
    villageRig.scale.setScalar(BASE_SCALE);
    scene.add(villageRig);
    app.villageRig = villageRig;
    const backdropMesh = models.backdrop.meshes[0];
    releaseEmbedded(backdropMesh);
    backdropMesh.position.set(0, 0, 0); backdropMesh.rotation.set(0, 0, 0); backdropMesh.scale.set(1, 1, 1);
    backdropMesh.material = painted; backdropMesh.castShadow = true; backdropMesh.receiveShadow = true;
    backdropMesh.name = 'Yule_Cottage_Backdrop';
    villageRig.add(backdropMesh);
    app.backdropMesh = backdropMesh;

    const groundMesh = models.ground.meshes[0];
    const groundSourcePosition = groundMesh.position.clone();
    releaseEmbedded(groundMesh);
    groundMesh.position.set(0, 0, 0); groundMesh.rotation.set(0, 0, 0); groundMesh.scale.set(1, 1, 1);
    groundMesh.material = painted; groundMesh.castShadow = true; groundMesh.receiveShadow = true;
    groundMesh.name = 'Yule_SnowGroundPlinth';
    // The rigid bed settles under thick powder banks. This gives 8.7 cm of
    // physical snow above the bed: even the deepest carve never exposes stone.
    const gpos = groundMesh.geometry.attributes.position;
    for (let i = 0; i < gpos.count; i++) {
      const wx = gpos.getX(i) * BASE_SCALE;
      const wz = gpos.getZ(i) * BASE_SCALE + RIG_ORIGIN.z;
      const m = snow.snowMaskAt(wx, wz);
      gpos.setY(i, gpos.getY(i) - (SnowField.BED_DROP * m) / BASE_SCALE);
    }
    gpos.needsUpdate = true;
    groundMesh.geometry.computeBoundingBox(); groundMesh.geometry.computeBoundingSphere();
    villageRig.add(groundMesh);
    app.groundMesh = groundMesh;
    void groundSourcePosition;

    // ---- Wind tree, its always-bright star & living dressing ---------------
    setBoot(0.78, '扶起风中的冷杉');
    const treeSource = models.tree.meshes[0];
    const treePos = treeSource.position.clone();
    releaseEmbedded(treeSource);
    treeSource.position.set(0, 0, 0); treeSource.rotation.set(0, 0, 0); treeSource.scale.set(1, 1, 1);
    treeSource.material = treeMaterial; treeSource.castShadow = true; treeSource.receiveShadow = true;
    treeSource.name = 'Yule_Tree_PaintedMesh';
    const axisX = treePos.x * BASE_SCALE + RIG_ORIGIN.x;
    const axisZ = treePos.z * BASE_SCALE + RIG_ORIGIN.z;
    const treeGroundY = snow.groundHeightAt(axisX, axisZ);
    const treeRig = new THREE.Group();
    treeRig.name = 'Yule_WindTree';
    treeRig.position.set(axisX, treeGroundY - 0.008, axisZ);
    treeRig.scale.setScalar(BASE_SCALE);
    scene.add(treeRig);
    treeRig.add(treeSource);
    app.treeRig = treeRig;
    app.treeAxis = new THREE.Vector3(axisX, treeGroundY, axisZ);

    const starSource = models.star.meshes[0];
    releaseEmbedded(starSource);
    starSource.geometry.computeBoundingBox();
    const sb = starSource.geometry.boundingBox;
    const starCenter = new THREE.Vector3((sb.min.x + sb.max.x) * 0.5, (sb.min.y + sb.max.y) * 0.5, (sb.min.z + sb.max.z) * 0.5);
    // Move geometry about its own centre; keep the wind anchor at the trunk y.
    starSource.geometry.translate(-starCenter.x, -starCenter.y, -starCenter.z);
    starSource.position.set(0, 0, 0); starSource.rotation.set(0, 0, 0); starSource.scale.set(1, 1, 1);
    starSource.material = starMaterial; starSource.castShadow = false; starSource.receiveShadow = false;
    starSource.name = 'Yule_TopStar_AlwaysBright';
    const starPivot = new THREE.Group();
    starPivot.name = 'Yule_TopStarPivot';
    starPivot.position.copy(starCenter);
    starPivot.rotation.order = 'YXZ';
    starPivot.rotation.set(THREE.MathUtils.degToRad(-34), CAMERA_START.yaw, 0);
    starPivot.add(starSource);
    treeRig.add(starPivot);
    app.starPivot = starPivot;

    const dresser = new TreeDresser({ rig: treeRig, treeGeometry: treeSource.geometry });
    app.dresser = dresser;
    dresser.fairyEnabled = app.fairyLights;

    // ---- The poke-able snowman --------------------------------------------
    setBoot(0.84, '唤醒雪人，系好礼物');
    const snowmanSource = models.snowman.meshes[0];
    const snowmanPos = snowmanSource.position.clone();
    releaseEmbedded(snowmanSource);
    snowmanSource.material = painted; snowmanSource.castShadow = true; snowmanSource.receiveShadow = true;
    snowmanSource.name = 'Yule_Snowman_PaintedMesh';
    const snowmanRig = new THREE.Group();
    snowmanRig.name = 'Yule_Snowman_Rig';
    scene.add(snowmanRig);
    snowmanRig.add(snowmanSource);
    const snowmanRestX = snowmanPos.x * BASE_SCALE + RIG_ORIGIN.x;
    const snowmanRestZ = snowmanPos.z * BASE_SCALE + RIG_ORIGIN.z;
    const snowman = new Snowman(snowmanSource, {
      snow, restX: snowmanRestX, restZ: snowmanRestZ,
      callbacks: {
        onClick: (s) => {
          app.events.push({ type: 'snowman-click', at: performance.now(), count: s.clickCount });
          setStatus(`软乎乎的雪人 · 第 ${s.clickCount} 次轻戳，蹦起来啦`, true);
        },
        onLand: (s, impact) => {
          if (state.pointerInside) setStatus('雪人软软地落回雪面 · 再点一下试试');
        },
      },
    });
    app.snowman = snowman;

    // ---- Eleven individually physical present parcels ----------------------
    const giftMeshes = models.gifts.meshes.slice().sort((a, b) => a.name.localeCompare(b.name));
    if (giftMeshes.length !== 11) throw new Error(`Expected 11 gift parts, found ${giftMeshes.length}`);
    for (const m of giftMeshes) releaseEmbedded(m);
    const giftRoot = new THREE.Group();
    giftRoot.name = 'Yule_Presents_Root';
    scene.add(giftRoot);
    const solids = [...HOUSE_RECTS, LAMP_RECT,
      { x: axisX - 0.045, z: axisZ - 0.045, w: 0.09, d: 0.09 },
      {
        x: snowmanRestX - 0.07, z: snowmanRestZ - 0.07, w: 0.14, d: 0.14,
        // The gift can be carried above the snowman's head, but a falling
        // parcel is nudged aside rather than allowed to sink into its body.
        top: snowman.restY + snowman.baseHalfHeight * 2, soft: true,
      }];
    const gifts = new GiftSystem({
      root: giftRoot, snow, solids, playBounds: PLAY_BOUNDS,
      sources: giftMeshes.map((mesh, i) => ({ mesh, home: HOME[i] })),
      callbacks: {
        onPickup: (g) => {
          app.events.push({ type: 'gift-pickup', at: performance.now(), gift: g.label });
          setStatus(`${g.label} 已拿起 · 拖动换位置，松开让它 Q 弹落下`, true);
        },
        onRelease: (g) => {
          app.events.push({ type: 'gift-release', at: performance.now(), gift: g.label });
          setStatus('礼物松开了 · 下落、轻弹、压扁再回弹');
        },
        onFloorBounce: (g, impact) => {
          setStatus(`${g.label} Q弹落地 ×${g.bounceCount} · ${impact.toFixed(2)} m/s，抓起来再试一次`, true);
        },
        onStackBounce: (upper, support, impact) => {
          setStatus(`${upper.label} 稳稳叠在 ${support.label} 上（${impact.toFixed(2)} m/s），弹性传给下面一份`);
        },
        onSideCollision: (a, b, impact) => {
          if (impact > 0.16) setStatus('两份礼物软弹相碰 · 可以继续叠成一摞');
        },
      },
    });
    app.gifts = gifts; app.giftRoot = giftRoot; app.solids = solids; app.giftMeshes = giftMeshes;

    // Snow trails respect houses, lantern planter, trunk and snowman.
    for (const r of HOUSE_RECTS) snow.blockedRects.push({ x: r.x + 0.015, z: r.z + 0.015, w: r.w - 0.03, d: r.d - 0.03 });
    snow.blockedRects.push({ ...LAMP_RECT });
    snow.blockedCircles.push({ x: 0.834, z: 1.357, r: 0.075 }, { x: axisX, z: axisZ, r: 0.085 }, { x: snowmanRestX, z: snowmanRestZ, r: 0.13 });

    // ---- Physically-motivated lights: real cold moon + warm window spill ----
    setBoot(0.90, '推开窗，让灯火涌向雪地');
    const lights = buildLights(scene, renderer);
    app.lights = lights;
    const haloStar = makeHaloSprite(0xffcf73, 0.52);
    haloStar.position.copy(starCenter);
    haloStar.scale.set(0.105, 0.105, 1);
    treeRig.add(haloStar);
    app.haloStar = haloStar;
    for (const h of lights.haloLights) {
      const sprite = makeHaloSprite(h.color, h.opacity);
      sprite.position.copy(h.position);
      sprite.scale.setScalar(h.size);
      scene.add(sprite);
      h.sprite = sprite;
    }

    // ---- Interaction, HUD & animation loop ---------------------------------
    bindUI();
    bindPointer(canvas, renderer);
    updateCamera();
    resize();
    window.addEventListener('resize', resize);
    await updateAtmosphere(0);
    updateGlow();
    updateTimeUI();
    app.ready = true;
    app.startTime = performance.now();
    app.lastFrame = performance.now();
    setBoot(1, '雪夜已点亮');
    requestAnimationFrame(frame);
    setTimeout(() => {
      els.boot?.classList.add('is-gone');
      document.body.classList.add('is-ready');
    }, 420);
  } catch (err) {
    app.error = String(err && err.stack || err);
    console.error('[Yule Hearth] boot failed', err);
    if (els.boot) {
      els.boot.classList.add('is-error');
      els.bootStep.textContent = '雪夜未能点亮';
      const detail = $('bootDetail'); if (detail) detail.textContent = String(err && err.message || err);
    }
  }
}

// ---------------------------------------------------------------------------
// Lights
// ---------------------------------------------------------------------------
function createWindowCookie() {
  const size = 256;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, size, size);
  // Four panes with a tall centre mullion and a transom, softened like frosted glass.
  const panes = [
    [26, 22, 94, 88, 'rgba(255,239,202,1)'], [136, 22, 94, 88, 'rgba(255,235,190,1)'],
    [26, 132, 94, 100, 'rgba(255,232,188,.96)'], [136, 132, 94, 100, 'rgba(255,226,173,.96)'],
  ];
  for (const [x, y, w, h, col] of panes) {
    const grad = g.createRadialGradient(x + w * .48, y + h * .55, 4, x + w * .5, y + h * .5, Math.max(w, h) * .78);
    grad.addColorStop(0, 'rgba(255,246,220,1)');
    grad.addColorStop(.55, col);
    grad.addColorStop(1, 'rgba(210,142,74,.72)');
    g.fillStyle = grad;
    g.fillRect(x, y, w, h);
  }
  g.filter = 'blur(2px)'; g.drawImage(c, 0, 0); g.filter = 'none';
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
  tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
  return tex;
}

function makeHaloSprite(color, opacity) {
  const size = 128;
  const c = document.createElement('canvas'); c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  grad.addColorStop(0, 'rgba(255,255,255,1)');
  grad.addColorStop(.10, 'rgba(255,250,235,.92)');
  grad.addColorStop(.26, 'rgba(255,238,205,.48)');
  grad.addColorStop(.56, 'rgba(255,220,170,.11)');
  grad.addColorStop(1, 'rgba(255,220,170,0)');
  g.fillStyle = grad; g.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace;
  const mat = new THREE.SpriteMaterial({ map: tex, color, transparent: true, opacity, depthWrite: false, blending: THREE.AdditiveBlending, toneMapped: false });
  const sp = new THREE.Sprite(mat); sp.renderOrder = 6;
  return sp;
}

function buildLights(scene, renderer) {
  // Real 24-hour celestial rig. Colours follow YuleCelestial; web candela/lux
  // calibration lives in the *_SCALE constants because Godot and Three use
  // different photometric conventions for the same authored rig.
  const moon = new THREE.DirectionalLight(0x8ab3ff, 1.25);
  moon.name = 'Moonlight_Key';
  moon.castShadow = true;
  moon.shadow.mapSize.set(2048, 2048);
  moon.shadow.camera.left = -3.1; moon.shadow.camera.right = 3.1;
  moon.shadow.camera.top = 3.1; moon.shadow.camera.bottom = -3.1;
  moon.shadow.camera.near = 0.5; moon.shadow.camera.far = 22;
  moon.shadow.bias = -0.00035; moon.shadow.normalBias = 0.026; moon.shadow.radius = 2.4;
  moon.target.position.set(0.0, 0.05, 0.62);
  scene.add(moon, moon.target);
  const sun = new THREE.DirectionalLight(0xffb27a, 0.0);
  sun.name = 'Sun_Directional';
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  sun.shadow.camera.left = -3.1; sun.shadow.camera.right = 3.1;
  sun.shadow.camera.top = 3.1; sun.shadow.camera.bottom = -3.1;
  sun.shadow.camera.near = 0.5; sun.shadow.camera.far = 22;
  sun.shadow.bias = -0.0004; sun.shadow.normalBias = 0.025; sun.shadow.radius = 3.0;
  sun.target.position.set(0.0, 0.0, 0.62);
  scene.add(sun, sun.target);
  const rim = new THREE.DirectionalLight(0x6b91ee, 0.42);
  rim.name = 'BlueHour_Rimfill';
  rim.target.position.set(0, 0.5, 0.7);
  scene.add(rim, rim.target);
  const hemi = new THREE.HemisphereLight(0x9ab6ff, 0x1a2744, 0.82);
  hemi.name = 'Aurora_Hemisphere';
  scene.add(hemi);
  const ambient = new THREE.AmbientLight(0x7f93c9, 0.28);
  ambient.name = 'BlueHour_Ambient';
  scene.add(ambient);

  const cookie = createWindowCookie();
  const placements = [
    { name: 'WindowLight_CozyCasement', origin: [-0.66, 0.085, 0.415], target: [-0.78, -0.17, 1.08], color: [1.0, 0.52, 0.16], energy: 0.46, range: 2.8, angle: 30 },
    { name: 'WindowLight_AtticSpill', origin: [-0.30, 0.44, 0.42], target: [-0.18, -0.17, 1.15], color: [1.0, 0.44, 0.10], energy: 0.36, range: 2.7, angle: 27 },
    { name: 'WindowLight_ParlourGlow', origin: [0.02, 0.285, 0.355], target: [0.22, -0.17, 1.10], color: [1.0, 0.58, 0.20], energy: 0.38, range: 2.7, angle: 29 },
  ];
  const spots = [];
  for (const p of placements) {
    const light = new THREE.SpotLight(new THREE.Color(...p.color), 12, p.range, THREE.MathUtils.degToRad(p.angle), 0.56, 1.35);
    light.name = p.name;
    light.position.set(...p.origin);
    light.target.position.set(...p.target);
    light.map = cookie;
    light.castShadow = true;
    light.shadow.mapSize.set(1024, 1024);
    light.shadow.camera.near = 0.04; light.shadow.camera.far = p.range + 0.2;
    light.shadow.bias = -0.0005; light.shadow.normalBias = 0.014; light.shadow.radius = 2.2;
    light.userData.baseEnergy = p.energy;
    scene.add(light, light.target);
    spots.push(light);
  }
  const lanternDefs = [
    { name: 'Lantern_PorchLeft', position: [0.834, 0.255, 1.35], color: [1.0, 0.55, 0.22], energy: 0.11, range: 1.8, size: 0.36, opacity: 0.55 },
    { name: 'Lantern_PorchRight', position: [0.03, 0.25, 0.53], color: [1.0, 0.58, 0.25], energy: 0.08, range: 1.55, size: 0.26, opacity: 0.46 },
  ];
  const lanterns = [];
  for (const d of lanternDefs) {
    const l = new THREE.PointLight(new THREE.Color(...d.color), 1.5, d.range, 1.6);
    l.name = d.name; l.position.set(...d.position); l.userData.baseEnergy = d.energy;
    scene.add(l); lanterns.push(l);
  }
  return {
    moon, sun, rim, hemi, ambient, spots, lanterns, cookie,
    haloLights: lanternDefs.map((d) => ({ position: new THREE.Vector3(...d.position), color: new THREE.Color(...d.color), opacity: d.opacity, size: d.size })),
  };
}

async function updateAtmosphere(dt) {
  const s = computeSkyState(app.timeOfDay);
  app.skyState = s;
  app.skyTime = (app.skyTime || 0) + dt;
  app.sky.setState(s, app.skyTime);
  const L = app.lights;
  if (!L) return;
  // --- celestial directional sources (Godot colours, web intensity calibration)
  const sunAlt = THREE.MathUtils.degToRad(8 + Math.max(s.solar, 0) * 54);
  const az = THREE.MathUtils.degToRad(s.sunAz);
  const fromSun = new THREE.Vector3(Math.sin(az) * Math.cos(sunAlt), Math.sin(sunAlt), Math.cos(az) * Math.cos(sunAlt));
  L.sun.position.copy(fromSun).multiplyScalar(8);
  L.sun.visible = s.daylight > 0.004;
  L.sun.intensity = (0.06 + s.daylight * 2.8) * smoothstep(0.0, 0.11, s.solar);
  L.sun.color.setRGB(1.0, 0.68, 0.43).lerp(new THREE.Color(1.0, 0.92, 0.84), smoothstep(0.05, 0.52, s.solar));

  const moonAlt = THREE.MathUtils.degToRad(12 + Math.max(s.lunar, 0) * 50);
  const maz = THREE.MathUtils.degToRad(s.moonAz);
  const fromMoon = new THREE.Vector3(Math.sin(maz) * Math.cos(moonAlt), Math.sin(moonAlt), Math.cos(maz) * Math.cos(moonAlt));
  L.moon.position.copy(L.moon.target.position).addScaledVector(fromMoon, 8.5);
  L.moon.intensity = 1.52 * (1 - s.daylight) * smoothstep(0.02, 0.28, s.lunar);
  L.moon.visible = L.moon.intensity > 0.002;
  L.rim.intensity = 0.22 + 0.34 * (1 - s.daylight) + 0.30 * s.twilight;
  L.rim.color.setRGB(0.42, 0.57, 0.92).lerp(new THREE.Color(1.0, 0.56, 0.42), s.twilight * 0.72);
  L.rim.position.set(-4.4, 3.2, -4.8);

  // --- ambient: cold indigo night, clear blue-white daylight, rose dusk ------
  const nightAmbient = new THREE.Color(0.39, 0.52, 0.94), dayAmbient = new THREE.Color(0.64, 0.78, 1.0), warmAmbient = new THREE.Color(0.94, 0.66, 0.56);
  const amb = nightAmbient.clone().lerp(dayAmbient, s.daylight).lerp(warmAmbient, s.twilight * 0.42);
  L.ambient.color.copy(amb);
  L.ambient.intensity = lerp(0.36, 0.48, s.daylight) + 0.05 * s.twilight;
  L.hemi.color.copy(amb).lerp(new THREE.Color(0.75, 0.88, 1.0), s.daylight * 0.5);
  L.hemi.groundColor.setRGB(0.10, 0.16, 0.31).lerp(new THREE.Color(0.48, 0.57, 0.72), s.daylight);
  L.hemi.intensity = lerp(0.75, 1.25, s.daylight) + 0.08 * s.twilight;
  app.renderer.toneMappingExposure = lerp(1.14, 0.94, s.daylight * (1 - s.twilight * 0.32));
  updateGlow();
}

function updateGlow() {
  if (!app.paintedMaterial) return;
  const power = app.practicalLights ? 1.0 : 0.0;
  const energy = lerp(0.10, 1.05, power) * app.warmGlow;
  app.paintedMaterial.emissiveIntensity = energy * 1.10;
  app.treeMaterial.emissiveIntensity = energy * 1.14;
  if (app.dresser) app.dresser.fairyEnabled = app.fairyLights;
  if (app.lights) {
    const warm = power * app.warmGlow;
    // Spotlight candelas; kept just under clipping so window projections stay warm, not white.
    const SPOT_CD = 23.0;
    for (const l of app.lights.spots) {
      l.visible = power > 0.001;
      l.intensity = l.userData.baseEnergy * SPOT_CD * warm;
    }
    const LANTERN_CD = 9.0;
    for (const l of app.lights.lanterns) {
      l.visible = power > 0.001;
      l.intensity = l.userData.baseEnergy * LANTERN_CD * warm;
    }
    for (const h of app.lights.haloLights) {
      h.sprite.visible = power > 0.001;
      h.sprite.material.opacity = h.userDataOpacity ?? (h.userDataOpacity = h.opacity) * Math.min(1, warm);
    }
  }
  if (app.haloStar) app.haloStar.material.opacity = 0.40 + 0.12 * Math.sin((app.clock || 0) * 2.1);
}

// ---------------------------------------------------------------------------
// Camera and viewport
// ---------------------------------------------------------------------------
function updateCamera() {
  const o = app.cameraOrbit;
  o.pitch = clamp(o.pitch, THREE.MathUtils.degToRad(27), THREE.MathUtils.degToRad(63));
  o.distance = clamp(o.distance, 5.1, 8.7);
  const cp = Math.cos(o.pitch);
  const offset = new THREE.Vector3(Math.sin(o.yaw) * cp, Math.sin(o.pitch), Math.cos(o.yaw) * cp).multiplyScalar(o.distance);
  app.camera.position.copy(CAMERA_TARGET).add(offset);
  app.camera.up.set(0, 1, 0);
  app.camera.lookAt(CAMERA_TARGET);
  app.camera.updateMatrixWorld(true);
}

function resize() {
  const w = window.innerWidth, h = window.innerHeight;
  if (!app.renderer) return;
  app.renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  app.renderer.setSize(w, h, false);
  const cam = app.camera;
  cam.aspect = w / h;
  cam.updateProjectionMatrix();
  // Lens shift mirrors Godot's CAMERA_H_OFFSET: on desktop the village sits in
  // the free stage left of the observatory dock without changing its 3D pivot.
  const reserved = w >= 1040 ? 352 : 0;
  cam.projectionMatrix.elements[8] += reserved / w;
  cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
  cam.updateMatrixWorld(true);
  const v = new THREE.Vector2();
  app.renderer.getDrawingBufferSize(v);
  app.snowfall.setViewport(v.y, cam.fov);
  app.viewport = { width: w, height: h, reserved, dpr: app.renderer.getPixelRatio() };
}

function orbitBy(deltaRadians) {
  app.cameraOrbit.yaw += deltaRadians;
  updateCamera();
}

function resetView() {
  Object.assign(app.cameraOrbit, CAMERA_START);
  updateCamera();
  setStatus('视角已归位 · 静候一场极光');
  app.events.push({ type: 'view-reset', at: performance.now() });
}

// ---------------------------------------------------------------------------
// Ray queries and interactions
// ---------------------------------------------------------------------------
function pointerRay(clientX, clientY) {
  const r = app.renderer.domElement.getBoundingClientRect();
  state.pointerClient.x = clientX; state.pointerClient.y = clientY;
  state.pointerNdc.x = ((clientX - r.left) / r.width) * 2 - 1;
  state.pointerNdc.y = -((clientY - r.top) / r.height) * 2 + 1;
  const rc = app.raycaster || (app.raycaster = new THREE.Raycaster());
  app.camera.updateMatrixWorld(true);
  rc.setFromCamera(state.pointerNdc, app.camera);
  return { origin: rc.ray.origin, direction: rc.ray.direction };
}

function treeRayDistance(origin, dir) {
  const rig = app.treeRig;
  rig.updateMatrixWorld(true);
  const scale = rig.scale.x;
  let nearest = Infinity;
  const c = new THREE.Vector3();
  for (const [h, radius] of TREE_SPHERES) {
    c.set(0, h, 0).applyMatrix4(rig.matrixWorld);
    const ox = c.x - origin.x, oy = c.y - origin.y, oz = c.z - origin.z;
    const along = ox * dir.x + oy * dir.y + oz * dir.z;
    if (along < 0) continue;
    const r = radius * scale;
    const closestSq = ox * ox + oy * oy + oz * oz - along * along;
    if (closestSq <= r * r) nearest = Math.min(nearest, along - Math.sqrt(r * r - closestSq));
  }
  return Number.isFinite(nearest) ? nearest : -1;
}

function rayToSnow(origin, dir) {
  if (Math.abs(dir.y) < 0.0001) return null;
  let t = (SnowField.SURFACE_Y - origin.y) / dir.y;
  if (t <= 0) return null;
  let targetY = SnowField.SURFACE_Y;
  const hit = new THREE.Vector3();
  for (let i = 0; i < 4; i++) {
    hit.copy(origin).addScaledVector(dir, t);
    targetY = app.snow.surfaceHeight(hit.x, hit.z);
    t = (targetY - origin.y) / dir.y;
  }
  if (t <= 0) return null;
  hit.copy(origin).addScaledVector(dir, t);
  hit.y = targetY;
  if (!app.snow.isCarveablePoint(hit.x, hit.z)) return null;
  return hit;
}

function hitTest(origin, dir) {
  const picked = app.gifts.pickNearest(origin, dir);
  const dGift = picked ? picked.distance : -1;
  const dSnowman = app.snowman.rayPickDistance(origin, dir);
  const dTree = treeRayDistance(origin, dir);
  const inf = (d) => (d >= 0 ? d : Infinity);
  let kind = 'none', target = null;
  if (picked && inf(dGift) <= inf(dTree) && inf(dGift) <= inf(dSnowman)) { kind = 'gift'; target = picked.gift; }
  else if (dSnowman >= 0 && inf(dSnowman) <= inf(dTree)) { kind = 'snowman'; }
  else if (dTree >= 0) { kind = 'tree'; }
  else { const p = rayToSnow(origin, dir); if (p) { kind = 'snow'; target = p; } }
  return { kind, target, dGift, dSnowman, dTree };
}

function setCursor(kind) {
  const cls = `cursor-${kind}`;
  if (state.hoverKind === kind) return;
  state.hoverKind = kind;
  app.renderer.domElement.classList.remove('cursor-gift', 'cursor-snowman', 'cursor-tree', 'cursor-snow', 'cursor-gift-held');
  app.renderer.domElement.classList.add(cls);
}

function updateHover(clientX, clientY) {
  if (state.mode !== 'idle') return;
  const { origin, direction } = pointerRay(clientX, clientY);
  const hit = hitTest(origin, direction);
  setCursor(hit.kind);
  if (hit.kind === 'gift') setStatus(`${hit.target.label} · 按住拿起，松开后 Q 弹落回雪面`);
  else if (hit.kind === 'snowman') setStatus('雪人 · 戳一下，它会蹦起来再晃一晃');
  else if (hit.kind === 'tree') setStatus('圣诞树 · 轻点枝桠，微风会摇落一肩积雪');
  else if (hit.kind === 'snow') setStatus('按住左键划过粉雪 · 雪路会在 0.5 秒内缓缓回弹');
  else setStatus('极光落在屋檐上 · 右键拖动可环顾四周');
}

function heldTargetFromScreen(clientX, clientY) {
  const { origin, direction } = pointerRay(clientX, clientY);
  const forward = new THREE.Vector3();
  app.camera.getWorldDirection(forward);
  const denom = direction.dot(forward);
  if (Math.abs(denom) < 0.0001) return new THREE.Vector3().copy(app.gifts.held?.center || origin);
  const t = state.holdDistance / denom;
  return new THREE.Vector3().copy(origin).addScaledVector(direction, t).add(new THREE.Vector3(0, 0.14, 0));
}

function beginGiftDrag(gift, clientX, clientY) {
  const forward = new THREE.Vector3();
  app.camera.getWorldDirection(forward);
  state.holdDistance = gift.center.clone().sub(app.camera.position).dot(forward) - 0.025;
  app.gifts.grab(gift, heldTargetFromScreen(clientX, clientY));
  app.gifts.setHoldTarget(gift, heldTargetFromScreen(clientX, clientY));
  state.mode = 'gift';
  setCursor('gift-held');
}

function releaseGift() {
  if (app.gifts?.held) app.gifts.release(app.gifts.held);
}

function endPrimary() {
  if (state.mode === 'gift') releaseGift();
  else if (state.mode === 'carve') { app.snow.endStroke(); state.strokeActive = false; }
  if (state.mode !== 'orbit') state.mode = 'idle';
  if (state.mode === 'idle' && state.pointerInside) updateHover(state.pointerClient.x, state.pointerClient.y);
}

function bindPointer(canvas) {
  canvas.addEventListener('contextmenu', (e) => e.preventDefault());
  canvas.addEventListener('pointerdown', (e) => {
    if (state.mode !== 'idle') return;
    if (e.pointerType === 'mouse' && (e.button === 1 || e.button === 2)) {
      state.mode = 'orbit'; state.activePointer = e.pointerId; state.orbitLastX = e.clientX; state.orbitLastY = e.clientY;
      canvas.setPointerCapture?.(e.pointerId); canvas.classList.add('is-orbiting'); e.preventDefault(); return;
    }
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    if (app.gifts.held) { releaseGift(); return; }
    const { origin, direction } = pointerRay(e.clientX, e.clientY);
    const hit = hitTest(origin, direction);
    state.activePointer = e.pointerId; state.pointerInside = true;
    if (hit.kind === 'gift') {
      beginGiftDrag(hit.target, e.clientX, e.clientY);
    } else if (hit.kind === 'snowman') {
      app.snowman.click();
    } else if (hit.kind === 'tree') {
      // Sideways bias relative to the trunk's screen-space axis decides rock direction.
      const axis = app.treeAxis.clone(); axis.y += 0.36 * BASE_SCALE;
      axis.project(app.camera);
      const rect = canvas.getBoundingClientRect();
      const axisPx = (axis.x * 0.5 + 0.5) * rect.width + rect.left;
      const bias = clamp((e.clientX - axisPx) / 80, -1, 1);
      const emitted = app.dresser.shake(bias);
      app.events.push({ type: 'tree-shake', at: performance.now(), emitted, bias });
      setStatus(`冷杉微微一颤 · 抖落 ${emitted} 片枝头积雪，又会慢慢积回来`, true);
    } else if (hit.kind === 'snow' && hit.target) {
      state.mode = 'carve'; state.strokeActive = true;
      canvas.setPointerCapture?.(e.pointerId);
      app.snow.beginStroke(hit.target.x, hit.target.z);
      app.events.push({ type: 'snow-stroke', at: performance.now() });
      setStatus('粉雪在指针下缓缓塌陷 · 0.5 秒内雪路会自己恢复', true);
      setCursor('snow');
    } else {
      state.activePointer = null; state.mode = 'idle';
    }
    if (state.mode !== 'idle' && state.mode !== 'orbit') e.preventDefault();
  });

  canvas.addEventListener('pointermove', (e) => {
    if (state.mode === 'orbit' && e.pointerId === state.activePointer) {
      const dx = e.clientX - state.orbitLastX, dy = e.clientY - state.orbitLastY;
      state.orbitLastX = e.clientX; state.orbitLastY = e.clientY;
      app.cameraOrbit.yaw -= dx * 0.0045;
      app.cameraOrbit.pitch += dy * 0.003;
      updateCamera();
      return;
    }
    state.pointerInside = true; state.pointerClient.x = e.clientX; state.pointerClient.y = e.clientY;
    if (state.mode === 'carve' && e.pointerId === state.activePointer) {
      const { origin, direction } = pointerRay(e.clientX, e.clientY);
      const p = rayToSnow(origin, direction);
      if (!p) { app.snow.endStroke(); return; }
      if (!app.snow.strokeToWorld(p.x, p.z)) app.snow.endStroke();
    } else if (state.mode === 'gift' && app.gifts.held) {
      app.gifts.setHoldTarget(app.gifts.held, heldTargetFromScreen(e.clientX, e.clientY));
    } else if (state.mode === 'idle') {
      updateHover(e.clientX, e.clientY);
    }
  });

  const finish = (e) => {
    if (e.pointerId !== state.activePointer) return;
    if (state.mode === 'orbit') {
      state.mode = 'idle'; canvas.classList.remove('is-orbiting');
      try { canvas.releasePointerCapture?.(e.pointerId); } catch (_) { /* already released */ }
      state.activePointer = null;
      return;
    }
    endPrimary();
    try { canvas.releasePointerCapture?.(e.pointerId); } catch (_) { /* already released */ }
    state.activePointer = null;
  };
  canvas.addEventListener('pointerup', finish);
  canvas.addEventListener('pointercancel', (e) => {
    if (e.pointerId !== state.activePointer) return;
    if (app.gifts.held) { app.gifts.held.grabbed = false; app.gifts.held = null; }
    if (state.mode === 'carve') app.snow.endStroke();
    state.mode = 'idle'; state.activePointer = null; state.strokeActive = false;
    canvas.classList.remove('is-orbiting');
  });
  canvas.addEventListener('pointerleave', () => {
    if (state.mode === 'idle') { state.pointerInside = false; setCursor('none'); }
  });
  canvas.addEventListener('wheel', (e) => {
    e.preventDefault();
    app.cameraOrbit.distance *= Math.exp(e.deltaY * 0.00105);
    updateCamera();
  }, { passive: false });
  // Safari trackpad pinch / non-standard gesture events.
  canvas.addEventListener('gesturestart', (e) => e.preventDefault());
}

// ---------------------------------------------------------------------------
// HUD bindings
// ---------------------------------------------------------------------------
function updateTimeUI() {
  const s = app.skyState || computeSkyState(app.timeOfDay);
  if (els.clockText) els.clockText.textContent = clockText(app.timeOfDay);
  if (els.clockMeridiem) {
    const label = s.daylight > 0.78 ? 'DAY' : s.daylight > 0.36 || s.twilight > 0.42 ? (app.timeOfDay < 12 ? 'DAWN' : 'DUSK') : 'NIGHT';
    els.clockMeridiem.textContent = label;
  }
  if (els.phaseText) els.phaseText.textContent = phaseName(s, app.timeOfDay);
  if (els.timeSlider && document.activeElement !== els.timeSlider) els.timeSlider.value = String(app.timeOfDay);
  if (els.timeSlider) {
    const pct = (app.timeOfDay / 24) * 100;
    els.timeSlider.style.setProperty('--time-pct', `${pct}%`);
    els.timeSlider.setAttribute('aria-valuetext', `${clockText(app.timeOfDay)} ${phaseName(s, app.timeOfDay)}`);
  }
  if (els.presets) {
    for (const b of els.presets) {
      const t = parseFloat(b.dataset.time);
      const d = Math.abs(t - app.timeOfDay); const near = Math.min(d, 24 - d) < 0.18;
      b.classList.toggle('is-active', near); b.setAttribute('aria-pressed', near ? 'true' : 'false');
    }
  }
}

function setClock(t) {
  app.timeOfDay = ((t % 24) + 24) % 24;
  // Recompute the sky before painting the HUD: otherwise the phase pill and
  // the status line describe the previous hour for up to one HUD interval.
  updateAtmosphere(0);
  updateTimeUI();
  if (app.clock) setStatus(`${clockText(app.timeOfDay)} · ${phaseName(app.skyState, app.timeOfDay)}，天光与窗灯一同变换`);
}

function togglePractical() {
  app.practicalLights = !app.practicalLights;
  updateGlow();
  syncToggles();
  setStatus(app.practicalLights ? '窗内的灯火重新亮了 · 暖光从每一扇窗漫向雪地' : '室内灯熄了，只留一点炉火余温 · 极光更清亮');
}

function toggleFairy() {
  app.fairyLights = !app.fairyLights;
  updateGlow();
  syncToggles();
  setStatus(app.fairyLights ? '树上的彩灯又眨起了眼睛' : '彩灯暂时熄灭 · 枝头的积雪仍在静静累积');
  app.events.push({ type: 'fairy-toggle', on: app.fairyLights });
}

function toggleSnow() {
  app.ambientSnow = !app.ambientSnow;
  app.snowfall.enabled = app.ambientSnow;
  syncToggles();
  setStatus(app.ambientSnow ? '雪花又落下来了 · 按空格可以暂停' : '飘雪已暂停 · 那张 0.5 秒回弹的粉雪地毯仍在等你');
  app.events.push({ type: 'snow-toggle', on: app.ambientSnow });
}

function toggleFlow() {
  app.timeFlow = !app.timeFlow;
  syncToggles();
  setStatus(app.timeFlow ? '星轨开始流转 · 时间会沿着 24 小时缓慢前行' : '天光停留在这一刻');
}

function syncToggles() {
  const set = (el, on) => { if (!el) return; el.setAttribute('aria-checked', on ? 'true' : 'false'); el.classList.toggle('is-on', on); };
  set(els.lightsToggle, app.practicalLights);
  set(els.fairyToggle, app.fairyLights);
  set(els.snowToggle, app.ambientSnow);
  set(els.flowToggle, app.timeFlow);
}

function resetProps() {
  const held = app.gifts.held;
  if (held) { held.grabbed = false; app.gifts.held = null; }
  app.gifts.resetAll();
  app.snowman.reset();
  app.snow.endStroke();
  state.mode = 'idle'; state.activePointer = null; state.strokeActive = false;
  app.renderer?.domElement.classList.remove('is-orbiting');
  setCursor('none');
  setStatus('摆件已复位 · 十一份礼物回到雪地，雪人重新站好');
  app.events.push({ type: 'props-reset', at: performance.now() });
}

function bindUI() {
  els.clockText = $('clockText'); els.clockMeridiem = $('clockMeridiem'); els.phaseText = $('phaseText'); els.timeSlider = $('timeSlider');
  els.presets = [...document.querySelectorAll('[data-time]')];
  els.lightsToggle = $('lightsToggle'); els.fairyToggle = $('fairyToggle'); els.snowToggle = $('snowToggle'); els.flowToggle = $('flowToggle');
  els.timeFlowBtn = els.flowToggle;
  els.glowSlider = $('glowSlider'); els.glowValue = $('glowValue');
  for (const b of els.presets) b.addEventListener('click', () => { setClock(parseFloat(b.dataset.time)); b.blur(); });
  els.timeSlider?.addEventListener('input', () => { app.timeOfDay = parseFloat(els.timeSlider.value); app.skyState = computeSkyState(app.timeOfDay); updateAtmosphere(0); updateTimeUI(); });
  els.timeFlowBtn?.addEventListener('click', () => { toggleFlow(); els.timeFlowBtn.blur(); });
  els.lightsToggle?.addEventListener('click', () => { togglePractical(); els.lightsToggle.blur(); });
  els.fairyToggle?.addEventListener('click', () => { toggleFairy(); els.fairyToggle.blur(); });
  els.snowToggle?.addEventListener('click', () => { toggleSnow(); els.snowToggle.blur(); });
  els.glowSlider?.addEventListener('input', () => {
    app.warmGlow = parseFloat(els.glowSlider.value);
    if (els.glowValue) els.glowValue.textContent = `${Math.round(app.warmGlow * 100)}%`;
    updateGlow();
  });
  $('resetViewBtn')?.addEventListener('click', (e) => { resetView(); e.currentTarget.blur(); });
  $('resetPropsBtn')?.addEventListener('click', (e) => { resetProps(); e.currentTarget.blur(); });
  $('orbitLeftBtn')?.addEventListener('click', (e) => { orbitBy(THREE.MathUtils.degToRad(-18)); e.currentTarget.blur(); });
  $('orbitRightBtn')?.addEventListener('click', (e) => { orbitBy(THREE.MathUtils.degToRad(18)); e.currentTarget.blur(); });
  $('zoomInBtn')?.addEventListener('click', (e) => { app.cameraOrbit.distance -= 0.55; updateCamera(); e.currentTarget.blur(); });
  $('zoomOutBtn')?.addEventListener('click', (e) => { app.cameraOrbit.distance += 0.55; updateCamera(); e.currentTarget.blur(); });
  if (els.glowValue) els.glowValue.textContent = `${Math.round(app.warmGlow * 100)}%`;
  syncToggles();
  window.addEventListener('keydown', (e) => {
    const tag = (e.target?.tagName || '').toUpperCase();
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.target?.isContentEditable) return;
    if (e.code === 'KeyQ') { state.keys.add('KeyQ'); if (!e.repeat) orbitBy(THREE.MathUtils.degToRad(-8)); e.preventDefault(); }
    else if (e.code === 'KeyE') { state.keys.add('KeyE'); if (!e.repeat) orbitBy(THREE.MathUtils.degToRad(8)); e.preventDefault(); }
    else if (e.code === 'KeyV') { if (!e.repeat) resetView(); }
    else if (e.code === 'KeyR') { if (!e.repeat) resetProps(); }
    else if (e.code === 'Space') { if (!e.repeat && tag !== 'BUTTON') { toggleSnow(); e.preventDefault(); } }
    else if (e.code === 'Escape') { if (state.mode === 'gift') { releaseGift(); state.mode = 'idle'; } else if (state.mode === 'carve') { app.snow.endStroke(); state.mode = 'idle'; state.strokeActive = false; } }
  });
  window.addEventListener('keyup', (e) => { state.keys.delete(e.code); });
  window.addEventListener('blur', () => { state.keys.clear(); });
  for (const el of document.querySelectorAll('button, input')) el.addEventListener('keydown', (e) => { if (e.code === 'Space' && el.tagName === 'BUTTON') { /* activate, never also toggle snow */ } });
}

// ---------------------------------------------------------------------------
// Frame loop
// ---------------------------------------------------------------------------
function frame(now) {
  if (!app.ready) return;
  requestAnimationFrame(frame);
  const rawDt = Math.max(0, (now - app.lastFrame) / 1000);
  app.lastFrame = now;
  const dt = Math.min(rawDt, 0.1);
  app.clock += dt;
  app.stats.frames = (app.stats.frames || 0) + 1;
  // Held keyboard orbit: continuous 112°/s, taps were applied on keydown.
  if (state.keys.has('KeyQ')) app.cameraOrbit.yaw -= THREE.MathUtils.degToRad(112) * dt;
  if (state.keys.has('KeyE')) app.cameraOrbit.yaw += THREE.MathUtils.degToRad(112) * dt;
  if (state.keys.has('KeyQ') || state.keys.has('KeyE')) updateCamera();
  if (app.timeFlow) {
    app.timeOfDay = (app.timeOfDay + dt * 0.36) % 24;
  }
  updateAtmosphere(dt);
  if (app.timeFlow || Math.floor(now / 200) !== app.stats._hudTick) {
    app.stats._hudTick = Math.floor(now / 200);
    updateTimeUI();
  }
  // Snow recovers against wall-clock seconds, even below 30 fps.
  app.snow.tick(Math.min(rawDt, 0.1));
  app.snowfall.enabled = app.ambientSnow;
  app.snowfall.tick(rawDt);
  app.treeMaterial.userData.windTime.value = app.dresser.time;
  app.starMaterial.userData.windTime.value = app.dresser.time;
  app.dresser.update(dt, app.camera);
  if (app.gifts.held) {
    app.gifts.setHoldTarget(app.gifts.held, heldTargetFromScreen(state.pointerClient.x, state.pointerClient.y));
  }
  app.gifts.update(dt);
  app.snowman.tick(dt);
  if (app.haloStar) app.haloStar.material.opacity = 0.42 + 0.10 * Math.sin(app.clock * 2.15);
  if (app.haloStar) app.haloStar.material.rotation = app.clock * 0.06;
  app.renderer.render(app.scene, app.camera);
  app.stats.snowActiveCells = app.snow.activeCellCount();
  app.stats.snowPeakDepth = app.snow.maxActiveDepth();
  app.stats.treeShed = app.dresser.activeShedCount();
  app.stats.heldGift = app.gifts.held ? app.gifts.held.label : null;
  app.stats.snowmanHop = app.snowman.hop;
  app.stats.mode = state.mode;
}

app.api = {
  setClock, togglePractical, toggleFairy, toggleSnow, toggleFlow, resetProps, resetView, orbitBy,
  clockText, phaseName,
};

init();
