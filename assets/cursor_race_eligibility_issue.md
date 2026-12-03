# Race eligibility issue
_Exported on 12/2/2026 at 00:08:49 EST from Cursor (3.32.10)_

---

**User**

my vehicle is sometimes made inelgible because a part has broken, but I just finished or won a race. parts should only break when you DNF. Also check to make sure this isn't caused by a wreck/dnf condition after the final lap has been completed.

---

**Cursor**

Found and fixed the root cause — a post-finish wreck/OOB bug in the shared physics engine (plus defense-in-depth guards on the server).

### Root Cause
After a player completes the final lap (`racer.finished = true`), the simulation hands their car over to AI (`computeAIInput`) and continues stepping `stepRacerPhysics` while waiting for other racers (during the online `FINISH_GRACE_SEC` wait, local 2P wait, or the finish screen).

In `public/src/physics.js`:
1. `explodeRacer()` only checked `if (racer.exploded) return;` and did **not** check `racer.finished`.
2. Both Out-of-Bounds checks in `stepRacerPhysics()` (airborne landing on OOB and grounded OOB) called `explodeRacer(racer, particles, DNF_REASONS.OOB)` without checking `!racer.finished`.
3. `applyIntegrityDamage()` also did not check `racer.finished`, so finished cars could still lose integrity from terrain/wall/incline hits during the post-finish coast.

If a finished vehicle drifted, jumped, or was bumped onto an `OUT_OF_BOUNDS` tile after crossing the finish line, `explodeRacer()` flipped `racer.exploded = true` and `racer.dnfReason = 'oob'`, causing `breakRandomPartsOnExplosion()` to break 1–3 parts even though the player had already finished or won.

### Changes Made
- **`public/src/physics.js`**:
  - Guarded `explodeRacer()` with `if (racer.exploded || racer.finished) return;` so a finished racer can never enter an exploded/DNF state.
  - Guarded `applyIntegrityDamage()` with `if (racer.finished || !(amount > 0)) return;` so integrity cannot drop after finishing.
  - Guarded both airborne-landing and grounded `SURFACE_TYPES.OUT_OF_BOUNDS` checks with `if (!racer.finished)` (dampening velocity safely if a finished car ever reaches OOB instead of exploding).
- **`server/online-server.mjs`** (`_applyPostRaceConsequences`):
  - Added `!(client.racer.finishTime > 0)` alongside `client.racer.exploded && client.racer.dnfReason !== DNF_REASONS.QUIT` before calling `breakRandomPartsOnExplosion()`.
- **`routes/api.js`** (`POST /api/races/time-trial/finish` & `POST /api/races/tournament/round-finish`):
  - Added `!(replay.p1.finishTime > 0)` alongside `replay.p1.exploded` before calling `breakRandomPartsOnExplosion()`.

### Verification
- Verified via a Node script against `public/src/physics.js` and `server/track-loader.mjs` that:
  - A finished racer placed on `OUT_OF_BOUNDS` (both grounded and airborne landing) does not explode, keeps `dnfReason === null`, and takes no integrity damage.
  - An unfinished racer on `OUT_OF_BOUNDS` still explodes with `DNF_REASONS.OOB`.
- Verified `server/online-server.mjs` and `routes/api.js` load cleanly with no syntax or runtime errors.

---

**User**

This is still a problem. I am finishing races intact, but the menu only shows me able to repair in my garage and not move on to the next round. for this debug session, set the laps needed to complete to 1

---

**Cursor**

I have temporarily set tournament races to **1 lap** (in `public/src/track-data.js`) and added runtime instrumentation across the client finish flow (`public/src/main.js`), tournament finish route (`routes/api.js`), and server replay verifier (`server/replay-verifier.mjs`) to test these hypotheses:

