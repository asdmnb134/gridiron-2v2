// Catch resolution, shared by the server and the tests.
//
// When the ball first reaches a player's catch zone, everyone near the ball is compared by
// position: how close the ball is to the middle of their reach (score = distance / reach radius,
// lower is better). No button timing: a receiver alone catches almost everything, a defender
// alone in the lane can pick it off or bat it down, and when both are there the better-placed
// player usually wins.
const DIVE = 4, DOWN = 32;

export function distPointSeg(p, a, b) {
  const abx = b[0] - a[0], aby = b[1] - a[1], abz = b[2] - a[2];
  const apx = p[0] - a[0], apy = p[1] - a[1], apz = p[2] - a[2];
  const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
  const t = Math.max(0, Math.min(1, (apx * abx + apy * aby + apz * abz) / len2));
  return Math.hypot(apx - abx * t, apy - aby * t, apz - abz * t);
}

// Reach capsule of a player.
export function catchShape(p, yaw, flags) {
  if ((flags & DOWN) && !(flags & DIVE)) return null;
  const fx = Math.sin(yaw), fz = Math.cos(yaw);
  const [x, y, z] = p;
  if (flags & DIVE) {
    return { a: [x + fx * 0.2, y + 0.35, z + fz * 0.2], b: [x + fx * 1.75, y + 0.45, z + fz * 1.75], r: 0.6, dive: true };
  }
  return { a: [x + fx * 0.15, y + 0.55, z + fz * 0.15], b: [x + fx * 0.3, y + 2.4, z + fz * 0.3], r: 0.72, dive: false };
}

export const NEAR = 0.35; // extra margin: close enough to contest without being in reach

// off / def: best-placed offense / defense player in reach ({ score }) or null.
// pressure: a defender is close but not in reach. r: random number in [0,1).
// Returns 'catch' | 'int' | 'swat' | 'drop' | 'pass'.
export function resolveCatch(off, def, pressure, r = Math.random()) {
  let c = 0, i = 0, s = 0;
  if (off && !def) {
    c = pressure ? 0.82 : 0.93;
  } else if (def && !off) {
    i = 0.35; s = 0.4;                       // the rest sails past the defender
  } else if (off && def) {
    const edge = Math.max(-1, Math.min(1, def.score - off.score)); // > 0: receiver better placed
    c = Math.max(0.1, Math.min(0.85, 0.45 + 0.6 * edge));
    i = Math.max(0.02, Math.min(0.45, 0.15 - 0.3 * edge));
    s = Math.min(0.3, 1 - c - i);
  }
  if (r < c) return 'catch';
  if (r < c + i) return 'int';
  if (r < c + i + s) return 'swat';
  return off ? 'drop' : 'pass';
}
