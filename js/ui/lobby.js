import { POSITIONS, POSITION_NAMES } from '../../shared/constants.js?v=mxfga0cs';

const $ = (id) => document.getElementById(id);

export function showScreen(name) {
  for (const id of ['screen-menu', 'screen-party', 'screen-over']) $(id).classList.toggle('hidden', id !== name);
}

let toastTimer;
export function toast(msg, ms = 3200) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), ms);
}

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

export class LobbyUI {
  constructor(net) {
    this.net = net;
    this.party = null;
    const saved = localStorage.getItem('gridiron.name') || `Player${Math.floor(Math.random() * 900 + 100)}`;
    $('name-input').value = saved;
    const hello = () => {
      const name = $('name-input').value.trim() || 'Player';
      localStorage.setItem('gridiron.name', name);
      net.send('hello', { name });
    };
    $('name-input').addEventListener('change', hello);
    net.on('open', (o) => {
      hello();
      const p2p = o?.mode === 'p2p';
      $('conn-status').textContent = p2p
        ? 'Online: create a party and send friends the code, or join theirs. Your browsers connect directly, or through a relay when a network blocks that.'
        : 'Connected';
      $('btn-find').classList.toggle('hidden', p2p);
      $('btn-bots').classList.toggle('hidden', !p2p);
      $('btn-create').classList.toggle('primary', p2p);
      // invite links: /?join=CODE
      const code = new URLSearchParams(location.search).get('join');
      if (code) net.send('joinParty', { code: code.toUpperCase() });
    });
    net.on('close', () => { $('conn-status').textContent = 'Disconnected. Refresh to reconnect.'; toast('Connection to server lost.'); });

    $('btn-find').onclick = () => { hello(); net.send('findParty'); };
    $('btn-create').onclick = () => { hello(); net.send('createParty'); };
    $('btn-bots').onclick = () => { hello(); net.send('createParty', { offline: true }); };
    const join = () => {
      const code = $('code-input').value.trim().toUpperCase();
      if (code.length !== 6) return toast('Enter the 6-character party code.');
      hello();
      net.send('joinParty', { code });
    };
    $('btn-join').onclick = join;
    $('code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') join(); });
    $('code-input').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''); });

    $('btn-leave').onclick = () => net.send('leaveParty');
    $('btn-copy').onclick = async () => {
      try { await navigator.clipboard.writeText(this.party?.code ?? ''); toast('Party code copied. Invite link: ' + location.href.split(/[?#]/)[0] + '?join=' + this.party?.code, 3000); } catch { /* clipboard blocked */ }
    };
    $('btn-ready').onclick = () => {
      const me = this.me();
      net.send('ready', { ready: !me?.ready });
    };
    $('btn-start').onclick = () => net.send('startMatch');
    $('btn-fill').onclick = () => net.send('fillBots');
    for (const el of document.querySelectorAll('.slot')) {
      el.onclick = (e) => {
        const pos = el.dataset.pos;
        if (!this.party) return;
        const act = e.target.closest('[data-act]')?.dataset.act;
        if (act === 'addBot') return net.send('addBot', { pos });
        if (act === 'removeBot') return net.send('removeBot', { pos });
        if (this.party.members.find((m) => m.id === this.party.slots[pos])?.bot) return;
        const holder = this.party.slots[pos];
        if (holder === net.id) net.send('leaveSlot');
        else if (!holder) net.send('pickSlot', { pos });
      };
    }
    net.on('connecting', (m) => toast(`Looking for party ${m.code}…`, 9000));
    // joined: clear the "looking" message
    net.on('party', (m) => { if (m.party && $('toast').textContent.startsWith('Looking for party')) $('toast').classList.add('hidden'); });
    net.on('error', (m) => toast(m.msg, Math.max(3200, m.msg.length * 65))); // long messages stay longer
  }

  me() { return this.party?.members.find((m) => m.id === this.net.id); }

  render(party) {
    this.party = party;
    if (!party) return;
    $('party-code').textContent = party.code;
    $('party-kind').textContent = this.net.hosting
      ? 'Online party hosted in your browser: share the code. Keep this tab open during the match.'
      : this.net.remote ? (this.net.remote.via === 'relay' ? 'Online party: connected to the host through a relay server (your networks block a direct link)' : 'Online party: connected directly to the host')
      : this.net.mode === 'p2p' ? 'Offline party: play with bots'
      : party.isPublic ? 'Public party (Find Party)' : 'Private party: share the code';
    const byId = new Map(party.members.map((m) => [m.id, m]));
    for (const el of document.querySelectorAll('.slot')) {
      const pos = el.dataset.pos;
      const id = party.slots[pos];
      const m = id ? byId.get(id) : null;
      el.classList.toggle('taken', !!m);
      el.classList.toggle('mine', id === this.net.id);
      const leaderMe = party.leaderId === this.net.id;
      el.classList.toggle('bot', !!m?.bot);
      el.innerHTML = `
        <div class="pos"><b>${pos}</b>${POSITION_NAMES[pos]}</div>
        <div class="who ${m ? '' : 'empty'}">${m ? esc(m.name) + (m.id === party.leaderId ? '<span class="tag leader">LEADER</span>' : '') : 'Open: click to take'}</div>
        ${m ? `<span class="tag ${m.bot ? 'botTag' : m.ready ? 'ready' : 'wait'}">${m.bot ? 'BOT' : m.ready ? 'READY' : 'NOT READY'}</span>` : ''}
        ${leaderMe && !m ? '<button class="btn tiny slot-btn" data-act="addBot">+ Bot</button>' : ''}
        ${leaderMe && m?.bot ? '<button class="btn tiny slot-btn" data-act="removeBot">Remove</button>' : ''}`;
    }
    const me = this.me();
    const ready = $('btn-ready');
    ready.textContent = me?.ready ? 'Ready ✓' : 'Ready';
    ready.classList.toggle('on', !!me?.ready);
    ready.disabled = !me?.slot;
    const leader = party.leaderId === this.net.id;
    const start = $('btn-start');
    start.classList.toggle('hidden', !leader);
    start.disabled = !party.canStart;
    $('btn-fill').classList.toggle('hidden', !leader || POSITIONS.every((p) => party.slots[p]));
    const filled = POSITIONS.filter((p) => party.slots[p]).length;
    const unready = party.members.filter((m) => m.slot && !m.ready).length;
    const spectators = party.members.filter((m) => !m.slot).length;
    let hint = '';
    if (filled < 4 && !party.allowPartial) hint = `Waiting for players: ${filled}/4 positions filled.${leader ? ' Invite friends or fill the empty positions with bots.' : ''}`;
    else if (unready) hint = `Waiting for ${unready} player${unready > 1 ? 's' : ''} to ready up.`;
    else hint = leader ? 'Everyone is ready. Start the match!' : 'Everyone is ready. Waiting for the leader to start.';
    if (spectators) hint += ` ${spectators} player${spectators > 1 ? 's have' : ' has'} no position.`;
    $('party-hint').textContent = hint;
    const notice = $('party-notice');
    notice.textContent = party.notice || '';
    notice.classList.toggle('hidden', !party.notice);
  }
}