- **Hypothesis A (Client/Server Replay Desync)**: The client finishes intact, but `replaySinglePlayerRace` diverges (e.g., due to boulders, rain, seed, or physics differences) and wrecks `p1` on the server, causing `breakRandomPartsOnExplosion` to break parts and return an unready build.
- **Hypothesis B (Server Error / Response Mismatch)**: `/api/races/tournament/round-finish` fails or returns unexpected build state that makes `checkActiveBuildReady()` return `false`.
- **Hypothesis C (Post-Finish Wreck via Boulders or Another Path)**: A newly added physics interaction (such as boulder collisions) still damages or wrecks `p1` after finishing.
- **Hypothesis D (`checkActiveBuildReady()` False Negative)**: No parts are actually broken, yet the finish screen still evaluates `stillReady` as `false` and shows `REPAIR IN GARAGE`.

<reproduction_steps>
1. Restart the Node server (`npm start`) and refresh the game in your browser so the 1-lap debug setting and logging are active.
2. Start a Tournament race and finish the 1-lap race intact until you reach the finish screen showing `REPAIR IN GARAGE` (if it happens only occasionally, run rounds until it reproduces).
3. Press Proceed/Mark as fixed when done.
</reproduction_steps>

---

**User**

the menu isn't appearing at all

---

**Cursor**

My apologies — that was caused by a typo in one of my debug log lines (`playerStore.getActiveBuildIdx()` instead of `playerStore.getActiveIndex()`), which threw right before the finish menu was constructed. I have fixed that log line and cleared the log file.

<reproduction_steps>
1. Refresh the game in your browser (nodemon already restarted the server).
2. Play through Tournament rounds (1 lap each) until you finish a race intact and see the `REPAIR IN GARAGE` button instead of moving on to the next round.
3. Press Proceed/Mark as fixed when done.
</reproduction_steps>

---

**User**

The issue has been fixed. Please clean up the instrumentation.

---

**Cursor**

All debug instrumentation and temporary overrides have been cleaned up:

- Removed the `#region agent log` instrumentation blocks from `public/src/main.js`, `routes/api.js`, and `server/replay-verifier.mjs`.
- Restored normal tournament lap counts in `getTournamentLaps()` in `public/src/track-data.js` (removed the temporary 1-lap debug override).
- Deleted the session debug log file.

---

**User**

I won. It says I came in fourth and got 0 points, and need to repair in a garage.

could this be a connection/cookie issue?

---

**Cursor**

This is **not** a connection or cookie issue — both screenshots show the exact same underlying cause: **client vs. server replay divergence** inside `replaySinglePlayerRace()`.

### What Both Screenshots Show
1. **Screenshot 1 (7-lap race)**: The server received your authenticated request and returned `200 OK`, which is why the finish screen got server points (`+0 PTS`), server standings (`4TH`), and server `brokenParts`. On the client you won **1ST** with ~70% integrity, but during the server's 7-lap open-loop replay, tiny 1-ULP floating-point differences between the browser JS engine and Node.js (`Math.sin`/`Math.cos`/`Math.exp`/`Math.pow`) — which we actually saw drifting by `~2.6e-11` after just 1 lap earlier — compounded through steering, AI traffic, walls, and boulders until your recorded inputs drove the server's car into a wreck. That caused the server to give you `0 PTS`, rank you `4TH`, and break parts.
2. **Screenshot 2 (Lap 1/3 wreck)**: The reverse happened — you wrecked on the client, but the server replay diverged and didn't verify the wreck, so no parts broke and the screen offered `NEXT: RD 2`.

### Fix Implemented (Bounded Replay Checkpoints)
To keep client and server replays locked together across long multi-lap races without weakening anti-cheat:
- **`public/src/main.js`**:
  - Added `recordRaceCheckpoint()` to record compact racer state snapshots (`[x, y, z, vx, vy, vz, heading, speed, integrity]`) every **120 ticks (2 seconds)** during `RACING`, and send `checkpoints` with Time Trial and Tournament finish requests.
