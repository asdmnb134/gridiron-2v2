# Gridiron 2v2

Realtime 3D multiplayer American football in the browser (three.js + Node WebSocket server).
2v2: **QB + WR** (offense) vs **Pass Rusher + Cornerback** (defense). Any position can be played by a human or a server-side bot.

## Play online

**https://asdmnb134.github.io/gridiron-2v2/**

- **Create Party**: your browser hosts the match. Send friends the code (or the invite link from Copy). Fill empty positions with bots. Keep the hosting tab open; it keeps ticking in the background.
- **Join Party**: type a friend's code, or open their invite link.
- **Play vs Bots (offline)**: no network at all.

GitHub Pages is static hosting, so there is no game server there. Instead the host's page runs the server code itself (`public/js/net.js` loads `server/parties.js`), and the other players connect to it browser to browser over WebRTC data channels. PeerJS's free public broker only introduces the peers (with its TURN relays as a fallback for strict networks). Add `?p2p` to any URL to force this mode, or `?online` to force the Node server's WebSocket. With the Node server (`npm start`) you also get public matchmaking (Find Party).

**Connecting across networks:** browsers first try to connect directly (WebRTC; STUN servers find their public addresses). Strict networks (school or work Wi-Fi, phone hotspots, some ISPs) block that, so the game also tries a relay at the same time: messages go through free public MQTT brokers (EMQX, HiveMQ, Mosquitto) over a normal secure WebSocket, which almost every network allows. No account or setup is needed (`public/js/relay.js`). The direct route wins when both work; the party screen says which one is in use. The relay adds roughly 100–200 ms of delay, and anyone who knows the party code could read the game messages (game data only). The public brokers are free test services with no uptime promise; for a dedicated relay you can still add your own TURN servers in `TURN` at the top of `public/js/net.js`.

Deploy with `npm run deploy:pages`: it builds `dist/` (`public/` + `shared/` + the server game modules + PeerJS + the three.js files the client imports) and force-pushes it to the `gh-pages` branch, which Pages serves.

### Embedding (Google Sites etc.)

Use embed code rather than a plain link, so the frame is allowed to go fullscreen:

```html
<iframe src="https://asdmnb134.github.io/gridiron-2v2/" style="width:100%;height:100%;border:0" allow="fullscreen; autoplay; clipboard-write" allowfullscreen></iframe>
```

When the game is embedded, the fullscreen button opens it in a new about:blank tab (a blank page holding a full-window frame of the game), which goes fullscreen on the first click. `public/dev/embed.html` shows both cases (run `npm start`, open /dev/embed.html).

## Run

```
npm install
npm start            # http://localhost:3000
```

Open the page in up to four browsers (or tabs / other machines on your network via `http://<your-ip>:3000`).

- **Find Party**: joins an open public party, or creates one.
- **Create Party**: private party with a unique 6-character code. **Copy** gives an invite link (`/?join=CODE`).
- **Join Party**: enter a code.

In the lobby, click a position to take it, press **Ready**. The party leader's **Start Match** unlocks when all four positions are filled and ready.

**Bots:** the leader can click **+ Bot** on an empty position, **Remove** on a bot, or **Fill with Bots** to fill every empty position. Bots run on the server for all four roles (QB reads coverage and throws, WR runs routes, PR rushes, CB covers and contests). If a human leaves mid-match, a bot takes over their position. Solo play: create a party, take a position, Fill with Bots, Ready, Start.

## Controls

| | |
|---|---|
| WASD | Move (W = downfield for your team) |
| Shift | Sprint (uses stamina) |
| Space | QB: hike the ball pre-snap · everyone: jump |
| Mouse (QB) | Point at the spot on the field where the ball should come down. The cursor is never captured |
| E / Q (QB) | Before the throw: throw power up / down in 5% steps (hold to repeat). Power picks the speed; the arc is solved to land on the cursor. A red landing ring means the spot is out of range at this power |
| V (QB) | Ball cam on / off |
| Left click (QB) | Throw. The white curve previews the exact flight path |
| RMB or F | Hands up (catching is automatic, see below) |
| E (or C) | Dive: flings you forward as a ragdoll (diving catch / dive tackle). For the QB, E dives once the throw is gone or he is past the line |
| ← / → · R | Rotate the camera · reset it |
| Mouse wheel | Zoom the camera |
| H | Show / hide the controls panel |

**Catches:** there's no button timing. When the ball reaches someone's hands the server compares everyone near it by position (how close the ball is to the middle of their reach):

- An open receiver catches almost everything (a little less with a defender close by) and can't be intercepted.
- A defender alone in the passing lane can intercept it, bat it down, or miss it and let it sail on.
- When both are in reach, the better-placed player usually wins: catch, interception or breakup.

**Ball cam:** after you throw, the camera chases the ball with a glowing streak behind it, then eases back to your player once it is caught or lands. V turns it on or off (remembered).

