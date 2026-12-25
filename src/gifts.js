import * as THREE from 'three';

const GRAVITY = 7.4;
const RESTITUTION = 0.57;
const HOLD_STIFFNESS = 190.0;
const HOLD_DAMPING = 19.0;
const SQUASH_STIFFNESS = 265.0;
const SQUASH_DAMPING = 8.8;
const TILT_STIFFNESS = 155.0;
const TILT_DAMPING = 7.6;
const MIN_SQUASH = 0.48;
const MAX_SQUASH = 1.38;
const BASE_SCALE = 1.96;

/**
 * Q-elastic parcels: pointer-following damped springs while held, gravity +
 * restitution + volume-preserving squash/stretch and gift↔gift stacking on release.
 */
export class GiftSystem {
  constructor({ root, snow, sources, solids, playBounds, callbacks = {} }) {
    this.root = root;
    this.snow = snow;
    this.solids = solids;
    this.play = playBounds;
    this.cb = callbacks;
    this.gifts = [];
    this.held = null;
    this._euler = new THREE.Euler();
    this._q = new THREE.Quaternion();
    this._v = new THREE.Vector3();
    this._v2 = new THREE.Vector3();

    sources.forEach((source, index) => {
      const mesh = source.mesh;
      mesh.position.set(0, 0, 0);
      mesh.rotation.set(0, 0, 0);
      mesh.scale.set(1, 1, 1);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      const geometry = mesh.geometry;
      geometry.computeBoundingBox();
      const bounds = geometry.boundingBox;
      const holder = new THREE.Group();
      holder.name = `Yule_Gift_${String(index + 1).padStart(2, '0')}`;
      holder.add(mesh);
      root.add(holder);
      const g = {
        index, label: holder.name, holder, mesh, geometry, bounds,
        baseScale: BASE_SCALE,
        baseHalfHeight: Math.max((bounds.max.y - bounds.min.y) * 0.5 * BASE_SCALE, 0.01),
        meshMidY: bounds.min.y + (bounds.max.y - bounds.min.y) * 0.5,
        homeXZ: new THREE.Vector2(source.home[0], source.home[1]),
        grabbed: false,
        center: new THREE.Vector3(),
        velocity: new THREE.Vector3(),
        heldTarget: new THREE.Vector3(),
        squash: 1, squashVelocity: 0,
        tilt: new THREE.Vector2(), tiltVelocity: new THREE.Vector2(),
        spinYaw: 0, spinVelocity: 0,
        supportedBy: null, supportFloorY: -Infinity, prevBottomY: 0,
        bounceCount: 0, stackBounceCount: 0, collisionCount: 0,
        lastImpactSpeed: 0, lastCollisionSpeed: 0,
        obbHalfX: 0.03, obbHalfZ: 0.03, obbLocalCenter: new THREE.Vector2(),
        obbAxisU: new THREE.Vector2(1, 0), obbAxisV: new THREE.Vector2(0, 1),
        collisionRadius: 0.05, halfWidthX: 0.04, halfWidthZ: 0.04, pickRadius: 0.1,
      };
      this._fitHorizontalObb(g);
      g.collisionRadius = Math.max(Math.max(g.obbHalfX, g.obbHalfZ) * BASE_SCALE * 1.08, 0.02);
      g.halfWidthX = Math.max(g.obbHalfX * BASE_SCALE, 0.017);
      g.halfWidthZ = Math.max(g.obbHalfZ * BASE_SCALE, 0.017);
      const sz = bounds.getSize(new THREE.Vector3());
      g.pickRadius = sz.length() * 0.5 * BASE_SCALE * 1.08;
      this.gifts.push(g);
    });
    for (const g of this.gifts) this.resetToHome(g);
  }