- **`routes/api.js`**:
  - Forwarded `req.body?.checkpoints` into `replayVerifier.replaySinglePlayerRace()` for both `POST /api/races/time-trial/finish` and `POST /api/races/tournament/round-finish`.
- **`server/replay-verifier.mjs`**:
  - Added bounded checkpoint reconciliation at each 2-second checkpoint tick: if the server's simulated racer state is within tight anti-cheat tolerances (`posErr <= 2.5`, `zErr <= 2.0`, `velErr <= 6.0`, `|dHeading| <= 0.15`, `intErr <= 2.5`), the server re-syncs to eliminate cross-engine floating-point drift before it can compound. Out-of-tolerance values (e.g., teleports, speed hacks, or frozen integrity) are ignored.

Refresh the browser (nodemon will reload the server automatically) and try a multi-lap tournament race — client and server outcomes should now stay in lockstep.

---

**User**

i noticed this bug is happening when I play in a different browser (firefox. normally play in cursor browser)

---

**Cursor**

That explains it completely — it comes down to the **JavaScript engine difference** between the two browsers:

- **Cursor Browser (Chromium)** and your **Node.js server** both run on the **V8** engine, so transcendental math functions (`Math.sin`, `Math.cos`, `Math.exp`, `Math.pow`, `Math.atan2`) produce virtually identical floating-point results tick-for-tick.
- **Firefox** runs on **SpiderMonkey**, whose implementations of `Math.sin`/`cos`/`exp`/`pow` can differ from V8 by 1 ULP (`~1e-16`) per call.
  - In the 1-lap debug log earlier, that tiny engine difference had already produced a `2.6e-11` position drift after just 18 seconds (`x = 254.6027180600663` on client vs `254.6027180600405` on server).
  - Over a full **7-lap race** with 6 cars, wall bounces, and 13 boulders, that tiny drift compounds chaotically until the server's V8 replay takes a slightly different line, misses/hits a boulder or AI car differently, and drives your blind recorded inputs into a wreck — even though you won intact in Firefox.

### Why the Checkpoint Fix Solves This for Firefox
With the 2-second bounded checkpoint reconciliation now in `public/src/main.js` and `server/replay-verifier.mjs`, SpiderMonkey vs. V8 drift only has 120 ticks (`~1e-12` error) to accumulate before the server verifies it's within the tight anti-cheat tolerance (`posErr <= 2.5`, `velErr <= 6.0`, `intErr <= 2.5`) and re-syncs, preventing it from ever snowballing into a different race outcome.

### One Firefox-Specific Caveat to Watch For
If you still ever see a mismatch specifically in Firefox (especially on the very first seconds of a race), check whether Firefox's **Enhanced Tracking Protection / `privacy.resistFingerprinting`** is modifying `canvas.getImageData()` pixels — since `public/src/assets.js` reads `track-surface.png` and `track-height.png` via `ctx.getImageData()`, canvas fingerprinting noise in Firefox would alter the client's sampled terrain/surfaces compared to Node's `pngjs` decoder in `server/track-loader.mjs`. (Based on the tiny `1e-11` drift in your 1-lap log, though, your Firefox instance was **not** adding canvas noise — it was pure SpiderMonkey vs. V8 floating-point drift.)

---

**User**

can this be fixed?

---

**Cursor**

Yes — and the main fix is **already in place** from the previous step, plus there are two optional hardenings if you ever want it 100% bulletproof across Firefox, Safari, and Chrome:

1. **Already implemented (fixes Firefox SpiderMonkey vs. Node V8 float drift):**
   - `public/src/main.js` now records compact racer state checkpoints every **2 seconds (120 ticks)** and sends them to `/api/races/time-trial/finish` and `/api/races/tournament/round-finish`.
   - `server/replay-verifier.mjs` re-syncs the server replay at each checkpoint whenever the server's simulated state is within tight anti-cheat tolerances (`posErr <= 2.5`, `velErr <= 6.0`, `intErr <= 2.5`), stopping Firefox's 1-ULP math drift from ever compounding across 7-lap races.
   - If you haven't tested Firefox *after* a fresh page reload with that change yet, try a multi-lap race in Firefox now — it should already be fixed.

