import * as THREE from 'three';

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const smoothstep = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const wrap180 = (d) => ((((d + 180) % 360) + 360) % 360) - 180;

/**
 * Pure 24-hour theatre state. Geometry of the sky is painted in az/v so the
 * whole crescent of aurora ribbons stays visible from a low diorama camera.
 */
export function computeSkyState(hours) {
  const t = ((hours % 24) + 24) % 24;
  const angle = ((t - 6) / 24) * Math.PI * 2;
  const solar = Math.sin(angle);
  const lunar = -solar;
  const daylight = smoothstep(-0.10, 0.24, solar);
  const twilight = Math.exp(-Math.pow(solar / 0.24, 2));
  const night = 1 - daylight;
  const sunAz = wrap180(((t - 12) / 24) * 360);
  // Place the 22:00 moon in the open sky between the masthead and the dock,
  // not behind the subtitle or the observatory panel.
  const moonAz = wrap180(((t - 22) / 24) * 360 + 17);
  const sunV = 0.425 + Math.max(solar, 0) * 0.040;
  const moonV = 0.412 + Math.max(lunar, 0) * 0.082;
  return {
    t, solar, lunar, daylight, twilight, night, sunAz,
    sunV, moonV, moonAz,
    sunVisible: smoothstep(-0.035, 0.025, solar),
    moonVisible: smoothstep(0.015, 0.12, lunar) * (1 - daylight * 0.88),
    moonPhase: 0.72,
    aurora: 1.0,
    stars: 1.0,
  };
}

