import * as THREE from 'three';

const COUNT = 460;
const MIN_X = -1.85, MAX_X = 1.95, MIN_Y = -0.18, MAX_Y = 1.92, MIN_Z = -0.48, MAX_Z = 1.98;

function seeded(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 460 softly feathered round flakes drifting in one draw call. */
export class Snowfall {
  constructor(scene) {
    this.enabled = true;
    this.time = 0;
    this.rand = seeded(20261224);
    this.x = new Float32Array(COUNT); this.y = new Float32Array(COUNT); this.z = new Float32Array(COUNT);
    this.speed = new Float32Array(COUNT); this.phase = new Float32Array(COUNT);
    this.size = new Float32Array(COUNT); this.sway = new Float32Array(COUNT);
    const colors = new Float32Array(COUNT * 3);
    const positions = new Float32Array(COUNT * 3);
    const sizes = new Float32Array(COUNT);
    const rr = (a, b) => a + (b - a) * this.rand();
    for (let i = 0; i < COUNT; i++) {
      this.x[i] = rr(MIN_X, MAX_X); this.y[i] = rr(MIN_Y, MAX_Y); this.z[i] = rr(MIN_Z, MAX_Z);
      this.speed[i] = rr(0.095, 0.285); this.phase[i] = rr(0, Math.PI * 2);
      // Feathered display flakes: large enough to read at 1080p, small enough
      // never to turn into bright opaque dots over the night sky.
      this.size[i] = rr(0.007, 0.0185); this.sway[i] = rr(0.035, 0.13);
      sizes[i] = this.size[i];
      const warm = rr(0, 1) * 0.25;
      colors[i * 3] = 0.69 + (0.98 - 0.69) * warm;
      colors[i * 3 + 1] = 0.80 + (0.86 - 0.80) * warm;
      colors[i * 3 + 2] = 0.96 + (0.74 - 0.96) * warm;
      positions[i * 3] = this.x[i]; positions[i * 3 + 1] = this.y[i]; positions[i * 3 + 2] = this.z[i];
    }
    const geo = new THREE.BufferGeometry();
    this.posAttr = new THREE.BufferAttribute(positions, 3);
    this.posAttr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('position', this.posAttr);
    geo.setAttribute('aSize', new THREE.BufferAttribute(sizes, 1));
    geo.setAttribute('aColor', new THREE.BufferAttribute(colors, 3));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0.7), 4.0);
    this.uniforms = { uScale: { value: 1000 }, uOpacity: { value: 0.74 }, uWarm: { value: 0.0 } };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      blending: THREE.NormalBlending,
      toneMapped: false,
      vertexShader: /* glsl */ `
        attribute float aSize;
        attribute vec3 aColor;
        varying vec3 vColor;
        uniform float uScale;
        uniform float uWarm;
        void main() {
          vColor = mix(aColor, aColor * vec3(1.10, 0.94, 0.79), uWarm);
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          gl_PointSize = clamp(aSize * uScale / max(-mv.z, 0.5), 1.15, 14.0);
        }
      `,
      fragmentShader: /* glsl */ `
        precision highp float;
        varying vec3 vColor;
        uniform float uOpacity;
        void main() {
          vec2 p = gl_PointCoord * 2.0 - 1.0;
          float r = length(p);
          float alpha = smoothstep(1.0, 0.08, r);
          alpha *= 0.70 + 0.30 * smoothstep(0.62, 0.0, r);
          if (alpha < 0.012) discard;
          float sheen = 1.0 - 0.14 * length(p + vec2(0.28));
          gl_FragColor = vec4(vColor * sheen, alpha * uOpacity);
        }
      `,
    });
    this.points = new THREE.Points(geo, this.material);
    this.points.name = 'Yule_FallingSnow_Web';
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    scene.add(this.points);
  }

  setViewport(heightPx, fovDeg) {
    // Project world units to CSS-pixel-like sizes using the drawing buffer height.
    this.uniforms.uScale.value = heightPx / (2 * Math.tan(THREE.MathUtils.degToRad(fovDeg) * 0.5));
  }

  tick(dt) {
    this.points.visible = this.enabled;
    if (!this.enabled) return;
    const d = Math.min(Math.max(dt, 0), 0.1);
    this.time += d;
    const pos = this.posAttr.array;
    for (let i = 0; i < COUNT; i++) {
      const phase = this.phase[i], sp = this.speed[i];
      const sway = Math.sin(this.time * (0.72 + sp * 2.1) + phase);
      const cross = Math.cos(this.time * 0.61 + phase * 1.73);
      this.x[i] += (0.050 + sway * this.sway[i]) * d;
      this.z[i] += (0.012 + cross * this.sway[i] * 0.38) * d;
      this.y[i] -= sp * d;
      if (this.y[i] < MIN_Y) this.y[i] += MAX_Y - MIN_Y;
      if (this.x[i] > MAX_X) this.x[i] -= MAX_X - MIN_X;
      if (this.z[i] > MAX_Z) this.z[i] -= MAX_Z - MIN_Z;
      pos[i * 3] = this.x[i]; pos[i * 3 + 1] = this.y[i]; pos[i * 3 + 2] = this.z[i];
    }
    this.posAttr.needsUpdate = true;
  }

  reset() {
    this.time = 0;
    for (let i = 0; i < COUNT; i++) {
      this.y[i] = ((this.y[i] - MIN_Y) % (MAX_Y - MIN_Y) + (MAX_Y - MIN_Y)) % (MAX_Y - MIN_Y) + MIN_Y;
    }
  }
}
