import * as THREE from 'three';

/**
 * Yule Hearth powder field — a faithful web port of YuleSnowField.
 * The mesh conforms to the baked terrain; a 192×180 R8 texture carries the
 * live, circular indentations. Every touched texel recovers in exactly 0.5 s.
 */
export class SnowField {
  static COLS = 192;
  static ROWS = 180;
  static RECOVERY_SECONDS = 0.5;
  static MAX_DEPTH = 0.056;
  static BRUSH_RADIUS = 0.068;
  static BASE_THICKNESS = 0.012;
  static BED_DROP = 0.075;
  static TUCK_DEPTH = 0.09;
  static SURFACE_Y = -0.175;

  constructor({ heightData, maskFloat, maskBytes, depthTexture, albedoTexture }) {
    this.COLS = SnowField.COLS;
    this.ROWS = SnowField.ROWS;
    this.minX = -0.94;
    this.minZ = -0.28;
    this.width = 1.86;
    this.depth = 1.74;
    this.spacingX = this.width / (this.COLS - 1);
    this.spacingZ = this.depth / (this.ROWS - 1);
    this.bakeRes = 512;
    this.bakeMinX = -0.96856;
    this.bakeMinZ = -0.46;
    this.bakeSpanX = 1.93712;
    this.bakeSpanZ = 1.96;
    this.heightData = heightData;
    this.maskFloat = maskFloat;
    this.maskBytes = maskBytes;
    this.blockedRects = [];
    this.blockedCircles = [];

    // Painting/deformation work buffers (mirror of the Godot implementation).
    this.amplitude = new Float32Array(this.COLS * this.ROWS);
    this.timeLeft = new Float32Array(this.COLS * this.ROWS);
    // Keep the scalar field extent (`this.depth`) separate from the live
    // indentation grid; confusing the two made depressionAt read texels with
    // NaN indices and silently returned NaN for every ground contact.
    this.depthGrid = new Float32Array(this.COLS * this.ROWS);
    this.bytes = new Uint8Array(this.COLS * this.ROWS);
    this.activeCells = 0;
    this.dirty = false;
    this.lastValid = { x: 0, z: 0 };
    this.hasLastValid = false;
    this.strokeCount = 0;
    this.totalBrushedCells = 0;

    this.albedoTexture = albedoTexture;
    albedoTexture.flipY = false;
    albedoTexture.colorSpace = THREE.SRGBColorSpace;
    albedoTexture.minFilter = THREE.LinearFilter;
    albedoTexture.magFilter = THREE.LinearFilter;
    albedoTexture.generateMipmaps = false;
    albedoTexture.needsUpdate = true;

    // The R8 texture must sample the SAME byte buffer that tick() updates.
    depthTexture.image.data = this.bytes;
    depthTexture.needsUpdate = true;
    this.uniforms = {
      yDepthTex: { value: depthTexture },
      yBaseHeightTex: { value: new THREE.DataTexture(heightData, 512, 512, THREE.RedFormat, THREE.FloatType) },
      yMaskTex: { value: new THREE.DataTexture(maskBytes, 512, 512, THREE.RedFormat, THREE.UnsignedByteType) },
      yAlbedoTex: { value: albedoTexture },
    };
    for (const tex of [this.uniforms.yBaseHeightTex.value, this.uniforms.yMaskTex.value]) {
      tex.minFilter = THREE.NearestFilter;
      tex.magFilter = THREE.NearestFilter;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      tex.generateMipmaps = false;
      tex.unpackAlignment = 1;
      tex.needsUpdate = true;
    }
    this.material = this._makeMaterial();
    this.mesh = new THREE.Mesh(this._buildGeometry(), this.material);
    this.mesh.name = 'Yule_PowderField_Web';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.receiveShadow = true;
  }

