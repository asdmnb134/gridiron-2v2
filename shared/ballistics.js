import { BALL } from './constants.js?v=mxfga0cs';

// Deterministic fixed-step football flight. Used by the server simulation,
// the client ball renderer and the QB trajectory preview so they all agree.
export function stepBall(p, v, dt = BALL.step) {
  const sp = Math.hypot(v[0], v[1], v[2]);
  const k = BALL.drag * sp;
  v[0] -= k * v[0] * dt;
  v[1] -= (BALL.gravity + k * v[1]) * dt;
  v[2] -= k * v[2] * dt;
  p[0] += v[0] * dt;
  p[1] += v[1] * dt;
  p[2] += v[2] * dt;
}

// State of a thrown ball t seconds after release (no collisions).
export function ballAt(origin, vel, t) {
  const p = origin.slice(), v = vel.slice();
  const n = Math.floor(t / BALL.step);
  for (let i = 0; i < n; i++) stepBall(p, v);
  const rem = t - n * BALL.step;
  if (rem > 0) stepBall(p, v, rem);
  return { p, v };
}

// Sample the flight path until the ball reaches the ground. Returns flat array [x,y,z,...].
export function trajectory(origin, vel, maxT = 6, sampleEvery = 2, groundY = BALL.radius) {
  const p = origin.slice(), v = vel.slice();
  const out = [p[0], p[1], p[2]];
  const steps = Math.floor(maxT / BALL.step);
  for (let i = 1; i <= steps; i++) {
    stepBall(p, v);
    if (p[1] <= groundY) {
      out.push(p[0], groundY, p[2]);
      break;
    }
    if (i % sampleEvery === 0) out.push(p[0], p[1], p[2]);
  }
  return out;
}

export function powerToSpeed(power) {
  const t = Math.min(1, Math.max(0, power));
  return BALL.minSpeed + (BALL.maxSpeed - BALL.minSpeed) * t;
}

// yaw: 0 faces +z, increases toward +x (three.js convention: rotation.y)
export function launchVelocity(yaw, pitchRad, power) {
  const s = powerToSpeed(power);
  const c = Math.cos(pitchRad);
  return [Math.sin(yaw) * c * s, Math.sin(pitchRad) * s, Math.cos(yaw) * c * s];
}

// Horizontal carry distance at which a descending ball passes height targetY.
// Returns -1 if the ball never gets up to targetY.
export function carryDistance(originY, pitch, power, targetY) {
  const v = launchVelocity(0, pitch, power);
  const p = [0, originY, 0];
  let prevY = p[1], prevZ = 0, maxY = p[1];
  for (let i = 0; i < 1200; i++) {
    stepBall(p, v);
    if (p[1] > maxY) maxY = p[1];
    if (v[1] < 0 && p[1] <= targetY) {
      if (maxY < targetY) return -1;
      const u = (prevY - targetY) / ((prevY - p[1]) || 1);
      return prevZ + (p[2] - prevZ) * u;
    }
    prevY = p[1]; prevZ = p[2];
  }
  return -1;
}

const peakCache = new Map();
// Launch angle that maximises carry for a given power (cached).
export function peakPitch(originY, power, targetY) {
  const key = `${power.toFixed(3)}|${originY.toFixed(1)}|${targetY.toFixed(1)}`;
  let r = peakCache.get(key);
  if (r) return r;
  let a = BALL.minLaunchDeg * Math.PI / 180, b = BALL.maxLaunchDeg * Math.PI / 180;
  for (let i = 0; i < 24; i++) {
    const m1 = a + (b - a) / 3, m2 = b - (b - a) / 3;
    if (carryDistance(originY, m1, power, targetY) < carryDistance(originY, m2, power, targetY)) a = m1; else b = m2;
  }
  const pitch = (a + b) / 2;
  r = { pitch, range: carryDistance(originY, pitch, power, targetY) };
  if (peakCache.size > 2000) peakCache.clear();
  peakCache.set(key, r);
  return r;
}

// Aim a throw of fixed power at a target point. Picks the lower (faster) arc.
// target[1] is the height the ball should be at when it arrives (BALL.radius = ground).
export function solveThrow(origin, target, power) {
  const dx = target[0] - origin[0], dz = target[2] - origin[2];
  const D = Math.hypot(dx, dz);
  const yaw = Math.atan2(dx, dz);
  const ty = target[1];
  const lo = BALL.minLaunchDeg * Math.PI / 180;
  const peak = peakPitch(origin[1], power, ty);
  if (peak.range < D) return { yaw, pitch: peak.pitch, velocity: launchVelocity(yaw, peak.pitch, power), reachable: false };
  let a = lo, b = peak.pitch;
  if (carryDistance(origin[1], a, power, ty) >= D) {
    return { yaw, pitch: a, velocity: launchVelocity(yaw, a, power), reachable: true };
  }
  for (let i = 0; i < 18; i++) {
    const m = (a + b) / 2;
    if (carryDistance(origin[1], m, power, ty) < D) a = m; else b = m;
  }
  const pitch = (a + b) / 2;
  return { yaw, pitch, velocity: launchVelocity(yaw, pitch, power), reachable: true };
}