  /** Rotating-calipers style 0.5° minimum-area rectangle over vertex XZ cloud. */
  _fitHorizontalObb(g) {
    const pos = g.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 900));
    const pts = [];
    for (let i = 0; i < pos.count; i += stride) pts.push([pos.getX(i), pos.getZ(i)]);
    let bestArea = Infinity, bestMinU = 0, bestMaxU = 0, bestMinV = 0, bestMaxV = 0, bestDeg = 0;
    for (let s = 0; s < 180; s++) {
      const deg = s * 0.5;
      const th = THREE.MathUtils.degToRad(deg);
      const cu = Math.cos(th), su = Math.sin(th);
      let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
      for (const p of pts) {
        const pu = p[0] * cu + p[1] * su;
        const pv = -p[0] * su + p[1] * cu;
        if (pu < minU) minU = pu;
        if (pu > maxU) maxU = pu;
        if (pv < minV) minV = pv;
        if (pv > maxV) maxV = pv;
      }
      const area = (maxU - minU) * (maxV - minV);
      if (area < bestArea) {
        bestArea = area; bestMinU = minU; bestMaxU = maxU; bestMinV = minV; bestMaxV = maxV; bestDeg = deg;
      }
    }
    const th = THREE.MathUtils.degToRad(bestDeg);
    const bu = new THREE.Vector2(Math.cos(th), Math.sin(th));
    const bv = new THREE.Vector2(-Math.sin(th), Math.cos(th));
    const cu = (bestMinU + bestMaxU) * 0.5;
    const cv = (bestMinV + bestMaxV) * 0.5;
    g.obbHalfX = Math.max((bestMaxU - bestMinU) * 0.5, 0.01);
    g.obbHalfZ = Math.max((bestMaxV - bestMinV) * 0.5, 0.01);
    g.obbLocalCenter.copy(bu).multiplyScalar(cu).addScaledVector(bv, cv);
    g.obbAxisU.copy(bu);
    g.obbAxisV.copy(bv);
  }

  resetToHome(g) {
    g.grabbed = false;
    g.velocity.set(0, 0, 0);
    g.squash = 1; g.squashVelocity = 0;
    g.tilt.set(0, 0); g.tiltVelocity.set(0, 0);
    g.spinYaw = 0; g.spinVelocity = 0;
    g.supportedBy = null; g.supportFloorY = -Infinity;
    if (this.held === g) this.held = null;
    const floor = this.getSnowFloorY(g, g.homeXZ.x, g.homeXZ.y);
    g.center.set(g.homeXZ.x, floor + g.baseHalfHeight, g.homeXZ.y);
    g.prevBottomY = g.center.y - g.baseHalfHeight;
    g.heldTarget.copy(g.center);
    this._applyTransform(g);
  }

  resetAll() {
    this.held = null;
    for (const g of this.gifts) {
      g.velocity.set(0, 0, 0);
      g.bounceCount = 0; g.stackBounceCount = 0; g.collisionCount = 0;
      this.resetToHome(g);
    }
  }

  getSnowFloorY(g, atX = g.center.x, atZ = g.center.z) {
    return this.snow.supportHeight(atX, atZ, g.halfWidthX / Math.sqrt(Math.max(g.squash, MIN_SQUASH)), g.halfWidthZ / Math.sqrt(Math.max(g.squash, MIN_SQUASH)));
  }

  grab(g, atTarget) {
    g.grabbed = true;
    g.supportedBy = null;
    g.heldTarget.copy(atTarget);
    g.velocity.multiplyScalar(0.28);
    g.velocity.y += 0.22;
    g.squashVelocity += 0.85;
    g.spinVelocity *= 0.3;
    this.held = g;
    this.cb.onPickup?.(g);
  }

  setHoldTarget(g, rawTarget) {
    if (!g.grabbed) return;
    const target = this._v.copy(rawTarget);
    target.x = THREE.MathUtils.clamp(target.x, this.play.minX + g.collisionRadius, this.play.maxX - g.collisionRadius);
    target.z = THREE.MathUtils.clamp(target.z, this.play.minZ + g.collisionRadius, this.play.maxZ - g.collisionRadius);
    const clearance = g.collisionRadius / Math.sqrt(Math.max(g.squash, MIN_SQUASH));
    this._pushOutsideSolids(target, clearance, g);
    const floor = this.getSnowFloorY(g, target.x, target.z);
    target.y = THREE.MathUtils.clamp(target.y, floor + g.baseHalfHeight + 0.004, floor + g.baseHalfHeight + 0.92);
    g.heldTarget.copy(target);
  }

  release(g) {
    if (!g.grabbed) return;
    g.grabbed = false;
    g.spinVelocity = THREE.MathUtils.clamp(g.velocity.x * 4.2 - g.velocity.z * 1.3, -7, 7);
    if (this.held === g) this.held = null;
    this.cb.onRelease?.(g);
  }

  _applyTransform(g) {
    g.holder.position.copy(g.center);
    g.holder.quaternion.setFromEuler(this._euler.set(g.tilt.x, g.spinYaw, g.tilt.y, 'YXZ'));
    const hs = Math.max(g.squash, MIN_SQUASH);
    const ws = 1 / Math.sqrt(hs);
    g.mesh.scale.set(g.baseScale * ws, g.baseScale * hs, g.baseScale * ws);
    g.mesh.position.set(0, -g.baseHalfHeight * hs, 0);
    g.mesh.quaternion.identity();
  }

  _pushOutsideSolids(point, radius, carried = null) {
    for (let pass = 0; pass < 2; pass++) {
      for (const r of this.solids) {
        // A carried present floats above the low, soft snowman. Released
        // parcels still collide with it (and with the tree and buildings).
        if (carried?.grabbed && r.soft) continue;
        const x0 = r.x - radius, x1 = r.x + r.w + radius;
        const z0 = r.z - radius, z1 = r.z + r.d + radius;
        if (point.x > x0 && point.x < x1 && point.z > z0 && point.z < z1) {
          const dl = point.x - x0, dr = x1 - point.x, db = point.z - z0, df = z1 - point.z;
          const smallest = Math.min(dl, dr, db, df);
          if (smallest === dl) point.x = x0;
          else if (smallest === dr) point.x = x1;
          else if (smallest === db) point.z = z0;
          else point.z = z1;
        }
      }
    }
    point.x = THREE.MathUtils.clamp(point.x, this.play.minX + radius, this.play.maxX - radius);
    point.z = THREE.MathUtils.clamp(point.z, this.play.minZ + radius, this.play.maxZ - radius);
  }

  _resolveWalls(g) {
    const radius = g.collisionRadius;
    const { minX, maxX, minZ, maxZ } = this.play;
    if (g.center.x < minX + radius) { g.center.x = minX + radius; g.velocity.x = Math.abs(g.velocity.x) * 0.35; }
    else if (g.center.x > maxX - radius) { g.center.x = maxX - radius; g.velocity.x = -Math.abs(g.velocity.x) * 0.35; }
    if (g.center.z < minZ + radius) { g.center.z = minZ + radius; g.velocity.z = Math.abs(g.velocity.z) * 0.35; }
    else if (g.center.z > maxZ - radius) { g.center.z = maxZ - radius; g.velocity.z = -Math.abs(g.velocity.z) * 0.35; }
    for (const rect of this.solids) {
      // Tall solids block at all heights. A low prop only blocks when the
      // visual bottom of the parcel is actually below its crown.
      if (rect.top !== undefined && g.center.y - this.getHalfHeight(g) >= rect.top) continue;
      const x0 = rect.x - radius, x1 = rect.x + rect.w + radius;
      const z0 = rect.z - radius, z1 = rect.z + rect.d + radius;
      if (g.center.x > x0 && g.center.x < x1 && g.center.z > z0 && g.center.z < z1) {
        const dl = g.center.x - x0, dr = x1 - g.center.x, db = g.center.z - z0, df = z1 - g.center.z;
        const smallest = Math.min(dl, dr, db, df);
        if (smallest === dl) { g.center.x = x0; g.velocity.x = -Math.abs(g.velocity.x) * 0.3; }
        else if (smallest === dr) { g.center.x = x1; g.velocity.x = Math.abs(g.velocity.x) * 0.3; }
        else if (smallest === db) { g.center.z = z0; g.velocity.z = -Math.abs(g.velocity.z) * 0.3; }
        else { g.center.z = z1; g.velocity.z = Math.abs(g.velocity.z) * 0.3; }
      }
    }
  }

  getHalfHeight(g) { return g.baseHalfHeight * Math.max(g.squash, MIN_SQUASH); }
  getHalfWidthX(g) { return g.halfWidthX / Math.sqrt(Math.max(g.squash, MIN_SQUASH)); }
  getHalfWidthZ(g) { return g.halfWidthZ / Math.sqrt(Math.max(g.squash, MIN_SQUASH)); }

  tick(g, rawDelta) {
    const dt = THREE.MathUtils.clamp(rawDelta, 0, 1 / 30);
    if (dt <= 0) return;
    g.prevBottomY = g.center.y - this.getHalfHeight(g);
    if (g.grabbed) {
      const err = this._v.subVectors(g.heldTarget, g.center);
      const ax = err.x * HOLD_STIFFNESS - g.velocity.x * HOLD_DAMPING;
      const ay = err.y * HOLD_STIFFNESS - g.velocity.y * HOLD_DAMPING;
      const az = err.z * HOLD_STIFFNESS - g.velocity.z * HOLD_DAMPING;
      g.velocity.x += ax * dt; g.velocity.y += ay * dt; g.velocity.z += az * dt;
      const speed = g.velocity.length();
      if (speed > 5.5) g.velocity.multiplyScalar(5.5 / speed);
      g.center.addScaledVector(g.velocity, dt);
      this._pushOutsideSolids(g.center, g.collisionRadius, g);
      const holdFloor = this.getSnowFloorY(g) + g.baseHalfHeight * Math.max(g.squash, MIN_SQUASH);
      if (g.center.y < holdFloor) { g.center.y = holdFloor; g.velocity.y = Math.max(g.velocity.y, 0); }
      const tx = THREE.MathUtils.clamp(err.z * 2.3, -0.24, 0.24);
      const ty = THREE.MathUtils.clamp(-err.x * 2.3, -0.24, 0.24);
      g.tiltVelocity.x += ((tx - g.tilt.x) * TILT_STIFFNESS - g.tiltVelocity.x * TILT_DAMPING) * dt;
      g.tiltVelocity.y += ((ty - g.tilt.y) * TILT_STIFFNESS - g.tiltVelocity.y * TILT_DAMPING) * dt;
      g.tilt.addScaledVector(g.tiltVelocity, dt);
      g.spinVelocity *= Math.exp(-7 * dt);
      g.spinYaw += g.spinVelocity * dt;
      const springTarget = THREE.MathUtils.clamp(1 + ay * 0.006, 0.90, 1.16);
      g.squashVelocity += ((springTarget - g.squash) * SQUASH_STIFFNESS - g.squashVelocity * SQUASH_DAMPING) * dt;
      g.squash += g.squashVelocity * dt;
      g.squash = THREE.MathUtils.clamp(g.squash, MIN_SQUASH, MAX_SQUASH);
    } else {
      g.velocity.y -= GRAVITY * dt;
      const drag = Math.exp(-0.28 * dt);
      g.velocity.x *= drag; g.velocity.z *= drag;
      g.center.addScaledVector(g.velocity, dt);
      this._resolveWalls(g);
      g.spinYaw += g.spinVelocity * dt;
      g.spinVelocity *= Math.exp(-0.42 * dt);
      const surface = Math.max(this.getSnowFloorY(g), g.supportFloorY);
      const halfExtent = g.baseHalfHeight * g.squash;
      const bottom = g.center.y - halfExtent;
      if (bottom <= surface) {
        g.center.y = surface + halfExtent;
        const impact = -g.velocity.y;
        if (impact > 0.34) {
          const preVx = g.velocity.x, preVz = g.velocity.z;
          g.velocity.y = impact * RESTITUTION;
          g.velocity.x *= 0.69; g.velocity.z *= 0.69;
          g.lastImpactSpeed = impact;
          g.bounceCount++;
          g.squash = THREE.MathUtils.clamp(g.squash - Math.min(0.075 + impact * 0.090, 0.32), MIN_SQUASH, 1.0);
          g.squashVelocity -= Math.min(0.35 + impact * 0.42, 2.1);
          g.tiltVelocity.x += THREE.MathUtils.clamp(preVz * 1.15, -3.4, 3.4);
          g.tiltVelocity.y -= THREE.MathUtils.clamp(preVx * 1.15, -3.4, 3.4);
          g.spinVelocity += preVx * 1.8;
          this.cb.onFloorBounce?.(g, impact);
        } else {
          g.velocity.y = 0;
          const friction = Math.max(0, 1 - 10 * dt);
          g.velocity.x *= friction; g.velocity.z *= friction;
          g.spinVelocity *= Math.max(0, 1 - 8 * dt);
          if (Math.abs(g.velocity.x) < 0.006) g.velocity.x = 0;
          if (Math.abs(g.velocity.z) < 0.006) g.velocity.z = 0;
        }
      }
      g.squashVelocity += ((1 - g.squash) * SQUASH_STIFFNESS - g.squashVelocity * SQUASH_DAMPING) * dt;
      g.squash += g.squashVelocity * dt;
      g.squash = THREE.MathUtils.clamp(g.squash, MIN_SQUASH, MAX_SQUASH);
      g.tiltVelocity.x += (-g.tilt.x * TILT_STIFFNESS - g.tiltVelocity.x * TILT_DAMPING) * dt;
      g.tiltVelocity.y += (-g.tilt.y * TILT_STIFFNESS - g.tiltVelocity.y * TILT_DAMPING) * dt;
      g.tilt.addScaledVector(g.tiltVelocity, dt);
      g.tilt.x = THREE.MathUtils.clamp(g.tilt.x, -0.44, 0.44);
      g.tilt.y = THREE.MathUtils.clamp(g.tilt.y, -0.44, 0.44);
    }
    this._applyTransform(g);
  }

  /** World-space OBB in XZ, including spin, elastic tilt, and bulk from squash. */
  getObb(g) {
    const hs = Math.max(g.squash, MIN_SQUASH);
    const ws = 1 / Math.sqrt(hs);
    const q = this._q.setFromEuler(this._euler.set(g.tilt.x, g.spinYaw, g.tilt.y, 'YXZ'));
    const vo = this._v.set(0, -g.baseHalfHeight * hs, 0);
    const localMid = this._v2.set(
      g.obbLocalCenter.x * g.baseScale * ws,
      g.meshMidY * g.baseScale * hs,
      g.obbLocalCenter.y * g.baseScale * ws,
    );
    vo.add(localMid).applyQuaternion(q);
    const wx = g.center.x + vo.x, wz = g.center.z + vo.z;
    const u3 = new THREE.Vector3(g.obbAxisU.x * g.baseScale * ws, 0, g.obbAxisU.y * g.baseScale * ws).applyQuaternion(q);
    const v3 = new THREE.Vector3(g.obbAxisV.x * g.baseScale * ws, 0, g.obbAxisV.y * g.baseScale * ws).applyQuaternion(q);
    const ulen = Math.max(Math.hypot(u3.x, u3.z), 0.00001);
    const vlen = Math.max(Math.hypot(v3.x, v3.z), 0.00001);
    return {
      center: new THREE.Vector2(wx, wz),
      u: new THREE.Vector2(u3.x / ulen, u3.z / ulen),
      v: new THREE.Vector2(v3.x / vlen, v3.z / vlen),
      hx: g.obbHalfX * ulen + 0.0003,
      hz: g.obbHalfZ * vlen + 0.0003,
    };
  }

  _obbOverlap(a, b) {
    const dx = b.center.x - a.center.x, dz = b.center.y - a.center.y;
    const axes = [a.u, a.v, b.u, b.v];
    let minOverlap = Infinity;
    let nx = 0, nz = 0;
    for (const ax of axes) {
      const axisX = ax.x, axisZ = ax.y;
      const ra = Math.abs(a.u.x * axisX + a.u.y * axisZ) * a.hx + Math.abs(a.v.x * axisX + a.v.y * axisZ) * a.hz;
      const rb = Math.abs(b.u.x * axisX + b.u.y * axisZ) * b.hx + Math.abs(b.v.x * axisX + b.v.y * axisZ) * b.hz;
      const dist = dx * axisX + dz * axisZ;
      const overlap = ra + rb - Math.abs(dist);
      if (overlap <= 0) return null;
      if (overlap < minOverlap) {
        minOverlap = overlap;
        const sign = dist >= 0 ? 1 : -1;
        nx = axisX * sign; nz = axisZ * sign;
      }
    }
    return { nx, nz, overlap: minOverlap };
  }

  _registerSupportImpact(upper, support, impact) {
    upper.stackBounceCount++;
    upper.bounceCount++;
    upper.lastImpactSpeed = impact;
    const preVx = upper.velocity.x, preVz = upper.velocity.z;
    upper.squash = THREE.MathUtils.clamp(upper.squash - Math.min(0.052 + impact * 0.078, 0.27), MIN_SQUASH, 1.0);
    upper.squashVelocity -= Math.min(0.30 + impact * 0.38, 1.9);
    upper.tiltVelocity.x += THREE.MathUtils.clamp(preVz * 0.72, -2.2, 2.2);
    upper.tiltVelocity.y -= THREE.MathUtils.clamp(preVx * 0.72, -2.2, 2.2);
    support.squash = THREE.MathUtils.clamp(support.squash - Math.min(0.018 + impact * 0.020, 0.10), MIN_SQUASH, 1.0);
    support.squashVelocity -= Math.min(0.10 + impact * 0.105, 0.58);
    this.cb.onStackBounce?.(upper, support, impact);
  }

  _registerSideCollision(a, b, impact) {
    a.collisionCount++; b.collisionCount++;
    a.lastCollisionSpeed = Math.max(a.lastCollisionSpeed, impact);
    b.lastCollisionSpeed = Math.max(b.lastCollisionSpeed, impact);
    if (impact > 0.085) {
      const kick = Math.min(0.26 * impact, 0.42);
      a.squashVelocity -= kick;
      b.squashVelocity -= kick * 0.72;
    }
  }

  /** Six relaxation passes sharing the resting contact across all parcels. */
  _solveContacts() {
    for (const g of this.gifts) {
      if (!g.grabbed) { g.supportedBy = null; g.supportFloorY = -Infinity; }
    }
    const active = this.gifts.filter((g) => !g.grabbed).sort((a, b) => a.center.y - b.center.y);
    for (let pass = 0; pass < 6; pass++) {
      const allowImpulse = pass === 0;
      for (let i = 0; i < active.length; i++) {
        for (let j = i + 1; j < active.length; j++) {
          const lower = active[i], upper = active[j];
          if (lower.grabbed || upper.grabbed) continue;
          const lowerBottom = lower.center.y - this.getHalfHeight(lower);
          const lowerTop = lower.center.y + this.getHalfHeight(lower);
          const upperBottom = upper.center.y - this.getHalfHeight(upper);
          const upperTop = upper.center.y + this.getHalfHeight(upper);
          if (upperTop <= lowerBottom || upperBottom >= lowerTop + 0.004) continue;
          const obbA = this.getObb(lower), obbB = this.getObb(upper);
          const hit = this._obbOverlap(obbA, obbB);
          if (!hit) continue;
          const centerGap = upper.center.y - lower.center.y;
          const bottomGap = upperBottom - lowerTop;
          const shoulderTop = lowerTop - Math.min(this.getHalfHeight(lower) * 0.30, 0.012);
          const onTop = centerGap > 0 && bottomGap <= 0.004 &&
            (upperBottom >= shoulderTop || (upper.prevBottomY >= lowerTop - 0.004 && upperBottom >= lowerBottom + this.getHalfHeight(lower) * 0.45));
          if (onTop) {
            upper.supportedBy = lower;
            upper.supportFloorY = Math.max(upper.supportFloorY, lowerTop);
            const pen = -bottomGap;
            if (pen > 0) upper.center.y += pen;
            const relativeVy = upper.velocity.y - lower.velocity.y;
            if (relativeVy >= 0) continue;
            const impact = -relativeVy;
            if (allowImpulse && impact > 0.34) {
              const jolt = (1 + 0.46) * impact * 0.5;
              const halfH = this.getHalfHeight(lower);
              const floorGap = lower.center.y - halfH - this.getSnowFloorY(lower);
              const lowerResting = lower.velocity.y > -0.06 && (floorGap < 0.006 || lower.supportedBy !== null);
              if (lowerResting) {
                upper.velocity.y = impact * 0.46;
              } else {
                upper.velocity.y += jolt;
                lower.velocity.y -= jolt;
              }
              this._registerSupportImpact(upper, lower, impact);
            } else {
              upper.velocity.y = Math.max(upper.velocity.y, lower.velocity.y);
            }
          } else {
            const n = this._v.set(hit.nx, 0, hit.nz);
            const pen = hit.overlap + 0.0004;
            upper.center.addScaledVector(n, pen * 0.5);
            lower.center.addScaledVector(n, -pen * 0.5);
            const approaching = (upper.velocity.x - lower.velocity.x) * n.x + (upper.velocity.z - lower.velocity.z) * n.z;
            if (approaching < 0) {
              const impactSide = -approaching;
              if (allowImpulse && impactSide > 0.05) {
                const impulse = (1 + 0.38) * impactSide * 0.5;
                upper.velocity.addScaledVector(n, impulse);
                lower.velocity.addScaledVector(n, -impulse);
                if (impactSide > 0.06) {
                  this._registerSideCollision(upper, lower, impactSide);
                  this.cb.onSideCollision?.(upper, lower, impactSide);
                }
              }
            }
            this._resolveWalls(upper);
            this._resolveWalls(lower);
          }
        }
      }
    }
    for (const g of active) {
      const floor = Math.max(this.getSnowFloorY(g), g.supportFloorY);
      const bottom = g.center.y - this.getHalfHeight(g);
      if (bottom < floor) {
        g.center.y += floor - bottom;
        if (g.velocity.y < 0) g.velocity.y = 0;
      }
      this._applyTransform(g);
    }
  }

  update(dt) {
    for (const g of this.gifts) this.tick(g, dt);
    this._solveContacts();
  }

  rayPickDistance(g, origin, dir) {
    const radius = g.pickRadius * (0.5 + 0.5 * Math.sqrt(Math.max(g.squash, MIN_SQUASH)));
    const ocx = g.center.x - origin.x, ocy = g.center.y - origin.y, ocz = g.center.z - origin.z;
    const along = ocx * dir.x + ocy * dir.y + ocz * dir.z;
    if (along < 0) return -1;
    const closestSq = ocx * ocx + ocy * ocy + ocz * ocz - along * along;
    if (closestSq > radius * radius) return -1;
    return along - Math.sqrt(radius * radius - closestSq);
  }

  pickNearest(origin, dir) {
    let best = null, distance = Infinity;
    for (const g of this.gifts) {
      const d = this.rayPickDistance(g, origin, dir);
      if (d >= 0 && d < distance) { best = g; distance = d; }
    }
    return best ? { gift: best, distance } : null;
  }

  /** Hold anchor on the pointer's polyline: depth follows view direction + lift. */
  pointerHoldTarget(g, origin, forward, travel = 6.8) {
    const along = (g.center.x - origin.x) * forward.x + (g.center.y - origin.y) * forward.y + (g.center.z - origin.z) * forward.z - 0.025;
    return new THREE.Vector3(origin.x + forward.x * along, origin.y + forward.y * along + 0.14, origin.z + forward.z * along);
  }
}
