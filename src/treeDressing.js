import * as THREE from 'three';

const LIGHT_COUNT = 36;
const CAP_COUNT = 44;
const SHED_COUNT = 56;
const ACCUMULATION_SECONDS = 30.0;
const WOBBLE_STIFFNESS = 128.0;
const WOBBLE_DAMPING = 8.2;
const PULSE_STIFFNESS = 178.0;
const PULSE_DAMPING = 9.0;
const TAU = Math.PI * 2;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const clamp = THREE.MathUtils.clamp;
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};

/** Shared vertex wind GLSL for the painted tree and its little star. */
export const TREE_WIND_VERTEX = /* glsl */ `
  vec3 yuleWind(vec3 p, float tt, float speed, float strength) {
    float w = clamp(p.y / 0.55, 0.0, 1.25);
    float sway = pow(w, 1.65);
    float gust = 0.62 + 0.38 * sin(tt * speed * 0.47 + 0.6);
    float lean = sin(tt * speed) * gust;
    float secondary = sin(tt * speed * 2.1 + 1.4) * 0.24;
    float breeze = sin(tt * speed * 1.7 + p.z * 3.3 + p.x * 2.6);
    p.x += strength * sway * (lean * 0.82 + secondary) + 0.005 * w * breeze;
    p.z += strength * sway * (cos(tt * speed * 0.83 + 0.3) * 0.40 + breeze * 0.22);
    return p;
  }
`;