  _buildGeometry() {
    const pos = new Float32Array(this.COLS * this.ROWS * 3);
    const uv = new Float32Array(this.COLS * this.ROWS * 2);
    const nor = new Float32Array(this.COLS * this.ROWS * 3);
    for (let iz = 0; iz < this.ROWS; iz++) {
      const v = iz / (this.ROWS - 1);
      for (let ix = 0; ix < this.COLS; ix++) {
        const u = ix / (this.COLS - 1);
        const k = iz * this.COLS + ix;
        pos[k * 3] = this.minX + u * this.width;
        pos[k * 3 + 1] = SnowField.SURFACE_Y;
        pos[k * 3 + 2] = this.minZ + v * this.depth;
        uv[k * 2] = u;
        uv[k * 2 + 1] = v;
        nor[k * 3 + 1] = 1;
      }
    }
    const indices = [];
    for (let iz = 0; iz < this.ROWS - 1; iz++) {
      const wz0 = this.minZ + iz * this.spacingZ;
      const wz1 = wz0 + this.spacingZ;
      for (let ix = 0; ix < this.COLS - 1; ix++) {
        // The paint bake and the live field have different resolutions.
        // Sample the baked mask through world space, not with raw texel indices.
        const wx0 = this.minX + ix * this.spacingX;
        const wx1 = wx0 + this.spacingX;
        const m00 = this.snowMaskAt(wx0, wz0);
        const m10 = this.snowMaskAt(wx1, wz0);
        const m01 = this.snowMaskAt(wx0, wz1);
        const m11 = this.snowMaskAt(wx1, wz1);
        if (Math.max(m00, m10, m01, m11) < 0.03) continue;
        const i00 = iz * this.COLS + ix;
        const i10 = i00 + 1;
        const i01 = i00 + this.COLS;
        const i11 = i01 + 1;
        // CCW seen from above (+Y normals) in Three.js right-handed space.
        indices.push(i00, i01, i10, i10, i01, i11);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    g.setIndex(indices);
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0, 0.6), 4);
    return g;
  }

