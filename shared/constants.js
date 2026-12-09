// Shared between server and client. All distances in meters, time in seconds.
export const YD = 0.9144;

export const FIELD = {
  halfLength: 60 * YD,          // back of end zone (54.86 m)
  goalLine: 50 * YD,            // 45.72 m from midfield
  halfWidth: (160 / 6) * YD,    // 26.67 yd -> 24.38 m
};

export const POSITIONS = ['QB', 'WR', 'PR', 'CB'];
export const POSITION_NAMES = { QB: 'Quarterback', WR: 'Wide Receiver', PR: 'Pass Rusher', CB: 'Cornerback' };
// Lobby slot -> team. Team A starts on offense. On change of possession the
// teams swap sides of the ball: QB <-> PR and WR <-> CB.
export const SLOT_TEAM = { QB: 'A', WR: 'A', PR: 'B', CB: 'B' };
export const TEAM_INFO = {
  A: { name: 'Riverside', mascot: 'Hawks', short: 'RIV', color: '#7a1424', accent: '#ffffff', silver: '#b9bdc4', logo: '/assets/teams/riverside.webp' },
  B: { name: 'Hillcrest', mascot: 'Panthers', short: 'HIL', color: '#1b3466', accent: '#ffffff', silver: '#c9ced6', logo: '/assets/teams/hillcrest.webp' },
};
// Team A attacks +x, team B attacks -x.
export const TEAM_DIR = { A: 1, B: -1 };

export const PLAYER = {
  radius: 0.42,
  jog: 6.2,
  sprint: 8.4,
  qbJog: 5.6,
  qbSprint: 7.2,
  accel: 9,              // exponential response rate (1/s)
  airControl: 1.5,
  jumpVel: 5.6,
  gravity: 18,
  diveSpeed: 10,         // E flings the player forward at least this fast
  diveUp: 3.2,
  diveDownTime: 0.9,     // time spent on the ground after landing a dive
  staminaDrain: 0.22,    // per second of sprint (stamina 0..1)
  staminaRegen: 0.14,
};

export const BALL = {
  gravity: 9.81,
  drag: 0.0032,          // quadratic drag coefficient k (a = -k|v|v)
  radius: 0.09,
  minSpeed: 8,
  maxSpeed: 29,
  chargeTime: 1.1,       // seconds from 0 to 100% power
  minLaunchDeg: -6,
  maxLaunchDeg: 55,
  step: 1 / 120,
};

export const RULES = {
  rushDelay: 2.5,        // pass rusher must wait this long after the snap before crossing the line
  autoSnap: 8,           // seconds before the ball is snapped automatically
  presnapMin: 1.2,       // QB cannot snap before this
  playOverPause: 2.8,
  gameClock: 6 * 60,     // seconds of live-play time
  mercy: 35,
  tackleRadius: 0.95,
  diveTackleReach: 1.6,
  firstDownYards: 10,
  startYardLine: 25,
  tdPoints: 7,
  safetyPoints: 2,
};

export const NET = {
  stateHz: 30,
  snapHz: 30,
  interpDelay: 0.1,
};

// Formation offsets relative to the line of scrimmage, in "attack" space:
// +f is toward the offense's attack direction, s is lateral.
export const FORMATION = {
  QB: { f: -5.0, s: 0 },
  WR: { f: -0.8, s: 13 },
  PR: { f: 1.2, s: -1.0 },
  CB: { f: 3.0, s: 13 },
};