export function createTreeMaterial(albedo, emissive) {
  const mat = new THREE.MeshStandardMaterial({
    map: albedo,
    emissiveMap: emissive,
    emissive: new THREE.Color(1, 1, 1),
    emissiveIntensity: 0.2,
    roughness: 0.95,
    metalness: 0.0,
  });
  const wind = { value: 0 };
  mat.userData.windTime = wind;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.yWindTime = wind;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nuniform float yWindTime;\n${TREE_WIND_VERTEX}`)
      .replace('#include <begin_vertex>', /* glsl */ `
        vec3 transformed = vec3(position);
        transformed = yuleWind(transformed, yWindTime, 1.35, 0.040);
      `);
  };
  mat.customProgramCacheKey = () => 'yule-tree-wind-v1';
  return mat;
}

function rgbaTexture(size, pixelFn) {
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const nx = ((x + 0.5) / size) * 2 - 1;
      const ny = ((y + 0.5) / size) * 2 - 1;
      const px = pixelFn(nx, ny);
      const i = (y * size + x) * 4;
      data[i] = px[0]; data[i + 1] = px[1]; data[i + 2] = px[2]; data[i + 3] = px[3];
    }
  }
  const tex = new THREE.DataTexture(data, size, size, THREE.RGBAFormat, THREE.UnsignedByteType);
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

function sampleTreeProfile(posAttr) {
  const profile = new Float32Array(32).fill(0.03);
  const buckets = Array.from({ length: 32 }, () => []);
  // Local mesh bounds are nearly centred on the rig; this matches Godot's _center.
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (let i = 0; i < posAttr.count; i++) {
    const x = posAttr.getX(i), z = posAttr.getZ(i);
    if (x < minX) minX = x; if (x > maxX) maxX = x;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  const center = new THREE.Vector3((minX + maxX) * 0.5, 0, (minZ + maxZ) * 0.5);
  for (let i = 0; i < posAttr.count; i++) {
    const h = posAttr.getY(i);
    if (h < 0 || h > 0.62) continue;
    const b = clamp(Math.floor(h / 0.02), 0, 31);
    buckets[b].push(Math.hypot(posAttr.getX(i) - center.x, posAttr.getZ(i) - center.z));
  }
  for (let b = 0; b < 32; b++) {
    if (!buckets[b].length) continue;
    buckets[b].sort((a, c) => a - c);
    const idx = clamp(Math.floor((buckets[b].length - 1) * 0.87), 0, buckets[b].length - 1);
    profile[b] = Math.max(buckets[b][idx], 0.018);
  }
  const smoothed = new Float32Array(32);
  for (let b = 0; b < 32; b++) {
    const left = profile[Math.max(b - 1, 0)], right = profile[Math.min(b + 1, 31)];
    smoothed[b] = profile[b] * 0.62 + Math.max(left, right) * 0.26 + Math.min(left, right) * 0.12;
  }
  const radiusAt = (height) => {
    const sample = clamp(height / 0.02, 0, 31);
    const lo = Math.floor(sample), hi = Math.min(lo + 1, 31);
    return THREE.MathUtils.lerp(smoothed[lo], smoothed[hi], sample - lo);
  };
  return { center, radiusAt };
}

function makeCapGeometry() {
  const segments = 12;
  const positions = [];
  const push = (v) => positions.push(v.x, v.y, v.z);
  const p = (angle, radiusFrac, height) => {
    const scallop = 1 + 0.14 * Math.sin(angle * 3 + 0.7) + 0.09 * Math.cos(angle * 5 - 0.3);
    const r = radiusFrac * scallop;
    return new THREE.Vector3(
      Math.cos(angle) * r + 0.03 * (1 - radiusFrac),
      height,
      Math.sin(angle) * r - 0.02 * (1 - radiusFrac),
    );
  };
  const apex = new THREE.Vector3(0.03, 1.0, -0.02);
  const bottom = new THREE.Vector3(0.0, -0.24, 0.0);
  for (let s = 0; s < segments; s++) {
    const a0 = (s / segments) * TAU, a1 = ((s + 1) / segments) * TAU;
    const outer0 = p(a0, 1, 0.04), outer1 = p(a1, 1, 0.04);
    const inner0 = p(a0, 0.56, 0.66), inner1 = p(a1, 0.56, 0.66);
    // Three.js CCW winding viewed from above.
    push(outer0); push(inner0); push(outer1);
    push(outer1); push(inner0); push(inner1);
    push(inner0); push(apex); push(inner1);
    push(bottom); push(outer1); push(outer0);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.computeVertexNormals();
  return g;
}

/**
 * Fairy-light garland, accumulating bough snow and sloughed snow + spring rig.
 * Everything is parented to the tree rig in unscaled trunk-local coordinates.
 */
export class TreeDresser {
  constructor({ rig, treeGeometry }) {
    this.rig = rig;
    this.treeGeometry = treeGeometry;
    this.baseScale = 1.96;
    this.rand = mulberry32(20261225);
    this.time = 0;
    this.accumulation = 0.18;
    this.accumulationEnabled = true;
    this.fairyEnabled = true;
    this.wobble = new THREE.Vector2();
    this.wobbleVelocity = new THREE.Vector2();
    this.pulse = 0;
    this.pulseVelocity = 0;
    this.shakeCount = 0;
    this.shedEmitted = 0;
    this._q = new THREE.Quaternion();
    this._invRig = new THREE.Quaternion();
    this._m = new THREE.Matrix4();
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();
    this._s = new THREE.Vector3();
    this.frostColor = new THREE.Color(0.92, 0.96, 1.0);

    const posAttr = treeGeometry.attributes.position;
    const { center, radiusAt } = sampleTreeProfile(posAttr);
    this.center = center;
    this.radiusAt = radiusAt;
    this._buildFairyLights();
    this._buildSnowCaps(posAttr);
    this._buildShedPool();
    this._refreshLights();
    this._refreshCaps();
    this._applyPose();
  }

  _windOffsetLocal(p, out) {
    const t = this.time;
    const w = clamp(p.y / 0.55, 0, 1.25);
    const sway = Math.pow(w, 1.65);
    const gust = 0.62 + 0.38 * Math.sin(t * 1.35 * 0.47 + 0.6);
    const lean = Math.sin(t * 1.35) * gust;
    const secondary = Math.sin(t * 1.35 * 2.1 + 1.4) * 0.24;
    const breeze = Math.sin(t * 1.35 * 1.7 + p.z * 3.3 + p.x * 2.6);
    const strength = 0.04;
    return out.set(
      strength * sway * (lean * 0.82 + secondary) + 0.005 * w * breeze,
      0,
      strength * sway * (Math.cos(t * 1.35 * 0.83 + 0.3) * 0.40 + breeze * 0.22),
    );
  }

  _buildFairyLights() {
    const palette = [
      new THREE.Color(1.0, 0.20, 0.15), new THREE.Color(1.0, 0.68, 0.20), new THREE.Color(0.20, 1.0, 0.64),
      new THREE.Color(0.18, 0.72, 1.0), new THREE.Color(0.72, 0.36, 1.0), new THREE.Color(1.0, 0.88, 0.68),
    ];
    this.lights = [];
    const turns = 5.6;
    for (let i = 0; i < LIGHT_COUNT; i++) {
      const t = i / (LIGHT_COUNT - 1);
      const h = THREE.MathUtils.lerp(0.492, 0.082, Math.pow(t, 0.92));
      const angle = 0.55 + t * TAU * turns + Math.sin(t * 31.0) * 0.07;
      const r = this.radiusAt(h) + 0.0032;
      this.lights.push({
        anchor: new THREE.Vector3(this.center.x + Math.cos(angle) * r, h, this.center.z + Math.sin(angle) * r),
        color: palette[(i * 5 + Math.floor(i / 6) * 2) % palette.length],
        phase: i * 1.913 + (this.rand() * 0.6 - 0.3),
        speed: THREE.MathUtils.lerp(2.25, 4.35, this.rand()),
        haloSize: THREE.MathUtils.lerp(0.022, 0.032, this.rand()),
        beadSize: THREE.MathUtils.lerp(0.0062, 0.0090, this.rand()),
      });
    }
    this._randomPalette = palette;
    const glowTex = rgbaTexture(64, (nx, ny) => {
      const r = Math.hypot(nx, ny);
      const core = Math.exp(-r * r * 34);
      const bloom = Math.exp(-r * r * 7) * 0.34;
      const a = clamp((core + bloom) * smoothstep(1.0, 0.72, r), 0, 1);
      return [255, 255, 255, Math.round(a * 255)];
    });
    this.haloMat = new THREE.MeshBasicMaterial({
      map: glowTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false,
      color: 0xffffff, toneMapped: false, side: THREE.DoubleSide,
    });
    this.halos = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.haloMat, LIGHT_COUNT);
    this.halos.name = 'FairyLight_Halos'; this.halos.frustumCulled = false; this.halos.renderOrder = 4;
    this.rig.add(this.halos);
    this.beadMat = new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false });
    this.beads = new THREE.InstancedMesh(new THREE.SphereGeometry(0.5, 8, 6), this.beadMat, LIGHT_COUNT);
    this.beads.name = 'FairyLight_Beads'; this.beads.frustumCulled = false;
    this.rig.add(this.beads);
    for (let i = 0; i < LIGHT_COUNT; i++) {
      this.halos.setColorAt(i, new THREE.Color(1, 1, 1));
      this.beads.setColorAt(i, new THREE.Color(1, 1, 1));
    }
    this._checkColor = new THREE.Color();
  }

  _buildSnowCaps(posAttr) {
    this.caps = [];
    for (let i = 0; i < CAP_COUNT; i++) {
      const t = (i + 0.5) / CAP_COUNT;
      const hHint = THREE.MathUtils.lerp(0.078, 0.435, Math.pow(t, 0.92));
      const angle = i * 2.399963 + 0.35 + Math.sin(i * 1.71) * 0.24;
      const radial = new THREE.Vector3(Math.cos(angle), 0, Math.sin(angle));
      const tangent = new THREE.Vector3(-Math.sin(angle), 0, Math.cos(angle));
      const r = this.radiusAt(hHint) * THREE.MathUtils.lerp(0.42, 0.80, this.rand());
      const tx = this.center.x + radial.x * r, tz = this.center.z + radial.z * r;
      let topY = hHint, found = false;
      for (let vi = 0; vi < posAttr.count; vi++) {
        const dx = posAttr.getX(vi) - tx, dz = posAttr.getZ(vi) - tz;
        if (dx * dx + dz * dz <= 0.000144) {
          const vy = posAttr.getY(vi);
          if (!found || vy > topY) topY = vy;
          found = true;
        }
      }
      const width = THREE.MathUtils.lerp(0.007, 0.012, this.rand());
      const height = THREE.MathUtils.lerp(0.004, 0.007, this.rand());
      const depth = THREE.MathUtils.lerp(0.006, 0.011, this.rand());
      this.caps.push({
        anchor: new THREE.Vector3(tx, topY - height * 0.45, tz), radial, tangent, width, height, depth,
        threshold: (i / CAP_COUNT) * 0.89,
      });
    }
    const capMat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(0.88, 0.92, 0.97), roughness: 0.96, metalness: 0.0,
      emissive: new THREE.Color(0.88, 0.92, 0.97), emissiveIntensity: 0.055, side: THREE.DoubleSide,
    });
    this.capsMesh = new THREE.InstancedMesh(makeCapGeometry(), capMat, CAP_COUNT);
    this.capsMesh.name = 'AccumulatedSnow_Caps'; this.capsMesh.frustumCulled = false; this.capsMesh.castShadow = false;
    this.rig.add(this.capsMesh);
  }

  _buildShedPool() {
    this.shed = Array.from({ length: SHED_COUNT }, () => ({
      active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), age: 0, life: 1, size: 0.012,
    }));
    const flakeTex = rgbaTexture(64, (nx, ny) => {
      const r = Math.hypot(nx, ny), ang = Math.atan2(ny, nx);
      const rMod = r * (1 + 0.18 * Math.sin(ang * 5 + 0.8) + 0.11 * Math.cos(ang * 3 - 0.4));
      const a = smoothstep(0.94, 0.56, rMod);
      return [235, 245, 255, Math.round(a * 255)];
    });
    this.shedMat = new THREE.MeshBasicMaterial({
      map: flakeTex, transparent: true, depthWrite: false, toneMapped: false,
      color: 0xffffff, opacity: 1.0, side: THREE.DoubleSide,
    });
    this.shedMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), this.shedMat, SHED_COUNT);
    this.shedMesh.name = 'SloughedSnow_Flakes'; this.shedMesh.frustumCulled = false; this.shedMesh.renderOrder = 3;
    this.rig.add(this.shedMesh);
    for (let i = 0; i < SHED_COUNT; i++) this.shedMesh.setColorAt(i, new THREE.Color(0.93, 0.97, 1.0));
    this._zero = new THREE.Matrix4().makeScale(0, 0, 0);
    for (let i = 0; i < SHED_COUNT; i++) this.shedMesh.setMatrixAt(i, this._zero);
  }

  _refreshLights(camera = null) {
    const inv = this._invRigQuat || this._q.identity();
    const off = this._v;
    for (let i = 0; i < LIGHT_COUNT; i++) {
      const L = this.lights[i];
      this._windOffsetLocal(L.anchor, off);
      const x = L.anchor.x + off.x, y = L.anchor.y, z = L.anchor.z + off.z;
      const wave = Math.sin(this.time * L.speed + L.phase);
      const sparkle = 0.5 + 0.5 * wave;
      const gate = 0.22 + 0.78 * Math.pow(sparkle, 1.45);
      const breath = 0.92 + 0.08 * Math.sin(this.time * 0.83 + i * 0.4);
      const factor = this.fairyEnabled ? gate * breath * 2.65 : 0;
      const tint = this._checkColor.setRGB(L.color.r * factor, L.color.g * factor, L.color.b * factor);
      if (this.fairyEnabled) {
        const halo = L.haloSize * (0.84 + 0.22 * gate);
        this._v2.set(x, y, z);
        this._m.compose(this._v2, inv, this._s.set(halo, halo, halo));
        this.halos.setMatrixAt(i, this._m);
        this.halos.setColorAt(i, tint);
        const bead = L.beadSize;
        this._v2.set(x, y, z);
        this._m.compose(this._v2, inv, this._s.set(bead, bead, bead));
        this.beads.setMatrixAt(i, this._m);
        this.beads.setColorAt(i, new THREE.Color(L.color.r * factor * 1.35, L.color.g * factor * 1.35, L.color.b * factor * 1.35));
      } else {
        this.halos.setMatrixAt(i, this._zero);
        this.beads.setMatrixAt(i, this._zero);
      }
    }
    this.halos.instanceMatrix.needsUpdate = true;
    this.beads.instanceMatrix.needsUpdate = true;
    if (this.halos.instanceColor) this.halos.instanceColor.needsUpdate = true;
    if (this.beads.instanceColor) this.beads.instanceColor.needsUpdate = true;
  }

  _refreshCaps() {
    const off = this._v3 || (this._v3 = new THREE.Vector3());
    const a = this._capA || (this._capA = new THREE.Vector3());
    const b = this._capB || (this._capB = new THREE.Vector3());
    const d = this._capD || (this._capD = new THREE.Vector3());
    for (let i = 0; i < CAP_COUNT; i++) {
      const c = this.caps[i];
      const g = Math.max(smoothstep(c.threshold, c.threshold + 0.155, this.accumulation), 0.00001);
      const spread = Math.sqrt(g);
      const thickness = (g * g * 0.78 + g * 0.22) * 0.55;
      this._windOffsetLocal(c.anchor, off);
      const px = c.anchor.x + off.x;
      const py = c.anchor.y + off.y - c.height * thickness * 0.42;
      const pz = c.anchor.z + off.z;
      // Basis columns: tangent*width*spread, up*height*thickness, -radial*depth*spread.
      const m = this._m.makeBasis(
        a.copy(c.tangent).multiplyScalar(c.width * spread),
        b.set(0, c.height * thickness, 0),
        d.copy(c.radial).multiplyScalar(-c.depth * spread),
      );
      m.setPosition(px, py, pz);
      this.capsMesh.setMatrixAt(i, m);
    }
    this.capsMesh.instanceMatrix.needsUpdate = true;
  }

  _refreshShed(dt, camera) {
    if (!this._shedQuat) {
      this._shedQuat = new THREE.Quaternion();
      this._scratchPos = new THREE.Vector3();
      this._scratchScale = new THREE.Vector3();
      this._shedColor = new THREE.Color();
    }
    this._invRig.copy(this.rig.quaternion).invert();
    const billboardQuat = this._shedQuat.copy(this._invRig).multiply(camera.quaternion);
    for (let i = 0; i < SHED_COUNT; i++) {
      const s = this.shed[i];
      if (!s.active) { this.shedMesh.setMatrixAt(i, this._zero); continue; }
      s.age += dt;
      if (s.age >= s.life) { s.active = false; this.shedMesh.setMatrixAt(i, this._zero); continue; }
      s.vel.y -= 0.62 * dt;
      const drag = Math.exp(-0.42 * dt);
      s.vel.x *= drag; s.vel.z *= drag;
      const flutter = Math.sin(s.age * 12 + i * 1.9) * 0.016;
      s.pos.x += (s.vel.x + flutter) * dt;
      s.pos.y += s.vel.y * dt;
      s.pos.z += (s.vel.z + flutter * 0.6) * dt;
      const lifeT = s.age / s.life;
      const size = s.size * (1 - smoothstep(0.62, 1.0, lifeT));
      const fade = 1 - smoothstep(0.78, 1.0, lifeT);
      this._m.compose(s.pos, billboardQuat, this._scratchScale.set(size, size, size));
      this.shedMesh.setMatrixAt(i, this._m);
      this._shedColor.setRGB(0.93 * fade, 0.97 * fade, 1.0 * fade);
      this.shedMesh.setColorAt(i, this._shedColor);
    }
    this.shedMesh.instanceMatrix.needsUpdate = true;
    if (this.shedMesh.instanceColor) this.shedMesh.instanceColor.needsUpdate = true;
  }

  _applyPose() {
    this.rig.rotation.set(this.wobble.x, 0, this.wobble.y);
    this.rig.scale.set(
      this.baseScale * (1 + this.pulse * 0.46),
      this.baseScale * (1 + this.pulse),
      this.baseScale * (1 + this.pulse * 0.46),
    );
  }

  update(delta, camera) {
    const dt = clamp(delta, 0, 0.1);
    this.time += dt;
    if (this.accumulationEnabled && this.accumulation < 1.0) {
      this.accumulation = Math.min(1.0, this.accumulation + dt / ACCUMULATION_SECONDS);
    }
    this.wobbleVelocity.x += (-this.wobble.x * WOBBLE_STIFFNESS - this.wobbleVelocity.x * WOBBLE_DAMPING) * dt;
    this.wobbleVelocity.y += (-this.wobble.y * WOBBLE_STIFFNESS - this.wobbleVelocity.y * WOBBLE_DAMPING) * dt;
    this.wobble.addScaledVector(this.wobbleVelocity, dt);
    this.pulseVelocity += (-this.pulse * PULSE_STIFFNESS - this.pulseVelocity * PULSE_DAMPING) * dt;
    this.pulse += this.pulseVelocity * dt;
    if (this.wobble.lengthSq() < 2e-8 && this.wobbleVelocity.lengthSq() < 4e-8) {
      this.wobble.set(0, 0); this.wobbleVelocity.set(0, 0);
    }
    if (Math.abs(this.pulse) < 5e-5 && Math.abs(this.pulseVelocity) < 4e-4) {
      this.pulse = 0; this.pulseVelocity = 0;
    }
    this._applyPose();
    this._invRigQuat = this._q.copy(this.rig.quaternion).invert();
    this._refreshLights();
    this._refreshCaps();
    this._refreshShed(dt, camera);
  }

  shake(sideBias = 0) {
    const direction = sideBias >= 0 ? 1 : -1;
    this.shakeCount++;
    this.wobbleVelocity.x += 1.18 * direction;
    this.wobbleVelocity.y += 0.62 - 0.22 * Math.abs(sideBias);
    this.pulseVelocity -= 1.02;
    const emitted = this._emitShed();
    this._refreshCaps();
    return emitted;
  }

  _randRange(a, b) { return a + (b - a) * this.rand(); }
  _randInt(a, b) { return Math.floor(this._randRange(a, b + 1)); }

  _emitShed() {
    const prior = this.accumulation;
    const visibleCaps = Math.round(prior * 1.15 * CAP_COUNT);
    this.accumulation = Math.max(0, prior * 0.18);
    const wanted = Math.trunc(clamp(14 + prior * 52, 14, SHED_COUNT));
    let emitted = 0;
    for (let i = 0; i < SHED_COUNT; i++) {
      const s = this.shed[i];
      if (emitted >= wanted) { s.active = false; continue; }
      let anchorIndex = 0;
      if (visibleCaps > 0) {
        anchorIndex = (i * 7 + this.shakeCount * 3 + this._randInt(0, 2)) % visibleCaps;
        anchorIndex = clamp(anchorIndex, 0, CAP_COUNT - 1);
      }
      const c = this.caps[anchorIndex];
      const spread = this._randRange(-0.017, 0.017);
      s.pos.copy(c.anchor)
        .addScaledVector(c.radial, this._randRange(0.001, 0.014))
        .addScaledVector(c.tangent, spread);
      s.pos.y += 0.004;
      s.vel.copy(c.radial).multiplyScalar(this._randRange(0.035, 0.105))
        .addScaledVector(c.tangent, this._randRange(-0.045, 0.045));
      s.vel.x += this._randRange(-0.018, 0.018);
      s.vel.y += this._randRange(0.025, 0.105);
      s.vel.z += this._randRange(-0.014, 0.014);
      s.age = 0; s.life = this._randRange(0.80, 1.52); s.size = this._randRange(0.0070, 0.0130); s.active = true;
      emitted++;
    }
    this.shedEmitted += emitted;
    return emitted;
  }

  resetSnow(amount = 0.18, clearWobble = true) {
    this.accumulation = clamp(amount, 0, 1);
    if (clearWobble) {
      this.wobble.set(0, 0); this.wobbleVelocity.set(0, 0);
      this.pulse = 0; this.pulseVelocity = 0;
      for (let i = 0; i < SHED_COUNT; i++) { this.shed[i].active = false; this.shedMesh.setMatrixAt(i, this._zero); }
      this.shedMesh.instanceMatrix.needsUpdate = true;
      this._applyPose();
    }
    this._refreshCaps();
  }

  activeShedCount() { return this.shed.filter((s) => s.active).length; }
  visibleCapCount() {
    return this.caps.filter((c) => smoothstep(c.threshold, c.threshold + 0.155, this.accumulation) > 0.04).length;
  }
  wobbleDegrees() { return THREE.MathUtils.radToDeg(this.wobble.length()); }
}
