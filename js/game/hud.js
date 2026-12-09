import { FIELD, YD, TEAM_INFO, POSITION_NAMES, RULES } from '../../shared/constants.js?v=mxfga0cs';

const $ = (id) => document.getElementById(id);
const ORD = ['', '1st', '2nd', '3rd', '4th'];

export function yardLabel(x) {
  const yA = Math.round((x + FIELD.goalLine) / YD);
  if (yA === 50) return '50';
  return yA < 50 ? `${TEAM_INFO.A.short} ${yA}` : `${TEAM_INFO.B.short} ${100 - yA}`;
}

export function downText(gs) {
  const d = gs.possession === 'A' ? 1 : -1;
  const goal = Math.abs(gs.firstDownX) >= FIELD.goalLine - 0.01 && Math.sign(gs.firstDownX) === d;
  const toGo = Math.max(1, Math.round((gs.firstDownX - gs.los) * d / YD));
  return `${ORD[Math.min(4, gs.down)]} & ${goal ? 'Goal' : toGo}`;
}

// Win-loss records of finished games, kept in this browser.
const REC_KEY = 'gridiron.records';
export function teamRecords() {
  try { const r = JSON.parse(localStorage.getItem(REC_KEY)); if (r?.A && r?.B) return r; } catch {}
  return { A: [0, 0], B: [0, 0] };
}
export function recordResult(score) {
  if (score.A === score.B) return;
  const r = teamRecords(), w = score.A > score.B ? 'A' : 'B', l = w === 'A' ? 'B' : 'A';
  r[w][0]++; r[l][1]++;
  try { localStorage.setItem(REC_KEY, JSON.stringify(r)); } catch {}
}

const HELP = {
  QB: [['WASD', 'Move'], ['Shift', 'Sprint'], ['Space', 'Hike / jump'], ['Mouse', 'Point where the ball lands'], ['Click', 'Throw'], ['E / Q', 'Power + / − (while aiming)'], ['E', 'Dive (after the throw)'], ['V', 'Ball cam on / off'], ['← / →', 'Rotate camera'], ['Wheel', 'Zoom']],
  WR: [['WASD', 'Move'], ['Shift', 'Sprint'], ['Space', 'Jump'], ['RMB / F', 'Hands up'], ['E', 'Dive'], ['← / →', 'Rotate camera'], ['Wheel', 'Zoom']],
  PR: [['WASD', 'Move'], ['Shift', 'Sprint'], ['Space', 'Jump (bat pass)'], ['RMB / F', 'Hands up / bat it'], ['E', 'Dive tackle (ragdoll)'], ['Contact', 'Tackle'], ['← / →', 'Rotate camera']],
  CB: [['WASD', 'Move'], ['Shift', 'Sprint'], ['Space', 'Jump'], ['RMB / F', 'Hands up'], ['E', 'Dive tackle (ragdoll)'], ['Contact', 'Tackle'], ['← / →', 'Rotate camera']],
};

export class Hud {
  constructor() {
    this.el = $('hud');
    this.bannerTimer = null;
    this.lastRole = null;
  }
  show(v) { this.el.classList.toggle('hidden', !v); }

  setRole(role, team, offense) {
    if (role === this.lastRole && team === this.lastTeam) return;
    this.lastRole = role; this.lastTeam = team;
    const b = $('role-badge');
    b.style.borderColor = TEAM_INFO[team].color;
    b.innerHTML = `<small>${TEAM_INFO[team].name} · ${offense ? 'OFFENSE' : 'DEFENSE'}</small>${role} · ${POSITION_NAMES[role]}`;
    $('controls-help').innerHTML = (HELP[role] || []).map(([k, v]) => `<div><b>${k}</b>${v}</div>`).join('');
    this.toggleHelp(true);
    clearTimeout(this._helpT);
    this._helpT = setTimeout(() => this.toggleHelp(false), 10000);
  }

