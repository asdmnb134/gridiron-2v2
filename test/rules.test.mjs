// Headless checks of the authoritative match rules (no network). Run: npm test
const { Match, F } = await import('../server/match.js');
const { YD, FIELD, RULES } = await import('../shared/constants.js');
const events = [];
const party = { broadcast: (type, d) => events.push({ type, ...d }), match: null, endMatch() {} };
const mk = (id, name) => ({ id, name, rtt: 0.05, send() {} });
const cl = { QB: mk('q', 'Q'), WR: mk('w', 'W'), PR: mk('r', 'R'), CB: mk('c', 'C') };
const m = new Match(party, Object.entries(cl).map(([slot, client]) => ({ client, slot })));
party.match = m;
m.start(); m.stop();
let fails = 0;
const ok = (cond, msg) => { console.log(cond ? 'PASS' : 'FAIL', msg); if (!cond) fails++; };
const P = (id) => m.players.get(id);
const nextPlay = () => { m.nextPlayAt = 0; m.tick(); };
const evs = (k) => events.filter((e) => e.type === 'ev' && e.kind === k);
// Fast-forward a ball flight.
const fly = (step, cond) => {
  for (let i = 0; i < 200 && cond(); i++) { m.ball.t0 -= step; m.tick(); }
};

ok(m.phase === 'presnap' && m.ball.holder === 'q', 'play set up with QB holding the ball');
const los0 = m.los;
ok(Math.abs(los0 - (-FIELD.goalLine + 25 * YD)) < 1e-6, 'team A starts at own 25');

// presnap: defense can't cross the line, offense can't either
m.onState(P('r'), { pid: m.playId, p: [los0 - 3, 0, 0], v: [0, 0, 0], yaw: 0, f: 0 });
ok(P('r').p[0] >= los0 + 0.29, 'presnap: rusher held on defensive side');

// snap + rush delay
m.snap();
m.onState(P('r'), { pid: m.playId, p: [los0 - 0.6, 0, 0], v: [0, 0, 0], yaw: 0, f: 0 });
ok(P('r').p[0] >= los0 + 0.29, 'rush delay: rusher cannot cross before the count');
// stale play id ignored
const before = P('w').p.slice();
m.onState(P('w'), { pid: m.playId - 1, p: [0, 0, 0], v: [0, 0, 0], yaw: 0, f: 0 });
ok(P('w').p[0] === before[0], 'states from an old play are ignored');

// completion + tackle past the sticks -> first down
m.ball.state = 'held'; m.ball.holder = 'w';
P('w').p = [los0 + 12 * YD, 0, 5]; P('c').p = [los0 + 12 * YD + 0.5, 0, 5]; P('r').p = [los0 + 40, 0, -20];
m.tick();
ok(m.phase === 'dead' && evs('tackle').length === 1, 'carrier tackled on contact');
ok(m.down === 1 && Math.abs(m.los - (los0 + 12 * YD)) < 0.01, 'first down at the tackle spot');

// incomplete -> 2nd down
nextPlay(); m.snap();
P('q').p = [m.los - 5, 0, 0];
m.onThrow(P('q'), { o: [m.los - 5, 1.9, 0], v: [5, 2, 0], pid: m.playId });
fly(0.05, () => m.phase === 'live');
ok(m.down === 2 && m.lastResult?.type === 'incomplete', 'incomplete pass -> 2nd down');

// QB can't throw twice / after crossing
nextPlay(); m.snap();
P('q').p = [m.los + 2, 0, 0]; P('r').p = [m.los + 30, 0, 20]; P('c').p = [m.los + 30, 0, -20];
m.tick();
ok(m.qbCrossed, 'QB past the line flagged');
const n0 = events.filter((e) => e.type === 'throw').length;
m.onThrow(P('q'), { o: [m.los + 2, 1.9, 0], v: [10, 5, 0], pid: m.playId });
ok(events.filter((e) => e.type === 'throw').length === n0, 'no forward pass after crossing the line');

// touchdown run
P('q').p = [FIELD.goalLine + 1, 0, 0];
m.tick();
ok(m.score.A === RULES.tdPoints && m.possession === 'B', 'touchdown scores 7 and flips possession');
ok(Math.abs(m.los - (FIELD.goalLine - 25 * YD)) < 1e-6, 'team B starts at its own 25');
nextPlay();
ok(m.roleOf(P('r')) === 'QB' && m.roleOf(P('c')) === 'WR' && m.roleOf(P('q')) === 'PR' && m.roleOf(P('w')) === 'CB', 'roles swap on change of possession');
ok(m.ball.holder === 'r', 'new QB holds the ball');