**Pass in the air:** a yellow dot marks where the ball will come down, with a ring around it that closes in on the dot as the ball drops. Players who can make a play on it see **GET READY** (offense) or **BALL IN THE AIR** (defense) over their head until the ball is caught or lands.

**Dives and ragdoll tackles:** a dive is animated while you're in the air (body flat, arms reaching ahead). The moment you hit the turf, or the ball carrier, you go limp as a ragdoll. Hitting the carrier locks your arms around him and both of you go down together. The ragdoll has joints (knees and elbows only bend one way, limited hips, neck and spread) and body-part collision, so limbs and heads don't pass through bodies, yours or the other player's. Players get back up after a moment. The ragdoll is visual only: the server still decides tackles from positions, so it can't change a play's result.

The camera is an elevated chase view behind your player, facing the end zone your team attacks.

## Rules

- Teams: **Riverside Hawks** (RIV, maroon/white/silver; Home) and **Hillcrest Panthers** (HIL, navy/white). Logos are in `public/assets/teams/`.
- Team **Home** (QB + WR slots) starts on offense at its own 25, attacking +x. **Away** (PR + CB slots) defends.
- 4 downs to gain 10 yards. Touchdown = 7 (automatic PAT). Safety = 2.
- The pass rusher must wait 2.5 s after the snap before crossing the line of scrimmage.
- The QB can throw one forward pass per play, from behind the line. Crossing the line makes him a runner.
- Ball carriers are down when touched by a defender (contact or dive), when they go out of bounds, or when they land from a dive.
- Interceptions can be returned. Possession changes on touchdowns, safeties, interceptions and turnovers on downs.
- **Change of possession swaps sides of the ball:** the QB player becomes the pass rusher and the WR player becomes the cornerback, and vice versa.
- 6:00 game clock (runs during live plays). A tie at 0:00 goes to sudden-death overtime. The game also ends when a team reaches 35.
- The broadcast scorebug shows the 6:00 clock as four 1:30 quarters, the down and distance, the play clock (auto-snap countdown), a possession arrow, and each team's win-loss record (finished games, kept in this browser's localStorage).

## Architecture

```
server/index.js     static file server + WebSocket endpoint
server/parties.js   parties, codes, slots, ready/leader logic, matchmaking
server/bots.js      server-side bot AI for all four roles (routes, coverage, rush, QB reads)
server/match.js     authoritative match: play flow, ball flight, catch/INT/deflection
                    resolution, tackles, scoring, downs, clock (60 Hz tick, 30 Hz snapshots)
shared/             constants, deterministic ball integrator (server, client ball, QB preview),
                    throw solver, positional catch resolution (catching.js)
public/js/game/     world (field, stadium, crowd), procedural rig + animator, player, ball,
                    trajectory preview, input, HUD, synthesized audio, client game loop
test/rules.test.mjs headless checks of the match rules (npm test)
```

Networking: each client simulates its own player locally (instant controls) and streams state at 30 Hz. The server validates it (speed caps, line-of-scrimmage and rush-delay rules, stale-play filtering) and owns everything else: the ball, catches, interceptions, tackles and scoring. Remote players are interpolated 100 ms behind on a synchronized server clock. Throws carry a server timestamp, so every client flies the ball on the same timeline with the same fixed-step physics (gravity + drag) as the preview curve.

## Assets

- `professional-football-player.glb`: the player model. It ships unrigged, so `character.js` builds a skeleton and skin weights for it at load time. `animator.js` drives it procedurally (run/sprint/backpedal cycles with foot IK, QB hold/windup/release scaled by power, catch reach toward the ball, jump, dive, tackle falls, celebration). Uniform colors are applied per team.
- `american-football-free-game-ready-3-lods/`: CC0 football by HighPSI Studios.
- `public/assets/*.glb`: web-optimized copies (textures resized to 1K WebP, 26 MB → 4 MB). Rebuild with `npm run assets`; originals are never modified.
- `public/dev/rig.html`: animation preview page for tuning the rig and poses.
- Crowd: about 5,700 blocky 3D fans built in code by `fans.js` (6 boxes, 72 triangles each, two poses: arms down and cheering), drawn instanced in two draw calls. Each fan gets its own shirt (mostly white and grey tees, plus team colors and assorted colors), skin tone, hair, pants and height, and bounces with the crowd excitement.

## Performance

- **Settings** (gear button, top right, on every screen): turn the crowd off, and set the resolution yourself or leave it on automatic. Saved in the browser.

- The crowd is about 0.4M triangles (it was 9.3M with full character models), the whole frame under 1M.
- `world.js` adapts the resolution: it lowers the pixel ratio when frames take over 21 ms and raises it again (up to the screen's, max 1.5) after a few smooth seconds.
- One 1024 shadow map with PCF filtering; only players, ball and goal posts cast shadows.
- HUD text and bars are only written to the page when they change.