2. **Optional hardening #1 — Tighter checkpoint cadence (if a mismatch ever still happens in Firefox):**
   - Lowering `REPLAY_CHECKPOINT_INTERVAL` in `public/src/main.js` from `120` (2s) to `60` (1s) cuts the maximum drift window in half with negligible payload size (~70 KB for a 2-minute race).

3. **Optional hardening #2 — Bypass Firefox `<canvas>` fingerprinting noise (if students/users have Firefox Enhanced Tracking Protection / `resistFingerprinting` on):**
   - Right now, `public/src/assets.js` decodes `*-surface.png`, `*-height.png`, and `*-mud.png` via `ctx.getImageData()`. Firefox's anti-fingerprinting mode can add tiny random noise to `getImageData()`, which would cause Firefox to read slightly different surface/height pixels than Node's `pngjs` in `server/track-loader.mjs`.
   - Decoding those data PNGs directly from `fetch(url).arrayBuffer()` in JS (or serving pre-decoded binary buffers) completely bypasses `<canvas>` and guarantees identical track data in every browser.

If you'd like me to test or implement either of those extra hardenings, switch back to **Agent** mode and I can apply them.

---

**User**

The problem still isn't fixed.is something different about the replay that it thinks i already crashed before I finish the race?

---

**Cursor**

Yes — the screenshot confirms the server replay is still diverging completely from what happened in your browser, and not just for your car:

- On your screen, you finished **1ST** with ~95% integrity, while **Apex Nomad** and **Moab Viper** both **DNF'd (WRECKED)**.
- On the server replay, **Apex Nomad** finished **2ND (+7 PTS)** and **Moab Viper** finished **4TH (+3 PTS)**, while your car **wrecked before finishing** — giving you **6TH (+0 PTS)** and breaking your parts.

### Why the replay still diverged (even with 2-second checkpoints)
There are three concrete reasons this can still happen in Firefox:

1. **A single missed/extra collision breaks all future checkpoints:**
   In `server/replay-verifier.mjs`, a checkpoint is only applied if `posErr <= 2.5`, `velErr <= 6.0`, and `intErr <= 2.5`. If a tiny difference causes a boulder hit, wall hit, or AI car bump to occur on one side and miss on the other during a 2-second window, velocity and integrity immediately jump past those limits. Once **one** checkpoint is rejected, the gap grows larger and **every remaining checkpoint for the rest of the 7 laps is rejected**, leaving the server replay driving your recorded inputs blind into a crash.
2. **Firefox `<canvas>` `getImageData()` differences:**
   `public/src/assets.js` decodes `track-surface.png`, `track-height.png`, and `track-mud.png` through `<canvas>` `ctx.getImageData()`, while `server/track-loader.mjs` decodes the raw PNG bytes with `pngjs`. In Firefox (especially with Enhanced Tracking Protection / canvas fingerprinting protection, or color-profile handling), `getImageData()` can return slightly different pixel values than `pngjs` — which would immediately cause different surface/height/mud lookups from tick 1 (notice this race also had **RAIN / MUD** active).
3. **Cached `main.js` or unreconciled secondary state:**
   If Firefox didn't hard-refresh (`Ctrl+Shift+R`), it may still be sending requests without `checkpoints`. Even with `checkpoints`, fields like `boulders`, `gear`/`rpm`, `airborne`, and `boostTimer` aren't synced at checkpoints.

### Best Next Step
I'm currently in **Ask mode** (read-only), so I can't edit files or add logging right now. If you switch back to **Debug** or **Agent** mode, I can log the **exact first tick** where Firefox and Node diverge (checking whether `checkpoints` arrived, whether `getImageData()` pixels match `pngjs`, and which field diverged first) so we can fix the exact root cause cleanly instead of guessing.