// interception with return, tackled -> possession to team A at spot
m.snap();
const qbB = P('r'), cbA = P('w');
qbB.p = [m.los + 5, 0, 0];                    // team B attacks -x, so behind the line is +x
cbA.p = [m.los - 6, 0, 0]; cbA.flags = F.CATCH; cbA.yaw = Math.PI / 2;
P('c').p = [m.los - 30, 0, 20]; P('q').p = [m.los + 30, 0, -20];
const rnd = Math.random; Math.random = () => 0.0;
m.onThrow(qbB, { o: [m.los + 5, 1.9, 0], v: [-14, 3, 0], pid: m.playId });
fly(0.02, () => m.ball.state === 'air');
Math.random = rnd;
ok(evs('int').length === 1 && m.ball.holder === 'w', 'defender alone in the passing lane can intercept');
const spot = m.los - 15;
cbA.p = [spot, 0, 0]; cbA.flags = 0; qbB.p = [spot + 0.4, 0, 0];
m.tick();
ok(m.possession === 'A' && Math.abs(m.los - spot) < 0.01 && m.down === 1, 'interception return downed: team A ball at spot');

// safety: team A QB tackled in own end zone
nextPlay(); m.snap();
P('q').p = [-FIELD.goalLine - 2, 0, 0]; P('r').p = [-FIELD.goalLine - 2.4, 0, 0];
m.tick();
ok(evs('safety').length === 1 && m.score.B === 2 && m.possession === 'B', 'safety: 2 points and possession to the scoring team');

// turnover on downs
nextPlay();
const posBefore = m.possession;
for (let d = 0; d < 4; d++) {
  m.snap();
  const qb = [...m.players.values()].find((p) => m.roleOf(p) === 'QB');
  m.onThrow(qb, { o: [qb.p[0], 1.9, qb.p[2]], v: [0, 1, 3], pid: m.playId });
  fly(0.05, () => m.phase === 'live');
  if (d < 3) nextPlay();
}
ok(m.possession !== posBefore && /Turnover on downs/.test(m.lastResult.text), 'four incompletions -> turnover on downs');

// out of bounds
nextPlay(); m.snap();
const qb = [...m.players.values()].find((p) => m.roleOf(p) === 'QB');
qb.p = [m.los, 0, FIELD.halfWidth + 0.5];
for (const p of m.players.values()) if (p !== qb) p.p = [m.los + 40 * (p.team === qb.team ? 1 : -1), 0, -20];
m.tick();
ok(m.lastResult?.type === 'oob', 'carrier out of bounds ends the play');

// game clock end -> game over
m.clock = 0; nextPlay(); m.snap(); qb.p = [0, 0, FIELD.halfWidth + 1];
const q2 = [...m.players.values()].find((p) => m.roleOf(p) === 'QB'); q2.p = [m.los, 0, FIELD.halfWidth + 1]; m.tick();
nextPlay();
ok(m.phase === 'over' || m.overtime, `clock expiry ends the game or goes to OT (score ${m.score.A}-${m.score.B})`);
clearTimeout(m.returnTimer);
// positional catch outcomes (no button timing)
const { resolveCatch } = await import('../shared/catching.js');
const tally = (off, def, pressure = false) => {
  const n = { catch: 0, int: 0, swat: 0, drop: 0, pass: 0 };
  for (let r = 0; r < 1; r += 0.001) n[resolveCatch(off, def, pressure, r)]++;
  return n;
};
const alone = tally({ score: 0.5 }, null);
ok(alone.catch > 900 && alone.int === 0, 'an open receiver catches almost everything and is never intercepted');
ok(tally({ score: 0.5 }, null, true).catch < alone.catch, 'a nearby defender (not in reach) makes the catch harder');
const better = tally({ score: 0.2 }, { score: 0.9 }), worse = tally({ score: 0.9 }, { score: 0.2 });
ok(better.catch > worse.catch && worse.int > better.int, 'in a contested catch the better-placed player usually wins');
const defOnly = tally(null, { score: 0.3 });
ok(defOnly.catch === 0 && defOnly.int > 0 && defOnly.pass > 0, 'a defender alone can pick it off, bat it, or miss it');

console.log(fails ? `${fails} FAILED` : 'ALL PASSED');
process.exit(fails ? 1 : 0);