  // Broadcast scorebug. The 6:00 game clock is shown as four 1:30 quarters, then OT.
  scoreboard(gs, clock, now) {
    const set = (id, v) => { const el = $(id); const s = String(v); if (el.textContent !== s) el.textContent = s; };
    set('sb-score-a', gs.score.A);
    set('sb-score-b', gs.score.B);
    $('sb-poss').classList.toggle('b', gs.possession === 'B');
    const qLen = RULES.gameClock / 4;
    const left = Math.max(0, clock);
    let qtr, qClock;
    if (gs.over) { qtr = 'FINAL'; qClock = 0; }
    else if (gs.overtime && left <= 0) { qtr = 'OT'; qClock = 0; }
    else {
      const q = Math.min(4, Math.floor((RULES.gameClock - left) / qLen) + 1);
      qtr = ['1ST', '2ND', '3RD', '4TH'][q - 1];
      qClock = left - (4 - q) * qLen;
    }
    const c = Math.ceil(qClock);
    set('sb-qtr', qtr);
    set('sb-clock', `${Math.floor(c / 60)}:${String(c % 60).padStart(2, '0')}`);
    // play clock: the auto-snap countdown before the snap
    set('sb-play', gs.phase === 'presnap' ? Math.max(0, Math.ceil(RULES.autoSnap - (now - gs.phaseStart))) : '');
    set('sb-down', gs.over ? 'FINAL' : downText(gs).toUpperCase());
    const rec = (this.rec ??= teamRecords()); // read once per match, not every frame
    set('sb-rec-a', rec.A.join('-'));
    set('sb-rec-b', rec.B.join('-'));
    set('ballon', `Ball on ${yardLabel(gs.los)}`);
  }

  // the per-frame setters only touch the page when something changed
  status(text) { text = text || ''; if (text !== this._status) { this._status = text; $('status-line').textContent = text; } }

  power(visible, p) {
    const pct = visible ? Math.round(p * 100) : -1;
    if (pct === this._power) return;
    this._power = pct;
    $('power').classList.toggle('hidden', !visible);
    if (visible) {
      $('power-fill').style.width = `${pct}%`;
      $('power-pct').textContent = `${pct}%`;
    }
  }

  crosshair(v) { if (v !== this._cross) { this._cross = v; $('crosshair').classList.toggle('hidden', !v); } }
  stamina(v) {
    const pct = Math.round(v * 100);
    if (pct !== this._stam) { this._stam = pct; $('stamina-fill').style.width = `${pct}%`; }
  }
  // full controls panel, or a small "H · Controls" tag
  toggleHelp(show = !this.helpOpen) {
    this.helpOpen = show;
    $('controls-help').classList.toggle('collapsed', !show);
  }

  freeMouseHint(v) {
    if (v === this._fm) return;
    this._fm = v;
    $('lock-prompt').textContent = v ? 'Mouse lock unavailable here: move the cursor to a screen edge to keep turning' : 'Click to control · Esc releases the mouse';
    $('lock-prompt').classList.toggle('fm', v);
  }
  lockPrompt(v) { const h = !v && !this._fm; if (h !== this._lock) { this._lock = h; $('lock-prompt').classList.toggle('hidden', h); } }
  net(text) { if (text !== this._net) { this._net = text; $('netinfo').textContent = text; } }

  banner(text, sub = '', ms = 2200) {
    const b = $('banner');
    b.innerHTML = `${text}${sub ? `<small>${sub}</small>` : ''}`;
    b.classList.remove('hidden');
    b.style.animation = 'none'; void b.offsetWidth; b.style.animation = '';
    clearTimeout(this.bannerTimer);
    this.bannerTimer = setTimeout(() => b.classList.add('hidden'), ms);
  }

  feed(text) {
    const f = $('feed');
    const d = document.createElement('div');
    d.textContent = text;
    f.prepend(d);
    while (f.children.length > 5) f.lastChild.remove();
    setTimeout(() => d.remove(), 7000);
  }

  reset() {
    $('feed').innerHTML = '';
    $('banner').classList.add('hidden');
    this.lastRole = null;
  }
}
