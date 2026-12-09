// Settings panel (gear button, top right): crowd on/off and resolution (automatic or fixed).
// Saved in this browser and applied at startup.
const KEY = 'gridiron.settings';
const DEFAULTS = { fans: true, autoRes: true, res: 1 };
const $ = (id) => document.getElementById(id);

function load() {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}

export function initSettings(world) {
  const s = load();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* storage blocked */ } };

  // apply the saved choices
  world.stadium.setFansVisible(s.fans);
  world.setAutoResolution(s.autoRes);
  if (!s.autoRes) world.setResolution(s.res);

  const panel = $('settings'), fans = $('set-fans'), auto = $('set-auto'), res = $('set-res'), val = $('set-res-val');
  // up to the screen's own pixel density (at least 150%, at most 200%)
  res.max = String(Math.min(2, Math.max(1.5, window.devicePixelRatio || 1)));
  const label = (pr) => `${Math.round(pr * 100)}%`;
  const sync = () => {
    fans.checked = s.fans;
    auto.checked = s.autoRes;
    res.value = String(world.pr);
    val.textContent = label(world.pr) + (s.autoRes ? ' (auto)' : '');
  };

  let statsTimer = null;
  const stats = () => {
    const c = world.renderer.domElement;
    $('set-stats').textContent = `${c.width} × ${c.height} pixels · ${Math.round(world.fps)} fps`;
    if (s.autoRes) { res.value = String(world.pr); val.textContent = `${label(world.pr)} (auto)`; }
  };
  const open = () => {
    sync();
    stats();
    panel.classList.remove('hidden');
    statsTimer = setInterval(stats, 500);
  };
  const close = () => {
    panel.classList.add('hidden');
    clearInterval(statsTimer);
  };

  $('btn-settings').onclick = (e) => { e.currentTarget.blur(); panel.classList.contains('hidden') ? open() : close(); };
  $('settings-close').onclick = close;
  panel.addEventListener('pointerdown', (e) => { if (e.target === panel) close(); }); // click outside the box
  window.addEventListener('keydown', (e) => { if (e.code === 'Escape' && !panel.classList.contains('hidden')) close(); });
  // keep the game from reacting to keys and clicks meant for the panel
  for (const t of ['keydown', 'keyup']) panel.addEventListener(t, (e) => { if (e.code !== 'Escape') e.stopPropagation(); });

  fans.onchange = () => { s.fans = fans.checked; world.stadium.setFansVisible(s.fans); save(); };
  auto.onchange = () => {
    s.autoRes = auto.checked;
    world.setAutoResolution(s.autoRes);
    if (!s.autoRes) { s.res = world.pr; world.setResolution(s.res); }
    save();
    sync();
  };
  // dragging the slider picks a fixed resolution (and turns auto off)
  res.oninput = () => {
    s.res = Number(res.value);
    if (s.autoRes) { s.autoRes = false; world.setAutoResolution(false); }
    world.setResolution(s.res);
    sync();
  };
  res.onchange = save;
}