  _makeMaterial() {
    const m = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.0,
      dithering: true,
    });
    const vertexDecl = /* glsl */ `
      uniform sampler2D yDepthTex;
      uniform sampler2D yBaseHeightTex;
      uniform sampler2D yMaskTex;
      varying vec2 vYFieldUv;
      varying float vYLocalDepth;
      const vec2 yBakeRes = vec2(512.0);
      const vec2 yBakeOrigin = vec2(-0.96856, -0.46);
      const vec2 yBakeExtent = vec2(1.93712, 1.96);
      const vec2 yFieldOrigin = vec2(-0.94, -0.28);
      const vec2 yFieldExtent = vec2(1.86, 1.74);
      const float yBaseThickness = 0.012;
      const float yTuckDepth = 0.09;
      const float yMaxDepth = 0.056;

      vec2 yWorldToBakeUv(vec2 xz) { return (xz - yBakeOrigin) / yBakeExtent; }
      float yHeightTap(vec2 tc) {
        return textureLod(yBaseHeightTex, (tc + vec2(0.5)) / yBakeRes, 0.0).r;
      }
      float yGroundHeightWorld(vec2 xz) {
        vec2 st = clamp(yWorldToBakeUv(xz) * yBakeRes - vec2(0.5), vec2(0.0), yBakeRes - vec2(1.0));
        vec2 i0 = floor(st);
        vec2 f = st - i0;
        float a = yHeightTap(i0);
        float b = yHeightTap(i0 + vec2(1.0, 0.0));
        float c = yHeightTap(i0 + vec2(0.0, 1.0));
        float d = yHeightTap(i0 + vec2(1.0, 1.0));
        return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
      }
      vec2 yFieldToUv(vec2 xz) { return clamp((xz - yFieldOrigin) / yFieldExtent, 0.0, 1.0); }
      float yMaskAt(vec2 xz) { return textureLod(yMaskTex, yWorldToBakeUv(xz), 0.0).r; }
      float yDepthAt(vec2 xz) { return textureLod(yDepthTex, yFieldToUv(xz), 0.0).r; }
      float ySurfaceOffsetWorld(vec2 xz) {
        float m = yMaskAt(xz);
        float dn = yDepthAt(xz);
        float ring = 0.0;
        const int RN = 8;
        for (int i = 0; i < RN; i++) {
          float a = float(i) / float(RN) * 6.28318530718;
          ring += yDepthAt(xz + vec2(cos(a), sin(a)) * 0.021);
        }
        ring /= float(RN);
        float rim = max(ring - dn, 0.0) * yMaxDepth * 0.65 * m;
        float dep = dn * yMaxDepth * m;
        return yBaseThickness * m + rim - dep - yTuckDepth * (1.0 - m);
      }
      float ySurfaceYWorld(vec2 xz) { return yGroundHeightWorld(xz) + ySurfaceOffsetWorld(xz); }
    `;
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>\n${vertexDecl}`)
        .replace('#include <beginnormal_vertex>', /* glsl */ `
          vec2 yWxz = position.xz;
          float yEps = 0.018;
          float yHl = ySurfaceYWorld(yWxz - vec2(yEps, 0.0));
          float yHr = ySurfaceYWorld(yWxz + vec2(yEps, 0.0));
          float yHz0 = ySurfaceYWorld(yWxz - vec2(0.0, yEps));
          float yHz1 = ySurfaceYWorld(yWxz + vec2(0.0, yEps));
          vec3 objectNormal = normalize(vec3(-(yHr - yHl) / (2.0 * yEps), 1.0, -(yHz1 - yHz0) / (2.0 * yEps)));
        `)
        .replace('#include <begin_vertex>', /* glsl */ `
          vec3 transformed = vec3(position.x, ySurfaceYWorld(yWxz), position.z);
          vYFieldUv = uv;
          vYLocalDepth = yDepthAt(yWxz) * yMaskAt(yWxz);
        `);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', /* glsl */ `#include <common>
          uniform sampler2D yAlbedoTex;
          varying vec2 vYFieldUv;
          varying float vYLocalDepth;
        `)
        .replace('#include <map_fragment>', /* glsl */ `
          vec3 yPaint = texture2D(yAlbedoTex, vYFieldUv).rgb;
          float yD = clamp(vYLocalDepth / 0.056, 0.0, 1.0);
          vec3 yFresh = mix(yPaint, vec3(0.90, 0.94, 1.0), 0.78);
          vec3 yPacked = mix(vec3(0.25, 0.39, 0.69), yFresh, 0.10);
          vec3 ySnowAlb = mix(yFresh, yPacked, smoothstep(0.025, 0.68, yD)) * mix(1.0, 0.68, smoothstep(0.025, 0.90, yD));
          float yGrain = sin(vYFieldUv.x * 1431.0 + sin(vYFieldUv.y * 997.0)) * sin(vYFieldUv.y * 1553.0);
          diffuseColor = vec4(ySnowAlb + vec3(0.008, 0.010, 0.014) * yGrain, 1.0);
        `)
        .replace('#include <roughnessmap_fragment>', /* glsl */ `
          float roughnessFactor = mix(0.94, 0.56, smoothstep(0.03, 0.75, clamp(vYLocalDepth / 0.056, 0.0, 1.0)));
        `);
    };
    m.customProgramCacheKey = () => 'yule-snowfield-web-v1';
    return m;
  }

  // ---------- baked terrain sampling ----------
  groundHeightAt(x, z) {
    let fx = ((x - this.bakeMinX) / this.bakeSpanX) * 512 - 0.5;
    let fz = ((z - this.bakeMinZ) / this.bakeSpanZ) * 512 - 0.5;
    fx = Math.min(511, Math.max(0, fx));
    fz = Math.min(511, Math.max(0, fz));
    const ix = Math.min(510, Math.floor(fx));
    const iz = Math.min(510, Math.floor(fz));
    const tx = fx - ix, tz = fz - iz;
    const i = iz * 512 + ix;
    const a = this.heightData[i], b = this.heightData[i + 1];
    const c = this.heightData[i + 512], d = this.heightData[i + 513];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }

  snowMaskAt(x, z) {
    let fx = ((x - this.bakeMinX) / this.bakeSpanX) * 512 - 0.5;
    let fz = ((z - this.bakeMinZ) / this.bakeSpanZ) * 512 - 0.5;
    fx = Math.min(511, Math.max(0, fx));
    fz = Math.min(511, Math.max(0, fz));
    const ix = Math.min(510, Math.floor(fx));
    const iz = Math.min(510, Math.floor(fz));
    const tx = fx - ix, tz = fz - iz;
    const i = iz * 512 + ix;
    const a = this.maskFloat[i], b = this.maskFloat[i + 1];
    const c = this.maskFloat[i + 512], d = this.maskFloat[i + 513];
    return (a + (b - a) * tx) * (1 - tz) + (c + (d - c) * tx) * tz;
  }

  containsWorldXZ(x, z) {
    return x >= this.minX && x <= this.minX + this.width && z >= this.minZ && z <= this.minZ + this.depth;
  }

  isCarveablePoint(x, z) {
    return this.containsWorldXZ(x, z) && this.snowMaskAt(x, z) > 0.12;
  }

  depressionAt(x, z) {
    if (!this.containsWorldXZ(x, z)) return 0;
    let fx = ((x - this.minX) / this.width) * (this.COLS - 1);
    let fz = ((z - this.minZ) / this.depth) * (this.ROWS - 1);
    fx = Math.min(this.COLS - 1, Math.max(0, fx));
    fz = Math.min(this.ROWS - 1, Math.max(0, fz));
    const ix = Math.min(this.COLS - 2, Math.floor(fx));
    const iz = Math.min(this.ROWS - 2, Math.floor(fz));
    const tx = fx - ix, tz = fz - iz;
    const i = iz * this.COLS + ix;
    const d = this.depthGrid;
    // Metres, not a normalized texel depth: depthGrid stores world-space
    // depression and surfaceHeight() subtracts it directly.
    return (d[i] * (1 - tx) + d[i + 1] * tx) * (1 - tz) + (d[i + this.COLS] * (1 - tx) + d[i + this.COLS + 1] * tx) * tz;
  }

  surfaceHeight(x, z) {
    return this.groundHeightAt(x, z) + SnowField.BASE_THICKNESS * this.snowMaskAt(x, z) - this.depressionAt(x, z);
  }

  /** Highest powder point under a parcel's footprint (5×5 footprint samples). */
  supportHeight(x, z, halfX = 0.04, halfZ = 0.04) {
    let best = this.surfaceHeight(x, z);
    for (let iz = 0; iz < 5; iz++) {
      const oz = THREE.MathUtils.lerp(-halfZ, halfZ, iz / 4);
      for (let ix = 0; ix < 5; ix++) {
        const ox = THREE.MathUtils.lerp(-halfX, halfX, ix / 4);
        const h = this.surfaceHeight(x + ox, z + oz);
        if (h > best) best = h;
      }
    }
    return best;
  }

  // ---------- carving & recovery ----------
  _blockedAt(x, z) {
    for (const r of this.blockedRects) {
      if (x >= r.x && x <= r.x + r.w && z >= r.z && z <= r.z + r.d) return true;
    }
    for (const c of this.blockedCircles) {
      const dx = x - c.x, dz = z - c.z;
      if (dx * dx + dz * dz < c.r * c.r) return true;
    }
    return false;
  }

  beginStroke(x, z) {
    this.hasLastValid = false;
    this.strokeCount++;
    if (this.containsWorldXZ(x, z)) {
      this._stampPoint(x, z);
      this.lastValid.x = x;
      this.lastValid.z = z;
      this.hasLastValid = true;
      return true;
    }
    return false;
  }

  strokeToWorld(x, z) {
    if (!this.containsWorldXZ(x, z)) {
      this.hasLastValid = false;
      return false;
    }
    if (this.hasLastValid) this._stampSegment(this.lastValid.x, this.lastValid.z, x, z);
    else this._stampPoint(x, z);
    this.lastValid.x = x;
    this.lastValid.z = z;
    this.hasLastValid = true;
    return true;
  }

  endStroke() {
    this.hasLastValid = false;
  }

  _stampSegment(ax, az, bx, bz) {
    const dx = bx - ax, dz = bz - az;
    const d = Math.hypot(dx, dz);
    const steps = Math.max(1, Math.ceil(d / (SnowField.BRUSH_RADIUS * 0.22)));
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      this._stampPoint(ax + dx * t, az + dz * t);
    }
  }

  _stampPoint(wx, wz) {
    const R = SnowField.BRUSH_RADIUS;
    const lc = (wx - this.minX) / this.spacingX;
    const lr = (wz - this.minZ) / this.spacingZ;
    const reachX = Math.ceil(R / this.spacingX);
    const reachZ = Math.ceil(R / this.spacingZ);
    const ix0 = Math.max(2, Math.floor(lc) - reachX);
    const ix1 = Math.min(this.COLS - 3, Math.ceil(lc) + reachX);
    const iz0 = Math.max(2, Math.floor(lr) - reachZ);
    const iz1 = Math.min(this.ROWS - 3, Math.ceil(lr) + reachZ);
    let touched = false;
    for (let iz = iz0; iz <= iz1; iz++) {
      const wzc = this.minZ + iz * this.spacingZ;
      for (let ix = ix0; ix <= ix1; ix++) {
        const wxc = this.minX + ix * this.spacingX;
        const dx = wxc - wx, dz = wzc - wz;
        const r2 = dx * dx + dz * dz;
        if (r2 >= R * R) continue;
        if (this._blockedAt(wxc, wzc)) continue;
        const m = this.snowMaskAt(wxc, wzc);
        if (m < 0.2) continue;
        const norm = 1 - r2 / (R * R);
        const edgeScale = Math.min(1, Math.max(0, (m - 0.2) / 0.55));
        const target = SnowField.MAX_DEPTH * norm * Math.sqrt(norm) * edgeScale;
        const idx = iz * this.COLS + ix;
        const peak = Math.max(this.depthGrid[idx], target);
        const existingAmp = this.timeLeft[idx] > 0 ? this.amplitude[idx] : 0;
        this.amplitude[idx] = Math.max(peak, existingAmp);
        this.depthGrid[idx] = peak;
        this.timeLeft[idx] = SnowField.RECOVERY_SECONDS;
        this.bytes[idx] = Math.round(Math.min(1, Math.max(0, peak / SnowField.MAX_DEPTH)) * 255);
        touched = true;
      }
    }
    if (touched) {
      this.dirty = true;
      this.totalBrushedCells++;
    }
  }

  tick(dt) {
    let active = 0;
    const tc = this.timeLeft, amp = this.amplitude, dep = this.depthGrid, bytes = this.bytes;
    for (let i = 0; i < tc.length; i++) {
      let t = tc[i];
      if (t <= 0) continue;
      t -= dt;
      if (t <= 0) {
        tc[i] = 0; amp[i] = 0; dep[i] = 0; bytes[i] = 0;
      } else {
        tc[i] = t;
        const d = amp[i] * (t / SnowField.RECOVERY_SECONDS);
        dep[i] = d;
        bytes[i] = Math.round(Math.min(1, Math.max(0, d / SnowField.MAX_DEPTH)) * 255);
        active++;
      }
      this.dirty = true;
    }
    this.activeCells = active;
    if (this.dirty) {
      this.uniforms.yDepthTex.value.needsUpdate = true;
      this.dirty = false;
    }
  }

  maxActiveDepth() {
    let m = 0;
    for (let i = 0; i < this.depthGrid.length; i++) if (this.depthGrid[i] > m) m = this.depthGrid[i];
    return m;
  }

  activeCellCount() {
    let n = 0;
    for (let i = 0; i < this.timeLeft.length; i++) if (this.timeLeft[i] > 0) n++;
    return n;
  }

  reset() {
    this.amplitude.fill(0);
    this.timeLeft.fill(0);
    this.depthGrid.fill(0);
    this.bytes.fill(0);
    this.activeCells = 0;
    this.dirty = false;
    this.hasLastValid = false;
    this.uniforms.yDepthTex.value.needsUpdate = true;
  }
}
