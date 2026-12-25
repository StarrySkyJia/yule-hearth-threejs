import * as THREE from 'three';

const GRAVITY = 8.5;
const LAUNCH_SPEED = 1.92;
const LAND_RESTITUTION = 0.48;
const SQUASH_STIFFNESS = 238.0;
const SQUASH_DAMPING = 6.8;
const WOBBLE_STIFFNESS = 118.0;
const WOBBLE_DAMPING = 5.4;
const BASE_SCALE = 1.96;

/**
 * A tolerant ray-sphere click target wrapped around the authored snowman.
 * Presses turn a spring-mounted body into a squash-and-wobble hop; every
 * landing kicks the same springs and a hard impact gives one smaller bounce.
 */
export class Snowman {
  constructor(mesh, { snow, restX, restZ, callbacks = {} }) {
    this.mesh = mesh;
    this.snow = snow;
    this.restX = restX; this.restZ = restZ;
    this.cb = callbacks;
    mesh.geometry.computeBoundingBox();
    const b = mesh.geometry.boundingBox;
    this.baseHalfHeight = (b.max.y - b.min.y) * 0.5 * BASE_SCALE;
    this.restOffset = (b.max.y + b.min.y) * 0.5; // authored bottom ≈ 0
    this.scale = BASE_SCALE;
    this.hop = 0;
    this.verticalVelocity = 0;
    this.grounded = true;
    this.squash = 1;
    this.squashVelocity = 0;
    this.wobble = 0;
    this.wobbleVelocity = 0;
    this.rockDirection = 1;
    this.clickCount = 0;
    this.hopCount = 0;
    this.landCount = 0;
    this.phase = 1.73;
    this.time = 0;
    this.lastImpact = 0;
    this.floatWobble = new THREE.Vector2();
    // Very small overhang is allowed: it gives the pressure-volume squash a
    // readable base deformation while keeping the authored origin planted.
    const pivot = b.min.y;
    // The GLB node still carries its authored placement for the diorama. This
    // mesh now lives under our ordinary rig, so clear X/Z and keep geometry
    // coordinates only (otherwise it would be offset twice).
    this.mesh.position.set(0, -pivot, 0);
    this.mesh.rotation.set(0, 0, 0);
    this.mesh.scale.set(1, 1, 1);
    this.tick(0);
  }

  get center() {
    const hS = Math.max(this.squash, 0.5);
    return new THREE.Vector3(this.restX, this.restY + this.hop + this.baseHalfHeight * hS, this.restZ);
  }

  get pickRadius() {
    return Math.max(this.baseHalfHeight, 0.058 * BASE_SCALE) * 1.085;
  }

  rayPickDistance(origin, dir) {
    const c = this.center;
    const ox = c.x - origin.x, oy = c.y - origin.y, oz = c.z - origin.z;
    const along = ox * dir.x + oy * dir.y + oz * dir.z;
    if (along < 0) return -1;
    const r = this.pickRadius;
    const closestSq = ox * ox + oy * oy + oz * oz - along * along;
    if (closestSq > r * r) return -1;
    return Math.max(0, along - Math.sqrt(r * r - closestSq));
  }

  click() {
    this.clickCount++;
    this.rockDirection = -this.rockDirection;
    if (this.grounded || this.hop < 0.012) {
      this.verticalVelocity = LAUNCH_SPEED;
      this.grounded = false;
      this.hopCount++;
    } else {
      this.verticalVelocity = Math.max(this.verticalVelocity + 0.72, 0.95);
    }
    this.squash = Math.max(0.68, this.squash - 0.165);
    this.squashVelocity += 1.55;
    this.wobbleVelocity += this.rockDirection * 2.15 + THREE.MathUtils.clamp(this.wobble * 0.6, -0.35, 0.35);
    this.cb.onClick?.(this);
  }

  _kickImpact(impact) {
    this.squash = Math.max(0.62, this.squash - Math.min(0.065 + impact * 0.035, 0.17));
    this.squashVelocity -= Math.min(0.25 + impact * 0.65, 1.45);
    this.wobbleVelocity += this.rockDirection * 0.75 * THREE.MathUtils.clamp(impact * 0.7, 0.25, 1.35);
  }

  tick(rawDt) {
    const dt = THREE.MathUtils.clamp(rawDt, 0, 1 / 30);
    this.time += dt;
    if (dt > 0) {
      if (!this.grounded) {
        this.verticalVelocity -= GRAVITY * dt;
        this.hop += this.verticalVelocity * dt;
        if (this.hop <= 0) {
          this.hop = 0;
          const impact = -this.verticalVelocity;
          this.lastImpact = impact;
          if (impact > 0.32) {
            this.verticalVelocity = impact * LAND_RESTITUTION;
            this.grounded = false;
          } else {
            this.verticalVelocity = 0;
            this.grounded = true;
            this.landCount++;
          }
          if (impact > 0.06) this._kickImpact(impact);
          this.cb.onLand?.(this, impact);
        }
      }
      const target = this.grounded ? 1 + 0.011 * Math.sin(this.time * 1000 * 0.0022 + this.phase) : 1;
      this.squashVelocity += ((target - this.squash) * SQUASH_STIFFNESS - this.squashVelocity * SQUASH_DAMPING) * dt;
      this.squash += this.squashVelocity * dt;
      this.squash = THREE.MathUtils.clamp(this.squash, 0.58, 1.32);
      const wobbleTarget = this.grounded ? 0 : THREE.MathUtils.clamp(this.verticalVelocity * this.rockDirection * 0.025, -0.06, 0.06);
      this.wobbleVelocity += ((wobbleTarget - this.wobble) * WOBBLE_STIFFNESS - this.wobbleVelocity * WOBBLE_DAMPING) * dt;
      this.wobble += this.wobbleVelocity * dt;
      this.wobble = THREE.MathUtils.clamp(this.wobble, -0.34, 0.34);
    }
    this.restY = this.snow.surfaceHeight(this.restX, this.restZ);
    const h = Math.max(this.squash, 0.5);
    const w = 1 / Math.sqrt(h);
    const rig = this.mesh.parent;
    rig.position.set(this.restX, this.restY + this.hop, this.restZ);
    rig.rotation.set(this.wobble * 0.14, 0, this.wobble);
    rig.scale.set(this.scale * w, this.scale * h, this.scale * w);
  }

  reset() {
    this.hop = 0; this.verticalVelocity = 0; this.grounded = true;
    this.squash = 1; this.squashVelocity = 0; this.wobble = 0; this.wobbleVelocity = 0;
    this.clickCount = 0; this.hopCount = 0; this.landCount = 0;
    this.tick(0);
  }
}