const skyVertex = /* glsl */ `
  varying vec3 vSkyDir;
  void main() {
    vSkyDir = normalize(position);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

// Analytic curtains, star lattice and moon disc transcribed from the project's
// Godot sky shader. A display transform keeps the ribbons saturated on the web.
const skyFragment = /* glsl */ `
  precision highp float;
  varying vec3 vSkyDir;
  uniform float sky_time;
  uniform float daylight;
  uniform float twilight;
  uniform float aurora_strength;
  uniform float star_strength;
  uniform float sun_azimuth;
  uniform float sun_v;
  uniform float sun_visible;
  uniform float moon_azimuth;
  uniform float moon_v;
  uniform float moon_visible;
  uniform float moon_phase;
  const vec3 night_zenith = vec3(0.014, 0.026, 0.088);
  const vec3 night_horizon = vec3(0.048, 0.105, 0.235);
  const vec3 day_zenith = vec3(0.125, 0.32, 0.63);
  const vec3 day_horizon = vec3(0.58, 0.78, 0.92);
  const vec3 sunset_glow = vec3(1.0, 0.48, 0.27);
  const vec3 sun_color = vec3(1.0, 0.82, 0.58);
  const vec3 moon_color = vec3(0.90, 0.94, 1.0);

  float hash21(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float ribbon(float az, float t, float freq, float speed) {
    float warp = sin(az * 5.4 + t * 0.17 * speed) * 1.35 + sin(az * 11.2 - t * 0.11 * speed) * 0.45;
    float fold = sin(az * freq * 1.85 + warp + t * 0.21 * speed);
    float fine = sin(az * freq * 3.6 - warp * 0.73 - t * 0.31 * speed);
    return 0.50 + 0.30 * fold + 0.14 * fine;
  }
  float rays(vec2 p, float t) {
    float a = sin(p.x * 64.0 + sin(p.x * 11.3 + t * 0.25) * 2.7 + t * 0.38);
    float b = sin(p.x * 131.0 - sin(p.x * 17.1 - t * 0.17) * 1.8 - t * 0.22);
    float c = sin(p.x * 23.0 + p.y * 38.0 - t * 0.30);
    return 0.50 + 0.28 * a + 0.14 * b + 0.08 * c;
  }
  vec3 aurora_curtain(float az, float v, float base, vec3 low, vec3 high, float seed, float gain) {
    float h = v - base;
    float foot = smoothstep(-0.015, 0.012, h);
    float waist = exp(-max(h, 0.0) * 8.5);
    float shimmer = rays(vec2(az + seed, v), sky_time);
    float soft = exp(-max(h, 0.0) * 3.5) * 0.14;
    vec3 tint = mix(low, high, smoothstep(0.010, 0.115, h) * 0.85);
    float edge = exp(-abs(h + 0.004) * 30.0) * 0.12;
    return tint * (foot * (waist * (0.24 + 0.62 * shimmer) + soft) + foot * edge) * gain;
  }
  vec3 moon_paint(float az, float v, float phase) {
    float daz = atan(sin(az - moon_azimuth), cos(az - moon_azimuth));
    vec2 rel = vec2(daz * 0.98, v - moon_v);
    float r = 0.020;
    float d = length(rel);
    float disk = smoothstep(r, r - 0.003, d);
    float offset = mix(-1.25, 1.25, phase);
    float sd = length(rel - vec2(offset * r * 1.08, -offset * r * 0.22));
    float lit = smoothstep(r, r - 0.005, sd);
    float face = mix(lit, 1.0, smoothstep(0.08, 0.22, phase) * 0.35);
    float mottled = 0.84 + 0.16 * sin(rel.x * 240.0 + sin(rel.y * 260.0) * 1.8) * sin(rel.y * 210.0);
    float halo = exp(-d * 38.0) * 0.13 + exp(-d * 12.0) * 0.035;
    return moon_color * (disk * face * mottled * 1.58 + halo * (0.5 + 0.5 * disk));
  }
  void main() {
    vec3 dir = normalize(vSkyDir);
    float az = atan(dir.x, -dir.z);
    float v = clamp(dir.y + 1.0, 0.0, 1.0);
    float t = sky_time;
    vec3 night_base = mix(night_horizon, night_zenith, smoothstep(0.36, 0.64, v));
    vec3 day = mix(day_horizon, day_zenith, smoothstep(0.38, 0.70, v));
    vec3 col = mix(night_base, day, smoothstep(0.0, 1.0, daylight));
    float sun_delta = atan(sin(az - sun_azimuth), cos(az - sun_azimuth));
    float horizon_band = exp(-pow((v - 0.39) * 11.0, 2.0));
    col += sunset_glow * twilight * horizon_band * (0.18 + 0.68 * exp(-abs(sun_delta) * 1.15));

    float night = (1.0 - daylight) * (1.0 - 0.48 * twilight);
    vec2 suv = vec2(az * 30.0, v * 85.0);
    vec2 cell = floor(suv);
    vec2 fr = fract(suv) - 0.5;
    float rnd = hash21(cell + 2.13);
    float lit = step(0.925, rnd);
    float twinkle = 0.70 + 0.30 * sin(t * (1.1 + rnd * 2.1) + rnd * 52.0);
    vec2 jitter = (vec2(hash21(cell + 3.1), hash21(cell + 7.7)) - 0.5) * 0.48;
    float rad = 0.065 + 0.085 * hash21(cell + 11.3);
    float star = smoothstep(rad, rad * 0.25, length(fr - jitter));
    vec3 star_col = mix(vec3(0.72, 0.84, 1.0), vec3(1.0, 0.87, 0.70), hash21(cell + 23.0));
    col += star_col * star * lit * twinkle * night * star_strength * (0.50 + 0.50 * hash21(cell + 17.0));

    float aur = (1.0 - daylight * 0.96) * aurora_strength * (0.72 + 0.28 * (1.0 - twilight));
    if (aur > 0.002) {
      float lobe1 = 0.74 + 0.26 * sin(az * 3.2 + t * 0.075 + 0.4);
      float b1 = 0.400 + 0.014 * ribbon(az, t, 3.25, 1.0) + 0.006 * sin(az * 9.0 - t * 0.09);
      vec3 c1 = aurora_curtain(az, v, b1, vec3(0.05, 0.95, 0.52), vec3(0.48, 0.20, 0.90), 0.0, 0.52 * lobe1);
      float lobe2 = 0.70 + 0.30 * sin(az * 4.1 - t * 0.061 + 1.75);
      float b2 = 0.448 + 0.012 * ribbon(az + 1.2, t, 4.4, -0.82) + 0.006 * sin(az * 12.0 + t * 0.07);
      vec3 c2 = aurora_curtain(az, v, b2, vec3(0.06, 0.78, 0.68), vec3(0.18, 0.44, 0.92), 1.37, 0.34 * lobe2);
      col += (c1 + c2) * aur;
    }
    if (sun_visible > 0.001) {
      vec2 rel = vec2(sun_delta * 0.98, v - sun_v);
      float d = length(rel);
      float disk = smoothstep(0.020, 0.014, d);
      float corona = exp(-d * 26.0) * 0.28 + exp(-d * 9.0) * 0.05;
      col += sun_color * (disk * 2.4 + corona) * sun_visible;
    }
    if (moon_visible > 0.001) col += moon_paint(az, v, moon_phase) * moon_visible * night;

    // Gentle display curve: luminous, still inky, with emerald/violet kept apart.
    col = max(col, vec3(0.0));
    vec3 mapped = 1.0 - exp(-col * vec3(1.12, 1.14, 1.20));
    mapped = pow(mapped, vec3(0.84));
    // Lift the indigo night floor a touch so the azure horizon reads on screens.
    mapped += vec3(0.006, 0.010, 0.026) * (1.0 - daylight) * (1.0 - twilight * 0.6);
    gl_FragColor = vec4(mapped, 1.0);
  }
`;

export class SkyDome {
  constructor(scene) {
    this.uniforms = {
      sky_time: { value: 0 },
      daylight: { value: 0 }, twilight: { value: 0 },
      aurora_strength: { value: 1 }, star_strength: { value: 1 },
      sun_azimuth: { value: 0 }, sun_v: { value: 0.43 }, sun_visible: { value: 0 },
      moon_azimuth: { value: -0.3 }, moon_v: { value: 0.49 }, moon_visible: { value: 1 }, moon_phase: { value: 0.72 },
    };
    const mat = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: skyVertex,
      fragmentShader: skyFragment,
      side: THREE.BackSide,
      depthWrite: false,
      depthTest: false,
      fog: false,
      toneMapped: false,
    });
    // Must sit inside the camera's far plane: an oversized sphere gets
    // frustum-clipped wholesale even though its faces are drawn from inside.
    this.mesh = new THREE.Mesh(new THREE.SphereGeometry(78, 64, 40), mat);
    this.mesh.name = 'Yule_AnalyticAuroraDome';
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = -1000;
    scene.add(this.mesh);
  }

  setState(state, skyTime) {
    const u = this.uniforms;
    u.sky_time.value = skyTime;
    u.daylight.value = state.daylight;
    u.twilight.value = state.twilight;
    u.aurora_strength.value = state.aurora;
    u.star_strength.value = state.stars;
    u.sun_azimuth.value = THREE.MathUtils.degToRad(state.sunAz);
    u.sun_v.value = state.sunV;
    u.sun_visible.value = state.sunVisible;
    u.moon_azimuth.value = THREE.MathUtils.degToRad(state.moonAz);
    u.moon_v.value = state.moonV;
    u.moon_visible.value = state.moonVisible;
    u.moon_phase.value = state.moonPhase;
  }
}
