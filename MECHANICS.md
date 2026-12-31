# Full Send — Game Mechanics

Full Send is an SNES Mode 7-inspired arcade rallycross racer combined with a parts-driven off-road vehicle builder, dual marketplaces, and QuizBank-backed mechanic skill checks.

---

## 1. Core Loop & Game Modes

Players start with **$2,500**, **1 Garage Bay**, and a **Jeep Cherokee** (Low-quality 4-Door SUV equipped with the cheapest Low-quality parts in all 9 required slots) and can own up to **5 builds** at a time (subject to garage space). To enter any race, the active build must have all **9 required part slots** filled with intact (non-broken) parts.

### Career Calendar
- Career starts **June 1** (year ambiguous) at **6:00 AM** inside **Cedar Valley Garage** and soft-locks after advancing past **July 31 of the next year** unless the player has already won a **Black Diamond High** tournament (story win → infinite play). Soft-lock can only be cleared via **Settings → Reset Career**.
- Outside menus, **1 real second = 2 in-game minutes**, and the career clock updates every in-game minute. Time stops in the top-left **1024×1024** of Cedar Valley, inside a point-of-interest circle, and while a menu is open. Answering a garage, job, or interview question still advances the clock by **1 hour**. A multi-question **install**, **remove**, or **break down** that starts before midnight keeps going after midnight (each answer still costs 1 hour) until it succeeds or fails; then the day ends and the player is returned to **Cedar Valley Garage**. A **repair** stops as soon as an answered question puts the clock past midnight: progress already earned stays on that part, the day ends, and the next morning starts at **8:00 AM**. Days otherwise end at **midnight**: the calendar rolls and the player is returned to the **Cedar Valley Garage** menu (damage kept). If a day is ended at or after midnight, the next morning starts at **8:00 AM**; other day-ends still start at **6:00 AM**.
- **Refresh / disconnect penalty**: Driving out of Cedar Valley Garage marks the save as away until the player is back in the garage hub. If the page is refreshed or the connection is lost while away and the game is back within **60 seconds** (the page reports in every 10 seconds while away), the next load returns the player to Cedar Valley Garage **2 hours** later on the clock. Coming back after a minute or more costs nothing: the player is simply back in the garage at the same time. Leaving mid-race in a contest or tournament instead runs that event out: the next load, however soon, puts the clock at **9:00 PM** (the same as quitting it, never backward) with no 2-hour penalty on top. If that reaches **midnight**, the day ends there and the next morning starts at **8:00 AM**. Leftover penalty time does not carry into the next day. A late-night penalty shows up as **LOST CONNECTION** in the Morning Report; otherwise a modal in the hub explains it.
- **Cedar Valley** is the career world (the master map). It uses the same physics and Mode 7 rendering as races, but has **no laps, timers, or positions**. Players keep **handbrake, boost, and integrity damage** with no **40 mph** cap. Race voicelines do not fire. The Select/Tab overlay is a **center-filled map** showing only local players (no bot list). World stops are **24-unit** radius circles; transfer into a stop only when moving under **1 mph**, which nullifies speed and opens that stop’s menu directly (garage hub, job, shop, dock, or track event picker—no enter/leave gate). Arriving at **Cedar Valley Garage** fully restores Integrity to **100**. The garage hub is the **Office Hub** picture under a title bar (TEACHER for teachers · CEDAR VALLEY GARAGE · date/clock · SETTINGS). Its items are areas of the picture, outlined in red with a caption when selected: **Trophies** door, **Calendar**, **Laptop**, **Receipts** (Ledger), **Garage** door, and the **rug** (LEAVE). D-pad / arrow keys move to the item in that direction on screen; up from the top row reaches the title bar. From **6:00 PM** on, the hub's **LEAVE** button becomes a red **END DAY / LEAVE** that ends the day (next morning at **6:00 AM**) instead of opening the vehicle list. Back / Escape / B on the hub's main menu always picks LEAVE (or END DAY / LEAVE). **Mom's minivan** is lent only when the player has no driveable vehicle, counting vehicles loaded as cargo. If every driveable vehicle is loaded, LEAVE is refused with a **GO TO DOCK** / **BACK** choice until one is unloaded (a vehicle in the Pit Girl Tow does not count while the tow is locked). Leaving the garage hub places the player on the garage POI (latched so it does not reopen until they drive out of its **24-unit** circle). After leaving any stop menu, the player cannot re-enter that POI until they leave its **24-unit** circle. The top-left **1024×1024** town fence freezes the career clock and changes traffic / tow rules:
  - **Inside the fence:** traffic uses full AI (pathfinding, branches, boost/handbrake, integrity). A traffic DNF **respawns at its origin**. When the car has **any broken part**, or is **DEAD** or wrecked, pause offers a free **blue TOW HOME** that asks for confirmation, free-repairs parts broken while inside the fence, returns to **Cedar Valley Garage**, and does **not** end the day. Parts broken **outside** the fence stay broken after that tow.
  - **Outside the fence:** traffic stays on the **main route** in its road-side lane (±**20**), caps at **40 mph**, and does not take damage, boost, handbrake, or pathfind, except cars that bought a practice-loop ticket (see Test track tickets). When the car is **DEAD** or wrecked, pause offers a **red TOW HOME** that asks for confirmation: it **ends the day** (next morning at **6:00 AM**) and returns the player to Cedar Valley Garage with damage kept. A total wreck (including OOB) opens pause and offers the same red/blue **TOW HOME** by fence location — returning to the garage is always a manual pause choice, never automatic.
  - Pause **VIEW CAR** is inspect-only for the current vehicle (and cargo via Dock). It does not return you to the garage hub — drive to the garage POI (**TOW HOME** is only offered when the car is **DEAD** or wrecked, or has any broken part while inside the town fence).
- Chassis cargo is **Car 1, Compact 2, SUV 3, Truck 4**. Small / medium / large trailers add **4 / 8 / 12** and only one trailer can be installed. Trailer weight scales with quality: **LOW ×1.2, STANDARD ×1.0, HIGH ×0.75** of catalog weight (small 420 / medium 680 / large 920 lbs at STANDARD). A vehicle with a trailer installed cannot be loaded into a trailer, crate, or the Pit Girl Tow, and a trailer cannot be hitched to a vehicle that is loaded as cargo. A chassis can be loaded only when **its own cargo is empty**. In the Dock, an installed trailer is listed as **"<Vehicle>'s Trailer"**. A chassis costs **8** cargo and fits only in a medium or large trailer, or in a crate that holds one bare chassis and nothing else. Parts loaded into cargo leave the garage, so they use **no garage space**. Unloading a part needs **1** free garage space. Parts (and hauled chassis) loaded in a vehicle's bed or its attached trailer count toward that vehicle's **total weight** / overweight budget in the world and garage; for races they are temporarily parked (see Cargo Mass below).
- **Pit Girl Tow**: The Dock always has an extra truck slot, **PIT GIRL TOW**, with **8** cargo (one chassis or up to 8 parts). It is not attached to any vehicle, so it adds no weight. Between **4:00 PM and 8:00 PM** it is locked: its contents are shown, but nothing can be loaded or unloaded. Everything in it travels to every track POI (Contests, Tournaments and Time Trials).
- **Crated (Formbar crates)**: The last Dock entry, **CRATED**, has no limit. Opening the Dock reads the player's **Formbar inventory** and lists each crated chassis there. One Formbar item exists for every chassis × livery color (**36 items**). Only a **bare** chassis (no parts attached) that is not listed, not loaded as cargo, not the car being driven, and not the last vehicle in the garage can be crated. A crated chassis leaves the garage, so it uses **no garage space** and does not count toward the vehicle limit. Unloading a crate needs **8** free garage space and a free vehicle slot, and the chassis always comes out as **STANDARD** quality (quality is not stored in the crate). Load/unload changes only the save; **leaving the Dock** syncs with Formbar (adds crates you loaded, removes crates you unloaded). If the sync fails, it is retried the next time the Dock opens. If a crate was traded away on Formbar while you unloaded it, the unloaded chassis is taken back.
- **Race pool (what you brought)**: At a track POI, eligible vehicles are the car you drove there, any chassis in that car's bed or attached trailer, and any chassis in the Pit Girl Tow (in split screen, Player 2's car and its cargo too when it is parked at the same stop). This race inventory applies to **Contests, Tournaments and Time Trials**: before any of them starts, a vehicle picker lists every race-ready car in the pool (solo too), and the picked car races even if it is loaded as cargo. The server refuses a car outside the pool. Backup cars between rounds come only from this pool (for example, if your first car wrecks, you can pick a car loaded on its trailer). Spare parts for tournament swaps come from the same containers (driven car's bed, its trailer, and the Pit Girl Tow). Cars and parts left in the garage cannot be used. Outside a race pool, vehicle selection never offers a car that is loaded as cargo (in a trailer, crate, or the Pit Girl Tow); unload it first.
- **Trailer hitch / jackknife**: The hitch sits at the tow vehicle's **rear bumper** (`5.2` units behind center). Trailer bed lengths (hitch → axle) are **3 / 4 / 5** for small / medium / large, so the trailer rides close behind with a small gap. Forward motion pulls the trailer. In reverse, the tow vehicle **auto-steers toward the trailer**, and stick input aims the trailer the **opposite** way (`trailerAngle += −steer`), clamped to **±90°**. At a full jackknife, reverse velocity is constrained along the trailer axis (fold cannot go past 90°); unfold by steering the other way or driving forward. Chase cam pulls back mildly (~`6–8` units) while towing.
- **Contests** (Sun–Fri) can be entered at a cup's track stop at or before **6:00 PM** and start at **7:00 PM**. **Tournaments** (Saturday) must be started at or before **12:00 PM**. Round 1 starts at **1:00 PM** and each later round starts one hour later. The clock jumps to the start time as soon as the event is started. Winning, finishing, quitting, forfeiting, or disconnecting from either one immediately advances the clock to **9:00 PM** (never backward, never past midnight) and returns to Cedar Valley Garage without skipping the day.
- Daylight eases between night and day over **two hours**. On June 1 that is **4:00–6:00** and **7:00–9:00**. Both windows shift one minute later each day until December 1, then one minute earlier each day. Time trials use the current clock. Contests use 7:00 PM light. Tournament rounds use their start hour.
- Contest maps are chosen by **weekday index** into the cup’s map list (Sun=0 … Fri=5), not randomly.
- **Morning Report**: When a new day begins, the first visit to the **Cedar Valley Garage** hub shows one modal per event (NEXT / START DAY). Notable events are logged during the day and reported the next morning: red tows (a blue tow inside the fence is never reported), contest results (won with payout / finished Nth / quit), and final tournament results or quitting a tournament. Overnight items follow: **stayed up late** (day ended at/after midnight → 8:00 AM start), FaceSpace sales, overnight deliveries, and the sponsor soft-lock. Then today's schedule: Rainforest deliveries arriving at **12:00 PM** today and **tournament day** (Saturday). The report is saved on the server, so it survives a reload until acknowledged. If the day rolls during a world outing (tow after midnight), the tow is added to that morning's report.
- **Cedar Valley Gazette**: After the Morning Report, Saturday morning prints a town paper for the contest week (Sunday–Friday), and Sunday morning prints one for Saturday's tournament. No Saturday paper if the player entered no contests; no Sunday paper if the player entered no tournament. The paper reports the circuits in town-paper voice and bills the garage driver as **the new driver from Cedar Valley Garage**. If the player entered fewer than three contests that week, filler race stories from that week's unused weekday maps and the real AI field fill the paper to at least three; fillers never invent a player result. Tournament rounds the player missed after a quit still ran on paper among the remaining field. The front page holds the date, headline, and three columns; overflow continues on the back page (two pages max). BACK / B / Escape dismisses the paper and starts the day. Left/Right, swipe, and the on-screen arrows flip front/back when there is a second page. The paper is saved until acknowledged.
- **Test track tickets**: Cedar Valley traffic may buy a ticket to the garage practice loop (the track out back) from **6:00 AM** up to **6:00 PM**. Higher hidden Notoriety raises the chance; a higher ticket price lowers it. Tickets start at **$5** and move in **$5** steps, never below $5. At most **7** cars may be on a visit at once; an 8th successful roll does not enter and raises the price **$5** the next morning. After each practice-loop lap a visiting car has a **25%** chance to leave by the access road. Visiting cars use race driving (no 40 mph cap, lane lock, or no-damage). At 6:00 PM, cars still on the loop finish the current lap and leave. No sales while a contest or tournament session is active. Off-map career time (quiz hours and the like) still sells tickets from NPC main-road lap opportunities. The day's pool is paid the next morning as sales. If the day's time-weighted average occupancy is **2.5 or less** and the price is above $5, the next morning price drops $5, unless that day already raised the price. The Gazette still never prints Notoriety.
- **Notoriety** (hidden, never shown on the HUD or in the Gazette): each contest and each tournament round the player actually ran changes a career score. Quit undamaged **−5**; quit damaged but still running **−2**; quit while dead **0** from the quit lines. Finish **+1**; damaged **+1**; 2nd–4th **+1**; 1st **+2**. Finish dead **+2** and counts as damaged; win dead another **+2**. Dead means HUD DEAD (no power or locked steering) or wrecked. Finish/win dead is a HUD DEAD car that still crossed the line. Settlement snapshots damaged / dead / place / quit at race end, before garage repair or tournament pit work. Infamy is a separate later stat.
- Soft-lock blocks contests/tournaments, garage, jobs, FaceSpace/Rainforest purchases, and day advance. Practice, Time Trial (≤6 PM; broken parts restored on finish/quit), and Online (≤6 PM) remain. No quiz-gated actions remain available while soft-locked.

### Modes
- **Build Submenu**: Accessed from the Title Screen (`BUILD`), containing **Garage**, **FaceSpace Marketplace**, **Rainforest.com**, **Practice**, and **Job**.
- **Practice**: Endless solo (or 2P) free-run on the default track (*Canyon Rallycross*) with no lap limit—just a **Best Lap** counter. Players can enter Practice **without required parts** (missing or already-broken parts apply their mechanical failure effects, with random break effects rerolled at start). No cash payout, no leaderboard submission, and any parts broken during Practice are automatically restored on exit, restart, or disconnect. Costs no career time.
- **Job**: Players start the game with a job. Endless QuizBank mastery quiz shift paying **$25 per correct answer** by default (`$0` on wrong answers; shift continues until leaving). Each answer costs **1 career hour**. In-class mastery-path answers are graded by QuizBank and advance `task_mastery` the same way garage skill checks do. Missed answers are saved, so leaving and reopening the Job menu does not reset the streak. Missing **3 questions in a row** gets the player **fired**; while fired, the Job card becomes **Find New Job**, requiring **5 correct answers in a row** (unpaid) to get hired again. A hidden correct streak also persists between Job sessions: every **20 correct answers in a row** (teacher-adjustable) awards a **raise** that adds **+$5** per correct answer (also teacher-adjustable). Raise levels persist across Job sessions while employed; getting **fired** resets raises to base pay. A wrong answer resets only the hidden streak. Jobs close after **6:00 PM** and while soft-locked.
- **Time Trial**: Solo 3-lap run against a shared top-6 leaderboard (seeded with 5 rival times). From Cedar Valley, Time Trial is opened at a **track POI** and only lists that stop’s cup maps (no cup switching). No cash payout; available until **6:00 PM** (including soft-lock, with temporary break restore). Guest title-screen Time Trial still allows cup tabs.
- **Contest**: Single winner-takes-all 8-racer grid (7 AI rivals in 1P, 6 in 2P) on the cup map for **today’s weekday** from the selected Cup (**Green Circle**, **Blue Square**, or **Black Diamond**) using the selected **Low**, **Std**, or **High** tournament class rules for AI bots (and cup lap counts). At a track stop, choosing **Contest** or **Tournament** opens a class picker showing each class's entry fee and 1st-place prize. Available **Sunday–Friday** at/before 6:00 PM. AI bots automatically balance across all 4 chassis classes around the players' chosen builds (targeting 2 of each chassis). Requires a small upfront entry fee; players must finish in **1st place** to win the cash prize (2nd–8th and DNF pay `$0`). Ending the contest advances the career day.
- **Championship Tournament**: Multi-round 8-racer cup (7 AI rivals in 1P, 6 in 2P; 6 rounds × **7 laps** in **Green Circle Cup**, 6 rounds × 3 laps in **Blue Square Cup**, 6 rounds × 3 laps in **Black Diamond Cup**). Held on **Saturdays** at/before 6:00 PM. Each cup offers **Low**, **Std**, and **High** classes where all AI bots run all Low, all Std, or all High quality parts respectively, balanced across all 4 chassis classes around the starting player build(s). Offline, any race-ready player build may enter any class; entry fee is paid upfront and payouts are awarded only at the end of the tournament. Finishing or quitting the tournament advances the career day. From round 2 onward, the closest AI still racing who sits ahead of you in championship points is tagged with a multiplayer-style **RIVAL** nameplate (none if nobody qualifies).
- **RIVAL marker**: In Contests, Tournaments and online races a **RIVAL** tag floats over the racer whose place you must take to be first. In a tournament that is the overall points leader. If the leader is wrecked or gone, the tag moves to the next racer whose points are still level with or above yours. Before any points are scored, it is the live race leader. In a Contest or a single online race it is the live race leader. No tag shows while you lead. In split-screen each view shows its own player's rival, and the rival can be the other player.
- **Cup Trophies**: Finishing **1st overall** in a tournament (offline or online) clears that class for the cup. Wins are stored on the career save. A **Black Diamond High** clear before the deadline is the story championship win. The Tournament screen places a **bronze** (Low), **silver** (Std), or **gold** (High) cup on each cup card for the highest class cleared.
- **Online Multiplayer**: Split into **Online Tournament** (cup & Low/Std/High class selectable, separate matchmaking lobbies per `cup + class`, authoritative multi-round server room) and **Online Contest** (single race on a random Blue Square track). Clicking either opens a **Global** / **Local** modal. Online play has **no entry fees or cash payouts**. Online tournaments enforce the selected class cap on players: your chassis and every installed part must be at or below the selected class quality.
- **Local 2-Player Split-Screen**:
  - **Joining**: Player 2 presses **Start** on a controller Player 1 isn't using. If Player 1 is on a controller, the second controller joins. If Player 1 is on keyboard, Player 1 must **hold Escape** while Player 2 presses Start on any controller; that controller then belongs to Player 2. Joining is blocked while touch controls are active, during a race session (Practice, Time Trial, Tournament, Contest, Online) and between tournament rounds. Touch controls never turn on during split screen.
  - **Menus**: Only Player 1 controls menus. Either player can pause a race, and only the player who paused can drive that pause menu. Player 2 drives their own vehicle pick. During Player 2's turn, Player 1's controller, keyboard and mouse are ignored for that menu.
  - **Removing Player 2**: The pause menu gains **REMOVE PLAYER 2**. In a Tournament or Contest this ends it for both players after a confirm (no refund). In Practice / Time Trial the run restarts solo. In Cedar Valley, Player 2's car leaves in place.
  - **Vehicles**: Every vehicle choice is made twice: Player 1 picks, then Player 2 picks a **different** eligible car. When leaving the garage, Player 2 picks a different race-ready car (Mom's minivan if none is left). If Player 2 joins while out in Cedar Valley, they get a car the next time Player 1 leaves the garage.
  - **POIs**: Only Player 1 can open a POI. If Player 2's car is parked inside the same POI circle when Player 1 arrives, Player 2's car and its cargo/trailer join the race pool.
  - **Wrecked or out of bounds in Cedar Valley**: The world keeps running while one player can still drive; the game only pauses by itself when both are out. The other player, whoever it is, can drive back to the Cedar Valley Garage and it opens as normal for both. If Player 1 is out, the garage is the only stop Player 2 can open. **TOW HOME** stays in the pause menu, and is only the free town tow when every wrecked car is inside the town fence. Either way both cars keep the parts they broke outside town.
  - **Damage**: In Contests, Tournaments and Time Trials both cars keep their broken parts, however the race ends (finish, wreck, out of bounds, forfeit or quit). Results name the player (`P2 V8 ENGINE`). Between tournament rounds the spare-part swap and the 1-part Pit Girl repair happen for each car. A player whose car still can't race picks a backup (Player 1 first); the tournament can only go on while there is a race-ready car for each player.
  - **Race screen**: Each view has a one-line card at the top left (player, place, lap) with the laps-left tag beside it and the rear-view mirror under it; integrity and part breaks are at the right. One race clock for both players is under the shared minimap, with the tournament round, or the time left to finish once that is counting down. The top center stays clear.
  - **Winning and records**: A tournament or contest is won if **either** player wins. Player 2 is not a separate player for anything else; Player 2's leaderboard times are saved as Player 1's (same name, no P1/P2 tag).
  - **Other**: The in-race Select/Tab info overlay is disabled during split-screen races. Player 2 gets a distinct livery color if both cars share one.
- **Business hours**: Ace's Hardware, Mark's Precision Parts, Heavy Metal Machine Shops and Dusty's Dirtpile are open **6:00 AM–8:00 PM**. Outside those hours their stops show a **CLOSED** sign and nothing can be bought, repaired or traded. Rainforest.com and FaceSpace are online and never close. The Job still closes after **6:00 PM**.
- **Shops**: Rainforest ships Low and Standard parts in two days and no longer sells High. No shop sells bare chassis: they come from FaceSpace rigs, Formbar crates and Dusty's trades. Mark's Precision Parts sells High immediately, including High mechanic tools. Ace's Hardware sells Low and Standard immediately, including mechanic tools, at **1.25×** Rainforest price. Heavy Metal Machine Shops repairs any broken or FUBAR part, installed or loose. The price is the **normal** broken-part skill-check question count (not the FUBAR 3× count) times the player's job reward per correct answer (class base plus raises). Loose parts use the repair count; installed parts use the repair-in-place count. Both include the class complexity multiplier, but mechanic tools give no discount. A confirmation modal shows the price before the player pays. Dusty's Dirtpile trades three loose parts for one random part one quality above the lowest part loaded; three High parts award a bare chassis. Broken and FUBAR parts are accepted and count by quality like intact parts. The hub laptop opens FaceSpace, Rainforest, and Play Online.

---

## 2. Controls

| Action | Keyboard (P1) | Gamepad (P1 / P2) |
| --- | --- | --- |
| Throttle | `W` / `Up` | `A` (Btn 0) |
| Brake / Reverse | `S` / `Down` | `B` (Btn 1) |
| Steer | `A` / `D` or `Left` / `Right` | Left Stick / D-Pad |
| Drift | `Left Shift` / `Right Shift` | `RB` (Btn 5) |
| Turbo Boost | `Space` | `X` (Btn 2) |
| Clutch | `C` | `LB` (Btn 4) — hold to disengage power / coast |
| Toggle 4WD (Selectable 4WD) | `F` | `Y` (Btn 3 / SNES `X`) — switch 2WD ↔ 4WD mid-race |
| Shift Up (Manual) | `E` / `]` | D-Pad Up / R-Stick Up |
| Shift Down (Manual) | `Q` / `[` | D-Pad Down / R-Stick Down |
| Pause / Resume | `Esc` / `P` | `Start` (Btn 9) |
| Bigger Map & Standings (Hold during race) | `Tab` | `Select` / `Menu` (Btn 8) |

**Race order on the HUD.** Races with places (Contests, Tournaments, Online) show a small live ranking under the top-left card: place, paint color (the same as the dot on the minimap) and a short name. A wrecked car shows `X`, and a finished car's name turns green. Holding `Tab` / `Select` grows that list into the full standings (lap, integrity, finish time, plus tournament points) and grows the minimap in its corner, with the middle of the track left clear. Practice and Time Trial only grow the map. In Cedar Valley it opens the large valley map, and an online racer who is done gets the full-screen standings while the others finish. Split screen has neither the list nor the hold.

**Menu BACK buttons are selectable.** Every menu and modal BACK button is part of its selection list. On full screens, BACK is in the top-left: press Up past the top of the content to select it, and Down or Right to return. In modals, BACK is under the list: press Down past the last entry to select it, and Up to return. `Enter` / `A` presses the selected BACK. `Esc` / `B` still go back from anywhere.

### Mobile Touch & Tilt (in-race)

Enabled on touch-capable devices during single-player / online races (disabled for local 2P split-screen). Inputs merge into the same normalized race-input vector as keyboard/gamepad (no separate physics path).

| Action | Touch (always on) | Tilt (additive when **TILT** is on) |
| --- | --- | --- |
| Throttle | Hold right half of screen | — |
| Steer | Drag left/right from touch origin (deadzone 8 px, full at 80 px) | Roll ±15° (deadzone ±1.5°, curve 1.5, 60 ms smooth; tilt-right steers right) |
| Boost | Drag up (≥35 px) | Pitch forward ≥7.5° (after ±2.5° pitch deadzone) |
| Brake | Drag down (≥35 px); overrides throttle | Pitch backward ≥7.5°; overrides throttle |
| Handbrake (Drift) | Large left **HB** button above gear arrows (hold) | Same |
| Horn / Lights | Tap center of screen (no button graphic) | Same |
| Drive Select (Selectable 4WD) | **2WD/4WD** beside HB when equipped | Same |
| Shift (Manual) | Vertical swipe on gear indicator (one shift per gesture) | Same |
| Pause | Tap player car (not a drag) | Same |
| Enable / disable tilt sensors | Top-left **TILT** toggle | — |

Calibration uses a live preview under **Controls → Mobile**: a chase-cam vehicle responds to right-side touch drag and tilt; the floating drive diagram appears while touching. **CENTER** recenters tilt neutral, **TILT** enables sensors, and side/pitch sensitivity sliders plus invert toggles (default **off**) tune response. Touch/tilt settings (sensitivity, invert, calibration, layout, tilt on/off) persist in SQLite `user_settings.settings_json` via `PATCH /api/player/settings` when logged in, with `localStorage` (`fullsend_mobile_controls_v4`) as the guest/cache copy. Default tilt sensitivity is **2.0×** steer / **0.5×** pitch. If motion sensors are unavailable or permission is denied, touch controls keep working.

**iOS note:** Safari only grants motion access over **HTTPS** and only when `DeviceOrientationEvent.requestPermission()` runs inside the same tap that enables tilt (the in-race **TILT** button or **Calibrate**). Deferred/game-loop calls are rejected. With ngrok, tap through the “Visit Site” interstitial first, then enable tilt.

---

## 3. Driving Physics & Handling

The simulation runs at a fixed **60 Hz** timestep (`1/60s`). World speeds scale by `2.34375×` relative to the MPH readout (`234.375` world units/s = `100 MPH`).

### Steering, Inertia & Carving
- Heading rotates first, then existing world velocity is projected onto the new forward/lateral basis so inertia naturally creates slip, understeer, and oversteer.
- **No turning in place**: yaw rate ramps from `0` at standstill to full at `48` world units/s (~20 MPH), and reverses sign when rolling backwards, so a car steers like a car in reverse. Steering, Drift and the handbrake do nothing to the heading of a stopped car; to turn around, drive forward and back (a three-point turn). Lean is gone for players and AI alike.
- **Friction ellipse**: the tyres share one grip budget between driving/braking and cornering. Using it all to accelerate or brake leaves about half the cornering grip (`sqrt(1 − 0.75 × usage²)`), and hard cornering likewise trims drive traction (never below `30%`). On a reverse-cambered or side slope a car at rest stays put while the tyres can hold `g × sin(cross slope)`.
- **Effective Handling** blends chassis/part Handling with Lift depending on the surface:
  - **Pavement / Boost / Pit (Dry)**: 100% Handling bonus, 0% Lift bonus.
  - **Wet Pavement (Rain)**: Reduced lateral grip (`0.68×`), slightly degraded braking (`0.86×`), and weight-scaled effective handling (`0.84 × (1 / weightFactor)^0.45`, clamped `0.62×–0.96×`), so light, high-handling cars retain crisp wet-asphalt cornering while heavy, low-handling builds understeer, slide wider, and need earlier braking.
  - **Dirt Track (Smooth Dirt)**: pavement Handling scaled by the tyres' grip on packed dirt (`baseHandlingFactor × 0.95 / 1.15`, about `83%`), and never worse than loose dirt (the Dirt rule below); near-zero abrasion (`0.02`). Street builds keep most of their pavement handling there; off-road builds lose nothing against dirt, they just gain little.
  - **Dirt / Rocks / Offroad**: 50% Handling bonus + 75% Lift bonus.
  - **Mud**: 0% Handling bonus + 100% Lift bonus.
  - **Grass**: Slick low-friction surface with strong high-speed understeer and braking penalties.
- Higher effective handling **carves** more velocity with the nose and redirects scrubbed lateral slip back into forward speed rather than losing it to friction.
- Turn radius is **tight at low speed** and **widens progressively with speed** (`1 / (1 + excessSpeed × speedPenalty)` above ~18% top speed). **Effective Handling** directly counteracts this speed-widening penalty, while even high-handling builds must brake and/or drift around corners at high speed.
- **Trail-Braking & Oversteer Correction**: Regular braking at speed (`> 25` world units/s) adds a mild turn-in assist (`up to 1.10×`) while straight that fades out as sideways slip builds; when sliding (`|latSpeed| > 10`), regular braking strongly boosts lateral grip, realigns the nose toward the travel vector, and redirects scrubbed lateral slip into forward momentum (while easing forward brake drag) so catching oversteer preserves speed — stronger and cleaner with better **Front Brakes**.
- Returning steering to center triggers **caster self-centering**, boosting lateral grip to settle slides cleanly.

### Body Roll, Suspension & Tyre Marks (visual only)
- Cars **lean out of the turn** on their springs with cornering force. The lean falls with **Effective Handling** on the current surface: a poor-handling car leans further (settling at up to about 14°); a good one stays flatter. The springs are loosely damped, so the body **overshoots and rocks back**: a quick left-right flick throws it well past its settled lean (up to about 19°), and poor handling keeps rocking longer.
- The sprite **flattens** when the suspension compresses (landings, dips; up to 24%) and **stretches** when the wheels hang (crests, jumps; up to 12%). At normal ride height it is its default size.
- **Tyre marks** are left when sliding sideways, sooner while drifting: rear tyres first, all four in a full slide. Black on pavement, brown on dirt and grass, pale on ice; none in water or in the air. They fade out after about 28 seconds.
- None of this changes grip, speed or damage.

### Drifting (Rear Brakes) & Drivetrains
- **Handbrake hold**: below `3` world units/s, holding **Drift** locks the rear wheels (up to the rear tyres' grip), so a car parks on a hill; the 10% and 25% test pads hold every reference build.
- Holding **Drift / Rear Brake** (`Shift` / `RB`) increases turn-in rate (up to `1.75×` on RWD, with greatly reduced speed-widening), drops lateral grip, applies a light rear-brake speed scrub, and kicks the tail outward at speed (`> 59.5` world units/s).
- Better **Rear Brakes** (Disc & higher quality) produce a crisper tail-kick, stronger drift turn-in, lower yaw instability (easier to hold a clean drift angle), and better drift-exit momentum retention.
- While drifting sideways, yaw instability continuously tries to swing the rear out, requiring active counter-steering.
- Releasing Drift from a real slide grants a brief **0.45s drift-exit window** with extra lateral-to-forward momentum retention.
- **Drivetrain Behavior**:
  - **FWD (`Front-Wheel Drive`)**: Throttle understeer when accelerating through corners, light rear-brake handbrake tail-kick (`0.45×` kick, low instability, reduced drift wear, and no power-slide drift-exit boost), and high stability on Grass/Mud.
  - **RWD (`Rear-Wheel Drive`)**: Sharpest turn-in and full drift tail kick-out/exit retention, with a modest loose-surface acceleration penalty on Dirt, Rocks, Grass, and Mud.
  - **AWD (`Full-Time AWD`)**: Strong all-surface traction (`+8%` loose-surface accel, reduced dirt roughness) and controlled rally slides without pavement bind.
  - **4WD (`4WD Transfer Case`)**: Maximum off-road traction (`+16%` off-road/mud accel, `0.78×` dirt roughness, `+0.08` climb-slope bonus), trading off pavement bind (wider turning radius on asphalt) and weak drift angles.
  - **Selectable 4WD (`2/4WD`)**: Press `F` (keyboard) or `Y` (gamepad) mid-race to switch between **2WD** (RWD handling & drifting on asphalt) and **4WD** (full transfer-case off-road & climb traction).
- **Drift Wear & Low-Integrity Cutoff**: Drift is disabled while Integrity `<= 8` (just like Manual Boost). Grounded drifting above `25` world units/s deals continuous Integrity wear (ramping to full rate at `110` world units/s) that scales steeply with vehicle weight (`9.0 × (weightFactor / 0.72)^2.6` Integrity/s, `0.45×` on FWD) and is mitigated by **Wear Armor** (up to `70%`). Light cars pay low drift wear (`9/s` before Wear Armor), while heavy builds pay steeply (`~72/s` on a max-weight unarmored truck) unless they invest in Wear Armor.

### Braking & Reverse
- Braking always takes priority over throttle (pressing **B** / `S` / `Down` brakes even if gas is still held; holding both brakes smoothly to a stop without reversing).
- **Service brakes are half as strong as before (physics v5)**: one constant (`FRONT_SERVICE_BRAKE_SCALE = 0.5`) halves the regular (front) brake; catalog brake factors are unchanged, and the rear brake / handbrake, boost and engine braking are not scaled. Braking force is also capped by front-tyre grip (`peak grip × g × mass × 0.65` front axle share). Stops from 68 MPH take about `2.0–2.4×` the old distance (heavier builds at the long end); plan the brake point earlier and use engine braking.
- Regular braking is **progressive and softer** (with a low-speed taper to prevent sudden stops), scaled primarily by **Front Brakes** (Low Drum `0.75×` → Std Drum `0.85×` → High Drum / Low Disc `0.95×` → Std Disc `1.08×` → High Disc `1.25×`), **vehicle weight**, modest **effective handling** (`0.75 + effHandling × 0.25`), and surface grip.
- Regular braking stabilizes the chassis and **corrects oversteer** (boosted lateral grip, yaw realignment toward travel direction, and suppressed high-speed oversteer kick).
- High-speed braking on **Grass** is heavily degraded.
- **High-Torque Reverse Gear**: Dedicated short reverse ratio (`2.35×`, stronger than 1st gear) in the same wheel-torque formula, whose speed range (`61` world units/s, `26 MPH`, at redline) comes from the same power curve as the forward gears: no separate cap. On **Automatic** transmissions, Reverse is deliberate: come to a stop (under `3` world units/s) and keep holding Brake (**B** / `S` / `Down`) with throttle released for `0.25` s, or press Brake fresh while already stopped. Holding Brake while still rolling forward only brakes, and holding throttle and brake together slows to a stop without reversing. On **Manual** transmissions, **B** / `S` / `Down` only brakes — downshift from **1** into **R** (at low/zero speed) and press throttle to reverse.

### Transmission & Tachometer
Vehicles use a **Manual (5-speed + R)**, **Automatic (4-speed + R)**, or **Overdrive Automatic (5-speed + R)** transmission determined by the installed transmission part.

| Gear | Speed range at redline (% of rated speed) | Torque Ratio | Role |
| --- | --- | --- | --- |
| **1** | 28% | `1.85×` | Punchy launch & steep hill crawling |
| **2** | 50% | `1.48×` | Low-speed acceleration & tight hairpins |
| **3** | 75% | `1.15×` | Mid-range cornering ceiling |
| **4** | 102% | `0.90×` | Full rated top speed on standard straights (top gear on 4-speed Auto) |
| **5 (OD)** | 138% | `0.65×` | Tall low-torque overdrive for long straights, downhills, or boost (Manual & Overdrive Auto only) |

- **Lugging**: In 2nd–5th gear below `30%` of the gear's range the engine is under its powerband and wheel torque falls toward `40%` (1st gear slips the clutch instead).
- **Force model (physics v5)**: every grounded tick sums signed forces: `mass × dv/dt = drive − rolling − terrain − aero − brakes − mass × g × sin(grade)`, with one gravity `g = 135` world units/s² for grades, camber and flight. Resistances can bring the car to rest and hold it there but never push it backwards. **Drive** is the least of three limits: torque through the gear (`ratio × torque(rpm)`), power over speed (`P / speed`), and the driven tyres' grip (`peak grip × g × mass × driven share`, share `1.0` AWD/4WD, `0.62` RWD, `0.55` FWD). On a steep climb loose ground gives way under the driven tyres: from a `35%` grade to `65%` their drive grip falls to `0.65×` on dirt, `0.60×` on rocks and off-track and `0.45×` in mud (none on pavement or packed Dirt Track; brakes, cornering and flat launches are untouched). Better tyres, 4WD, lockers and low range all raise the climb limit; **boost** adds power but never grip. A short pitch can be carried on speed, a long one cannot: a car that runs out of grip slows, stops, and **slides back down** at full throttle until it finds grip, brakes or a flatter slope. **Rolling** is `c0 × mass` per surface (pavement `8`), **aero** is `17.5 × CdA × (speed / 192.1875)²` and does not depend on mass, and **terrain** drag (`k × mass × speed²`) gives each loose surface its pace (below). A neutral 4,600 lb car (`P = 4,900`) launches at `76` world units/s² of wheel force in 1st, climbs about a 58% grade in 1st, and balances at 82 MPH on flat pavement.
- **Power vs. Torque**: **Power** sets wheel power `P = 4,900 × e^(0.83 × powerDelta)` and therefore sustained speed. **Torque** sets low-rpm wheel torque (`× (1 + 0.30 × torqueDelta)`): launch, hill crawl, towing. Above `40–80%` of the gear's range the torque curve rises to `1.7×` the force the build needs at its rated speed, so every build is power-limited, not torque-limited, at rated speed in 4th gear. Gear ranges scale with the build's rated speed (a faster build is geared longer), so wheel torque per gear scales with `P / rated speed`. A build whose launch is grip-limited (light RWD street cars) gains nothing at launch from more torque: it needs traction (AWD) instead.
- **Rated top speed**: the garage MPH is the speed where wheel power meets rolling + aero resistance on flat pavement, solved per build. There are no speed caps: top speed on any surface or grade is wherever drive meets resistance, so a car can run past its rated speed downhill or on boost. 5th gear (Overdrive) reaches the same power-limited top speed at lower rpm; on the automatic box it is only selected when it pulls at least as hard as 4th.
- **Redline**: past rpm `1.0` the power curve falls to zero over the next `25%` of the gear's range, and the engine adds over-rev drag (`3×` the engine-brake rate per unit of rpm past redline). Over-rev is drag, never a speed clamp, so a long downhill can still push past redline. Integrity wear from redline or chugging applies only while the accelerator is down.
- **Engine braking**: with the clutch engaged and throttle released, the engine drags the car down in proportion to rpm and the gear's torque ratio (`26` world units/s² for a neutral car at redline in 1st, about a third of that in 5th). Coasting therefore slows hardest in low gears and longest in top gear (top-gear coast-downs run about `1.9–2.7×` as far as before). It is zero when airborne, with the clutch held, during a shift, or with a broken driveline. Lifting off part-throttle gives partial engine braking. Engine braking (over-rev drag included) goes through the driven tyres, so it can take no more than their traction, and together with the service brakes no more than all four tyres' grip: dropping a manual into 1st at speed slows the car hard (about `1.75×` brakes alone from 150 units/s, since the service brakes use only the front tyres) but never past the tyres. Gear-dump and downhill over-rev with the throttle released add no Integrity wear.
- **Clutch & shifts**: Holding **Clutch** disengages the engine (no drive, no engine braking). Each shift opens the clutch briefly: `0.06` s on a manual; the automatic cuts drive for `0.06` s of its `0.22` s shift.
- **Auto Shifting**: Upshifts near redline (`91%` RPM, `95%` into 5th only on flat/downhill grades) under throttle when the next gear pulls at least as hard at the current speed, or whenever the engine is past redline. Off throttle it **holds its gear** on descents so engine braking works, and it never downshifts into a gear that would put the engine at `95%` rpm or more. It downshifts when RPM drops or when climbing steep grades.
- **Manual Shifting**: Gives direct control over gear selection (a flashing `SHIFT!` alert appears near redline on the HUD). Pinning RPM at redline (`>= 95%` with the accelerator down, up to `4.8`/s) or bogging/lugging the engine with the accelerator down in gears 2–5 below its powerband (`28% / 36% / 48% / 60%` RPM, up to `3.6`/s) deals continuous **Wear** Integrity damage (mitigated by **Wear Armor**). Coasting, engine-braking, or over-revving with the throttle released deals no redline or chug wear.

### Elevation, Slopes & Airborne Physics
- Tracks use a bilinearly interpolated heightmap (`track-height.png`). The car reads grade and banking from its nine-sample footprint (see Terrain Damage). When half the wheelbase is over a ledge (a lip, a drop, the foot of a wall), the grade comes from the half still on the ground, so a lip never reads as a steep slope under the wheels.
- **Uphill / Downhill Gravity**: grade is the along-slope part of gravity (`mass × 135 × sin(grade)`) in the same force sum as the engine, on every surface and with or without throttle. 1st gear out-pulls steep grades and 5th bogs; a car with too little torque for a grade stalls and rolls back. Rolling resistance alone holds a car still on grades up to about 6%.
- **Steep Ledges & Flanks**: ground ahead **in the direction the car is travelling** that rises more steeply than the car can climb (`0.85 + (Lift − 0.5) × 0.44` rise per run, measured 3.5 units ahead) acts like a wall with no bounce: the velocity going into the flank is removed and the rest (sliding along it) is kept. One rule covers head-on ledges, groove walls and berms at any angle. The same test is also swept along every tick's path (every unit, `5.75` units ahead so the nose meets it), so no speed, angle or tick timing lets a car on the ground skip a wall and pop up onto it; a car stopped this way rests short of the face. Damage grows with the square of the speed into the flank (`12 × (v² − 32²) / 100²`, capped at `28`; nothing below `32` units/s), scaled by low-lift vulnerability (`1.35 − Lift × 0.75`) and Impact Armor. Geometry only: torque, gear, surface and weight do not change it, and the car is never thrown backwards.
- **Banked Corners**: cross slope pulls every vehicle the same way, `135 × sin(cross slope)` toward the low side, held by tyre grip until the slope beats it. No per-class or per-lift term.
- **What the body rests on**: the footprint's nine samples, not the single point under the centre. On 8-bit maps the centre is moved toward the row and column averages by up to `0.67` units, so single-pixel pits, bumps and the `~1`-unit terrace steps that look flat in play (pit strips, paved straights) are bridged, while a real lip, drop or wall edge moves it by at most that much. 16-bit maps have no pixel noise and use the centre sample. Cars are placed at this resting height when they spawn, reset or touch down, so they never start a fraction of a unit above the ground and fall with the drive cut.
- **Leaving the ground (physics v5)**: the body follows the ground, and the suspension can lift it at most `3 g` (a sudden rise beyond that is compression, not upward speed). When the ground falls away faster than gravity plus the car's downforce (a crest with `speed² / radius > 135 × (1 + downforce × (speed / 192)² / mass)`, a lip, a drop) the car flies its own arc; once the suspension droop (`1` unit) runs out the wheels are off the ground. It leaves with the velocity it had: off a ramp lip that is `speed × ramp grade` upward. There are no speed thresholds or caps, and the rule is the same on every surface. On 8-bit maps the body's vertical speed is filtered over up to `20` units per height level, so terrain steps never throw the car.
- **In the air**: one gravity (`135`), exact arc, and light aero drag on the horizontal speed. No drive, brakes, boost or steering, so nothing pressed in the air changes the flight (heading included). Flight is identical over any surface.
- **Landing**: touchdown is found along the whole tick's path, so a fast car cannot pass through a thin ridge or into a hillside. The velocity into the ground (along its normal) is removed and its size is the **impact speed**: a downslope landing as steep as the fall costs almost nothing, a flat landing takes the full fall, an upslope adds the climb (`landing on a slope = fall × slope factor`). Every chassis takes `0.012 × (impact − safe)²` Integrity, where the suspension's safe speed is `45 + 20 × Lift` units/s. **Impact Armor** scales the damage only; the path is identical with or without it. Hard landings also scrub up to `20%` of horizontal speed (`0.25%` per unit/s beyond safe, armour-free). One damage event per landing. Typical crest hops (fall below `45`) are free; a 20-unit drop costs a Lift 0 car about `10`, a 40-unit drop about `42–44` (about `13` with full Impact Armor).
- **Shared prediction**: the AI route planner and jump detection (`Track.jumps` launch speeds) use the same flight and landing rules (`public/src/sim/jump-predictor.js`), so bots see the same arc and damage the car will get.

---

## 4. Surfaces & Track Hazards

Physics v5: **Speed Mult** is now the pace a neutral car settles at (through rolling `c0` and speed² terrain drag), not a cap. Faster builds lose roughly the same share; heavier builds lose a little more. Launch and braking feel the surface through rolling resistance and **peak grip** (× g): pavement `1.15`, Dirt Track `0.95`, dirt `0.80`, rocks/off-track `0.70`, grass `0.55`, mud/water `0.45`. **Accel Mult** below scales traction and braking; **Drag** applies to braking only.

| Surface | Speed Mult | Accel Mult | Lateral Grip | Drag | Special Behavior |
| --- | --- | --- | --- | --- | --- |
| **Asphalt / Start-Finish** | `1.00×` | `1.00×` | `7.4` | `0.55` | Full Handling bonus; zero wear. |
| **Canyon Dirt** | `0.42×–0.96×` (groove vs mound) | `0.76×` (Lift-scaled) | `5.2` | `1.15` plus roughness | Smooth groove stays near `0.94×`. Rough mounds fall back to the lift curve and lose more speed unless wheel torque per weight is high. |
| **Dirt Track** | `0.95×` | `0.92×` | `6.1` | `0.70` | Smooth, darker packed dirt. Handling is `83%` of pavement handling or the dirt value, whichever is higher; lateral grip follows its tyre grip like the other surfaces (`7.4 × 0.95 / 1.15`); near-zero abrasion (`0.02`). The safe, smooth line for cars and street builds, usually longer; lifted builds are already as quick on dirt. |
| **Rocky Trail** | `0.38×–1.12×` (Lift-scaled) | `0.60×` (Lift-scaled) | `4.4` | `1.75` | Abrasion `1.4` (the harshest surface); heavy slowdown for low-lift builds. |
| **Rough Off-Track** | `0.40×–1.10×` (Lift-scaled) | `0.62×` (Lift-scaled) | `2.1` | `1.70` | Abrasion `1.0`; rough rumble & slowdown. |
| **Grass (Slip)** | `0.93×` | `0.90×` | `0.85` | `0.72` | Minimal speed loss, light abrasion (`0.08`), but very slippery (`0.58×` steer, poor high-speed braking). |
| **Mud** | `0.78×` | `0.74×` | `1.45` | `1.35` | Slick surface, light abrasion (`0.05`), uses **100% Lift** for handling. |
| **Water** | `0.22×–0.78×` (depth-scaled) | `0.33×–0.74×` (depth-scaled) | `1.45` | `1.35×`–`4.32×` | Runtime surface override over water pools. Behaves as Mud, but cuts speed proportionally to how deep the car is submerged. Driving half the car's height underwater without an intact **Snorkel** causes an instant DNF (`ATTEMPTED FISHING MINIGAME`), treated as a normal wreck. |
| **Boost Pad** | `1.38×` | `1.40×` | `6.5` | `0.35` | Triggers a free `0.85s` speed boost (`0.6s` cooldown) when grounded. |
| **Pit Strip (+)** | `0.98×` | `0.98×` | `7.0` | `0.55` | Restores Integrity at **+42/s** while grounded; manual boost disabled here. |
| **Barrier Wall** | `0.45×` | `0.50×` | `4.0` | `2.50` | Car-height physical wall (`7.5` units tall). Bounces car back toward road center (or straight out of the wall when the road center is across it) and deals weight- and speed-scaled **Impact Damage** (`6 × weightFactor^1.35 × speedMult`, `0.35s` cooldown; heavier cars take more damage). The car's whole path each tick is checked, so no speed skips a wall corner, and a bounce never lands on a wall or out-of-bounds pixel. Touching a wall never puts a car out of bounds: a car that comes down on a wall top (or is shoved into a wall) is put back on the side it came from with the same bounce and damage. Only a clean flight over the wall (body above the wall top minus `0.5` the whole way) can land beyond it. Thin out-of-bounds seams between a wall and drivable ground (anti-aliased wall edges, at most ~2 px thick) are repaired to the neighbouring surface when a track loads. |
| **Out of Bounds** | `0.00×` | `0.00×` | `4.0` | `3.00` | Instant vehicle explosion on ground contact/landing. |

### Weather & Mud Zones
- **Daily career weather**: a day after a dry day has a **1 in 5 (20%)** chance to be a wet day; a day after a wet day has a **30%** chance, so wet spells can run several days in a row. A rolled wet day has a **30%** chance to become a **storm**. From **December through March**, a wet day is **snow**, and a storm is a **snow storm**. April through November stay rain and storm. The server rolls the forecast **7 days ahead** (today + the next 7 days); a rolled day never changes. The Office **Calendar** shows a sun, rain-cloud, storm, snowflake, snow-storm, or Hell icon on every forecast day and every past day, a moon-phase icon on every day, and a wet day adds a **RAIN TODAY**, **STORM TODAY**, **SNOW TODAY**, or **SNOW STORM TODAY** line to that morning's Morning Report.
- **Cedar Valley, Contests, Tournaments, and Time Trials** run in that day's weather: on a rain or storm day every one of them (every Tournament round included) runs wet. Snow and snow-storm days run in that snow weather and load the same mud overlay, drawn as snow. Time Trial leaderboards stay a single shared board per map regardless of weather. **Online** races always run **Clear**.
- Lighting (day/dusk/night ambient, headlights, skybox) follows the **career clock** — Contests at **7:00 PM**, Tournament rounds at their start hour, Time Trials at the current clock.
- On a **clear** Cedar Valley night, once the clock lighting would turn headlights on, a soft cricket loop plays under the drive and fades out again through dawn. Rain, storm, snow, snow storm, and Hell stay silent. The loop is `public/assets/sounds/night-crickets.wav`.
- **Moon cycle:** a **30-day** lunar month. **June 1, Year 1** is a full moon; new moon falls on day 15 of the cycle. A dry night uses one of eight sky strips (`fullsend-night-00` … `07`). Ambient follows a continuous illumination curve: a dry **full moon** is bright enough to race with headlights off (ambient about **0.40**); a dry **new moon** is pitch black (about **0.03**) and needs headlights. A rain day uses `fullsend-weather-rain.png` as the celestial sky layer. A rainy night keeps that same cloud strip and tints it by moon phase (full moon dim grey-blue, new moon nearly black) instead of the night/moon sky. Rain multiplies night ambient by **0.45**. Practice Night and the map editor 3D Night preview use the current career moon (full moon if none is loaded). Online races stay daytime Clear.
- **Hell** is a separate environment (not rain+night). It uses `fullsend-hell-sky.png`, `fullsend-hell-mountains.png`, and `fullsend-hell-foreground.png`. Every ground texture and water pool is tinted red. Practice, the map editor 3D preview, and the teacher console `WEATHER HELL` can select Hell. Hell is never rolled by the career forecast. Setting it makes today's Cedar Valley drive and career events use Hell until the weather is changed or the day rolls. Hell is dry: no mud overlay, wet asphalt, or rain streaks.
- **Northern lights:** on a dry Clear or Night sky from **October through February**, `fullsend-aurora-overlay.png` draws in front of the celestial layer and behind the mountains. Opacity is **0 at 9:00 AM**, fades in to **full at 10:00 PM**, and stays full overnight until 9:00 AM. Rain, storm, and Hell hide the aurora. March through September it does not appear.
- **Storm** uses `fullsend-weather-storm.png` as the celestial sky layer, thicker and faster rain streaks, and random lightning flashes that brighten map lighting, followed by thunder. A storm night keeps that storm strip and tints it by moon phase. Storms use the same mud overlay and wet-pavement handling as rain.
- **Snow** uses `fullsend-weather-snow.png` as the celestial sky layer, `fullsend-snow-trees.png` for the parallax tree line, and falling snow instead of rain. Grass, out-of-bounds grass, mud, and the spawned mud overlay read as snow; dirt, dirt track, pavement, offroad, pit strips, and walls keep their colors. The overlay drives as mud. Trees, grass tufts, and boulders take a snow cover. Water pools become pale ice with no ripples: the car rides the ice plane, does not sink, and cannot get the fishing DNF. Ice rolling resistance is low, so speed holds across a pool. Ice grip is **0.38**, below mud **0.45**, enough for a stopped car to crawl off, with almost no lateral bite. Grass, pavement, and dirt still drive as themselves. A snowy night tints the snow strip by moon phase. Aurora stays hidden while it is snowing.
- **Snow storm** uses a darker grade of the snow sky, the same snow tree line, and denser snowfall. Every ground pixel except walls is drawn as bright snow, and scenery takes a heavier snow cover. Water is ice. Every drivable surface except walls and out-of-bounds drives with mud numbers. Boost pads still boost, pit strips still repair, abrasion stays on the original surface, out of bounds still explodes, and walls are unchanged. `getSurfaceAt` reports mud on the spawned overlay and the original surface everywhere else.
- **Practice** can still pick Clear / Rain / Storm / Snow / Snow Storm / Night / Hell for local free-runs (no leaderboard). Night uses the career moon for sky and ambient. The teacher console `WEATHER` rerolls the forecast, and `WEATHER STORM`, `WEATHER RAIN`, `WEATHER SNOW`, `WEATHER SNOWSTORM`, `WEATHER HELL`, or `WEATHER CLEAR` sets today and applies that weather immediately to the current drive.
- When rain, storm, snow, or snow-storm weather is active (Practice, or a career wet day), each map activates its dedicated **mud overlay layer** (`*-mud.png`), combining intentional map-specific mud traps (apex puddles, split-lane strips, shortcut bogs, and basin crossings) with organic scattered mud puddles while preserving walls, Start/Finish, Pit Strips, and Boost Pads. In snow and snow storms that overlay is drawn as snow and still drives as mud. Snow does not wet the pavement.
- **Flood water**: the mud layer can also hold flood water (`[30, 144, 255]` dodger blue, painted with **Flood Water** in the Map Editor's Mud Layer mode). In a **storm** each painted area fills like a scenery water pool: a flat plane at the lowest ground along its rim, so only ground below that level is under water. It drives, slows and drowns cars as **Water** does, on the road too. In a **snow storm** the same water is there as **ice**. In every other weather (rain and plain snow included) the painted area is ordinary ground, not mud. A pixel is either mud or flood water. Where a flood touches a scenery pool, the pool's surface counts as the rim. Rivals plan around the flood in storms and drive over the ice in snow storms.
- Rain races feature the overcast rain sky strip, falling rain streaks, darkened wet terrain with visible mud zones on both the track and minimap, slick **Wet Asphalt** handling (favoring light, high-handling cars over heavy, low-handling builds on paved sections to balance heavy/lifted builds' advantage in **Mud**), and full **Mud** physics, AI routing, and squelch audio. Night rain keeps that rain sky and tints it with the moon.
- **Mud physics** (physics v5): mud has dirt's rolling resistance at rest, a slower pace through speed-dependent drag, and low grip (0.45 g). Whether a stopped car can drive out of a mud hole depends on its tyres, driven axles and gearing: Mud/Weather tires (×1.35 mud grip) and Crawlers (×1.15), lockers (×1.25), AWD/4WD (all wheels driven) and low range all help; Street tires (×0.75) and two-wheel drive struggle on any mud climb. `node tools/physics-lab/climb-check.mjs --rain` lists the spots on each map where a build cannot start from rest.

### Terrain Damage (physics v5: geometry + material)
Terrain wear has two independent parts. **Geometry** is the shape of the ground and costs the same on every surface: a bumpy paved road and the same bumps in dirt wear a car identically. **Material** adds abrasion per distance on harsh surfaces. A steady slope of any steepness costs nothing, and slowing down or more **Lift** reduces every term.

The car reads the ground from nine height samples over its wheelbase and track (plus a curvature probe under each axle). Anything smaller than one heightmap level is ignored, so 8-bit terrain steps are never felt as bumps. Ground steeper than a wheel can follow (a ledge, wall or drop) is handled by flank contact, flight and landing instead, never counted twice.

- **Bottom-out** (dips, the foot of a ramp, abrupt edges): suspension compression is `speed² × curvature` under the worse axle, measured on the same resting surface the body rides on (so 8-bit pixel noise and terrace steps never bottom the suspension out, and flat-looking pavement costs nothing at any speed); an abrupt grade change hits as `speed² × Δgrade / 3`. Compression above the suspension's capacity (`g × (1.5 + 4.5 × Lift)`) costs `25` Integrity/s per `g` over, reduced by **Impact Armor**. A filleted 30% ramp at road speed costs nothing; the same ramp with an abrupt edge does, and a lifted truck takes a fraction of a street car's hit.
- **Belly scrape** (crests, ramp tops): the hump under the middle of the car over a crest beyond belly clearance (`0.15 + 0.65 × Lift` units) costs `18` Integrity/s per unit at 100 units/s (× speed²), reduced by **Wear Armor**.
- **Rough traversal**: ground roughness (residual height noise under the car) beyond what the suspension soaks (`0.15 + 1.05 × Lift` units) costs `9` Integrity/s per unit at 100 units/s (× speed²).
- **Abrasion** (material): `2.8 × abrasion × (speed / 100)^1.5` Integrity/s, reduced by **Lift Armor**. Abrasion: Rocks `1.4`, Rough Off-Track `1.0`, Dirt `0.06` in a smooth groove rising to `0.20` on mound flanks and ruts (side slope `15%` → `45%`, or bumps under the car; a steady climb is not rough), Grass `0.08`, Mud `0.05`, Dirt Track `0.02`; pavement, water and ice `0`. Rock wear is far above dirt on the same bumps (the Proving Ground requires `≥ 2.5×`; it measures `11–33×`).
- **Flank contact** (ledges, groove walls, berms): see **Steep Ledges & Flanks** above.
- **Low cars pay for speed off the road**: a car near Lift 0 has little suspension or clearance to spare, so rough ground at racing speed costs it many times what it costs a lifted rig. At a crawl it gets through most of the same ground nearly free. Lift around `0.9–1.0` is the build for rough ground.

Rocks surfaces still spawn movable boulders (see Rock Boulders); those hits are a separate collision.

### Dirt Groove vs Mounds
Winding dirt sections are a depressed rut with rippled mounds on either side. Both are still the Dirt surface; physics tells them apart from the heightmap.

- **In the groove** (low roughness): packed-dirt speed near `0.94×` and about a third of the wear of the mounds. Nothing steers a car toward the groove centre: cross-slope pulls every vehicle equally (`g × sin`), and a car that meets a wall too steep for its clearance loses only the speed going into it.
- **On the mounds** (high roughness): speed blends back toward the old lift curve (`0.58×` at no lift up to `1.18×` at full lift), then drops further by up to about `24%` when roughness exceeds wheel torque per weight. The same roughness is also mass-scaled resistance subtracted from wheel torque. Drag rises with the speed ratio. A car in 4th/5th bogs. A high-torque truck holds more speed.
- Roughness does not create a new surface, and track images are unchanged.

### Graded Roads & Gap Channels (Map Editor)
Stamping a spline in the Map Editor reshapes the heightmap; the game only reads the resulting PNG, so physics, AI and rendering see exactly what was stamped.

- **Road floor**: always level across its width. Along its length it follows the original ground, or, with **Smooth Road**, is pulled toward a straight grade between the spline's end heights (`0–100%`; the main loop's baseline is its start-line height). **Cut Depth** (`0–20`) lowers the whole floor further.
- **Banking** (**Bank Roads**): each point's **Bank** (`0–16`, outside-edge rise at full curvature) is scaled by how sharp the curve is there, so straights stay level. The floor's cross slope is capped at `0.5` (≈27°).
- **Walls**: inside the Wall Offset the ground blends from each road edge back to the original terrain (smoothstep: no crease at the foot). Wall height is the real edge-to-terrain difference. The editor labels each wall by its steepest perpendicular rise over `3.5` units: under `0.6` a surfable groove wall, under `0.85` steep but followable, under `1.29` a face for low-lift builds, above that a face for every build. A face stops a car driving into it head-on; a shallow, oblique line up a steep wall can still climb it, because faces are measured along the direction of travel. With **Add walls**, the barrier ring just outside the Wall Offset stands the set **Wall Height** above the ground under it, point by point: a raised, cut or banked road does not change it, and it never builds on a wall already standing there or on another road's walls.
- **Where roads overlap**: a road whose floor overlaps another road's floor while running along it (a rut or lane inside a wider road, averaged over each stretch of overlap, within 45°) is graded over it: its cut, floor and walls are carved into that road. Where a branch *crosses* the main road, the main road's floor is kept and the branch is graded only outside it; a road's walls never reach onto the floor of a road beside it.

---

## 5. Integrity, Turbo Boost, Armor & Wrecking

### Integrity & Pit Strips
- Every racer starts with **100 Integrity**, except as below.
- **Track POI integrity**: Arriving at a Cedar Valley track POI records each player car's current Integrity. Every **Contest** race and every **Tournament** round started there begins at that recorded value, for the car that was driven in. Other cars from the race pool (cargo, trailer, Pit Girl Tow) start at 100. Leaving the POI puts the world car back at the recorded value. **Time Trials always start at 100.**
- **Cedar Valley Garage** resets all vehicle Integrity to **100**, however you arrive there: driving into the garage POI, either TOW HOME, or returning to the hub after a race.
- **Pit Strips** are the **only** way to restore Integrity during a race (`+42/s` while grounded).
- **Pit Strip repair**: In a race, when a **DEAD** vehicle's Integrity reaches **100** on a Pit Strip, one broken part that keeps it from driving is repaired and Integrity drops to **10**. This repeats, one part per full bar, until the vehicle can drive again. Order: Engine, Transmission (automatic), Drivetrain, Axles (when the driven end broke), Steering. Other broken parts stay broken, and missing parts cannot be repaired. A repaired part is also whole on your career save once the race result is in, and it can break again later in the race. It works the same for rivals and online, but not in open-world Cedar Valley.

### Turbo Boost
- **Manual Boost**: Available while grounded, off Pit Strips, and with Integrity `> 8`. Consumes **25.5 Integrity/s** (reduced by **Wear Armor**, up to `70%`) while adding full-authority engine power (`3.0×`, or `1.65×` while **Drifting**) through the drivetrain—scaling wheel torque, acceleration, hill-climb push, and dirt resistance naturally with gearing, mass, and surface traction up to a boosted gear speed cap (`min(1.42, gearCap × 1.25)`, or `min(1.24, gearCap × 1.12)` while drifting). Boost never adds speed mid-air.
- **Boost Pads**: Grant `0.85s` of free grounded power boost with zero Integrity cost.

### Armor Types
Builds have three independent damage-mitigation stats:
1. **Lift Armor** (up to **92%**): Reduces material **abrasion** (Rocks, Off-Track, Dirt). Derived directly from the **Lift** stat (`liftNorm × 0.78`). Lift also raises suspension capacity, belly clearance and the roughness the suspension soaks (see Terrain Damage).
2. **Impact Armor** (up to **70%**): Reduces Barrier Wall hits, flank contact (ledges, groove walls, berms), suspension bottom-out, slope-matched landing damage, dynamic boulder impacts, and car-to-car collision damage. Comes from the Full-Size Truck chassis, Leaf Springs, Heavy Straight Axles, Hydraulic Assist Steering, 40" Crawler Tires, and armor options (**Stinger Bumper**, **Rock Sliders**, **Panel Armor**, **Roll Cage**) (`~3.9%` per point, capping at `18` raw points).
   - *Design Note (Weight Tradeoff)*: Heavy Impact Armor parts intentionally trade wall-impact resilience for combat and obstacle-clearing mass. Because immovable **Barrier Walls** scale damage up with vehicle weight (`weightFactor^1.35`), stacking heavy armor increases wall-hit self-damage and braking distance; however, that same added weight benefits movable collisions—heavier armored rigs take **less** damage from and deal **more** damage to other cars, and absorb/punt movable **Rock Boulders** the same way (via boulder-to-car weight ratio and mass-weighted impulse).
3. **Wear Armor** (up to **70%**): Reduces continuous **Overweight** wear damage, weight-scaled **Drift Wear**, and **Manual Boost** Integrity drain. Comes from Leaf/Spring/Bypass Suspension, Straight/Heavy Axles, Pitman/Hydro Steering, Heavy Diesel, both 4WD drivetrains, Mud/Weather and Crawler tires, **Long Arms**, **Slip Yoke Eliminator** and **Skid Plate** (`4%` per point). The best Low rig reaches about `21%` and the best Standard rig `42%`; only a High wear-focused truck reaches the `70%` maximum. Collision parts (Stinger, Panel Armor, Sliders, Roll Cage) give Impact Armor only.

### Car-to-Car Collisions
- Racers collide horizontally within `9.5` world units (skipped if vertical separation `> 10` units, allowing jumps over other cars).
- Collisions apply a **mass-weighted elastic impulse** (heavier vehicles budge less while lighter vehicles are pushed harder) and deal `6–27` base Integrity damage (scaled linearly up to ~50 MPH closing speed), multiplied by **opponent-to-self weight ratio** (`0.40×–2.25×`, so heavier cars take less damage and lighter cars take more) and mitigated by **Impact Armor** (`0.22s` cooldown).

### Rock Boulders
- At race/map spawn, boulders of varying random size (`0.55×–1.55×`) spawn across all **Rocks** (`SURFACE_TYPES.ROCKS`) terrain (deterministic for seeded Time Trials & Tournaments).
- Each boulder's weight scales with its size (`0.77–5.11` weight factor): light boulders are punted away with noticeable recoil/damage, while massive boulders hit like a solid wall.
- Integrity damage scales with impact speed, **boulder-to-car weight ratio** (`0.35×–2.65×`, capped at `42`), and **Impact Armor** (`0.22s` cooldown). Airborne vehicles can jump cleanly over boulders.
- Once hit, a boulder immediately stops colliding with all vehicles, slides to a stop (no rolling physics), and despawns **1.0 second** after coming to rest.

### Map Scenery Layer
- Every map has a color-coded **scenery layer** PNG (`assets/track-scenery.png` or `assets/maps/<id>-scenery.png`) where each filled circle encodes a sprite's world `(x, y)` center and collision/footprint radius, and filled blue regions encode water pools:
  - **Static Boulders** (`[255, 140, 0]` orange): Uses the same 16-bit boulder graphics as dynamic boulders, but permanent and immovable.
  - **Trees** (`[20, 160, 40]` forest green): 4-variant 16-bit evergreen/canyon pine sprites, permanent and immovable.
  - **Grass Tufts** (`[180, 255, 60]` lime green): 4-variant 16-bit grass/scrub tuft sprites, decorative only (no collision).
  - **Water Pools** (`[30, 144, 255]` dodger blue): Flat horizontal water planes placed outside the driveable area (`OUT_OF_BOUNDS`) with no collision. Each pool **self-levels** by dropping its flat plane elevation to the minimum terrain height along its rim edges so all edges sit cleanly under the terrain surface.
- All maps populate biome-appropriate scenery outside the track area (`OUT_OF_BOUNDS`). Collision is **never** calculated for scenery outside the track zone, grass tufts, or water pools; only static boulders and trees placed inside the track zone enter `track.collidableScenery`.

### Map Structures
- Maps may list **structures** in `mapDef.structures` (edited with the Map Editor's **Structures** mode). Each is a 4-sided building with a rectangular footprint (four right angles): `x, y` center, `width`, `depth`, `angle` (degrees; the editor snaps to **15°**), wall `height`, roof `peakHeight` (`0` = flat), `ridgePos` (`0–1` peak line position across the depth, shown in the editor as a **Peak Center Offset** slider from `−100%` to `+100%`; at either end the wall on that side extends up to the peak, giving a shed roof). The peak line always runs parallel to the width sides; rotate the structure to turn it (legacy `ridgeAxis: 'depth'` entries are converted to the equivalent rotated form), `wallTexture` / `roofTexture` (image files in `public/assets/structures/`) and `texScale` (world units per texture tile).
- **Per-wall textures**: optional `walls: { front, back, left, right }`, each `{ texture?, fit? }`. A wall without its own `texture` uses `wallTexture`. **Front** is the rotation-handle side (the editor labels the walls F/B/L/R); left and right are as seen standing outside facing the front. `fit: true` stretches one copy of the image across the whole wall (left→right, from the wall's highest point down to the floor), for signs and facades, instead of tiling it every `texScale` units. Gable/shed tops are cropped from the stretched image.
- **Presets**: the editor's Preset menu applies a saved look. **Cedar Valley Garage** is a 72×48 building with 27-unit walls and a 12-unit centered gable. It uses barn-red board-and-batten siding (`cvg-siding.png`), a fitted front facade with the "CEDAR VALLEY GARAGE" sign, two roll-up bay doors and an office door (`cvg-front.png`, 256×96), windowed gable ends (`cvg-side-windows.png`) and a forest-green standing-seam metal roof (`cvg-roof.png`). `npm run generate-structure-textures` creates all of these.
  - The structure texture pack adds seven more presets. Every wall is **Fit**, and both gable ends use the same end texture:

    | Preset | Width × depth | Walls / peak | Roof |
    | --- | --- | --- | --- |
    | Stadium Bleachers | 240×84 | 20 / 40, shed (`ridgePos 1`) | `bleachers-crowd.png`, texture scale 40 |
    | Cream Siding Ranch Home | 112×72 | 36 / 18 | `shingles.png` |
    | Two-Story Brick Home | 108×78 | 60 / 18 | `shingles.png` |
    | Tan Mobile Home | 136×44 | 34 / 7 | `corrugated-metal.png` |
    | Blue Mobile Home | 136×44 | 34 / 7 | `shingles.png` |
    | Auto Parts Store | 150×80 | 45 / flat | `tar-roof.png` |
    | Off-Road Park Office | 104×64 | 38 / 14 | `cvg-roof.png` |

    The bleachers' high wall is at the back and their sloped roof is the seated crowd, so rotate them until the low front faces the track; texture scale sets how dense the crowd looks. These textures are hand-made PNGs in `public/assets/structures/`; the generator does not create them.
- **Foundation**: optional `foundationHeight` (`0`–`80`, default `0` = none; the editor slider goes to `40`) and `foundationTexture` (default `concrete.png`). The foundation is a block with the same footprint, from the base up to the floor (`floorZ = baseZ + foundationHeight`), always tiled every `texScale` units. The walls, and any **Fit** image, start on the floor. On sloped ground the uphill side of the foundation is partly buried. It is part of the solid structure, so collision is unchanged.
- **Ground seating**: the base sits at the **lowest terrain point** under the footprint (`baseZ = minGround − 0.35`), so the foundation (or the walls, without one) always reaches into the ground and nothing can be seen or driven underneath. Eaves sit at `floorZ + height`, raised if needed to clear the highest ground point under the footprint; the peak line sits at `eaves + peakHeight`.
- **Tail lights**: every car (and its trailer) shows glowing red tail lights whenever its headlights are on. Switching the headlights off turns them off too. Parked dummy cars stay dark.
- **Headlights**: vehicle headlights and LED light bars light up walls and roofs with the same beam cone, range and color as the ground. Only surfaces facing the lamp are lit, and the light fades with height above it.
- **Collision**: structures are solid. A car whose center enters the footprint (grown by `3.5` units) while below the roof line minus `0.5` is pushed back out of the side it crossed. The into-wall velocity is reflected at `0.35` restitution, the sliding velocity keeps `82%`, and impacts faster than `22` units/s deal the same weight- and speed-scaled **Impact Damage** as Barrier Walls (`6 × weightFactor^1.35 × speedMult`, using the into-wall speed, `0.35s` cooldown, mitigated by Impact Armor). A car that is airborne above the roof lands on it and can drive across it (`track.getHeightAt` includes roofs). Hit boulders bounce off structures too.
- **AI**: bots treat structure footprints as wall-severity obstacles in lane planning and count them as obstacles when stalled against them.

### Dummy Cars
- Maps may list parked **dummy cars** in `mapDef.dummyCars` (Map Editor **Props** mode → Dummy Cars): `{ x, y, angle, vehicle, color? }`. `angle` is the heading in degrees (`0` = facing +x; the editor snaps to **15°**). `vehicle` is any `VEHICLES` id or `mom_minivan` and picks the body sprite and paint. The optional `color` (`[r, g, b]`) repaints it. Dummy cars never move or drive.
- They draw with the chosen vehicle's 16-angle sprite and sit on the highest ground under them (roofs included).
- **Collision**: a car-length capsule made of two circles (radius `4.25`, `±3` units along the heading). They are static obstacles in the same system as trees and static boulders: the racer is pushed out, inward velocity is reflected and damped, and Impact Damage applies with Impact Armor mitigation. Hits spray paint and glass chips. Racers airborne more than `1.5` units above the `8`-unit roof clear them. AI bots steer around them, and the online server builds the same collision from the map.
- Maps may list **flag poles** in `mapDef.flagPoles` (Map Editor **Props** mode → Flag Poles): `{ x, y, angle, height, image }`. `angle` is the direction the flag flies (`0` = toward +x), always snapped to **15°**. `height` is the pole height in world units (`6`–`160`, default `32`). `image` is a file in `public/assets/flags/` (default `american-flag.png`, made by `npm run generate-flag-images`; more can be uploaded from the editor). The flag is `0.4 × height` long (clamped `4`–`48`) and keeps the image's aspect ratio.
- The flag waves in the wind in game (WebGL and the software fallback). The animation is render-only and never affects the simulation.
- Maps may list **light posts** in `mapDef.lightPosts` (Map Editor **Props** mode → Light Posts): `{ x, y, angle, imagePitch, height, image, lightAngle, lightPitch, lightArea, lightStrength, nightOnly }`. `angle` is the post's facing (15° steps, `0` = toward +x). The post is always vertical. `imagePitch` tips the lamp image down from upright (`0`–`90`°; `90` = facing the ground, e.g. a stadium light bank pitched down). `height` is `6`–`160` (default `36`). `lightAngle` turns the lamp relative to the post (`-180`–`180`). `lightPitch` is degrees below the horizon (`0`–`90`, default `70`; `90` = straight down). `lightArea` is the beam half-angle (`5`–`80`, default `40`). `lightStrength` is `0`–`3` (default `1`). `nightOnly` (default `true`) lights the lamp only in Night/Hell, in Rain/Storm at any hour, or after dusk; when off, it always shines. `image` is a file in `public/assets/lights/` (default `street-lamp.png`; `globe-lamp.png` also ships, both made by `npm run generate-light-images`; more can be uploaded from the editor). It is drawn as a flat panel fixed in the world at the top of the post, facing `angle` and tipped by `imagePitch`, not as a sprite that turns to the camera; its back is drawn dark.
- A lamp lights the ground, structures and sprites through the headlight pipeline as an elliptical pool where its beam cone meets the ground. The nearest 8 lamps to the camera are lit (headlights keep at least 8 of the 16 WebGL spot slots). The post blocks racers with a thin collider the height of the post; light is render-only.
- **Collision**: the pole is one circle of radius `0.9` at its base. It is a static obstacle in the same system as trees and dummy cars (push-out, Impact Damage, metal chips). Racers airborne more than `1.5` units above the pole top clear it. AI bots steer around it.
- Maps may list **sound emitters** in `mapDef.soundEmitters` (Map Editor **Props** mode → Sound Emitters): `{ x, y, distance, volume, sound }`. Each plays its `sound` on a loop: a WAV, MP3 or OGG file in `public/assets/sounds/` (default `crowd-cheer.wav`, a 12-second seamless loop of crowd shouts and applause; `pre-race.wav` is a heavier, lower crowd roar; both are made by `npm run generate-sounds`, and more can be uploaded from the editor). `volume` is `0`–`1` (default `0.8`). `distance` is `20`–`800` world units (default `160`). The sound is at full volume within `15%` of `distance` of the emitter, then fades as the square of the remaining distance to silence at `distance`.
- Emitters play during the countdown and the race (and in the open world), panned left/right relative to the camera like nearby engines, on the SFX volume channel. In split-screen each emitter follows whichever player hears it loudest. The 6 loudest emitters play at once. They stop when paused, on menus, and when muted. Emitters are audio only: no collider, nothing in the simulation reads them, and they are not part of the compat hash or the track digest.

### Engine Sound
- Each engine has its own sound, made from its firing pattern: the **Inline-4** is a bright, buzzy, high-revving rasp; the **V6** an even, nasal howl; the **Performance V8** a deep cross-plane burble with a lumpy idle and pops when you lift off at high revs; the **Heavy Diesel** a low turbo inline-6 thump with injector clatter, a turbo whine that builds with revs and a blow-off hiss when you lift.
- Options add to the engine's sound: a **Turbocharger** adds turbo spool and blow-off (the diesel already has them), a **Supercharger** adds a blower whine locked to the revs, a **Cold Air Intake** adds intake rasp under throttle.
- **Boost** has its own sound on top of the engine: a kick as it lights, a whine locked to the revs (it drops at each upshift), a roar that keeps rising with road speed even at redline, and a soft purge hiss when it stops, followed by a few deep, separate exhaust pops if you lift off the throttle. Each engine's boost is pitched to suit it, highest on the Inline-4 and lowest on the Heavy Diesel. Below **60 Integrity** the engine runs rough and misfires more as integrity falls.
- The **Classic Exhaust** option replaces all of this with the original shared engine voice, whatever the engine and options.
- A broken part stops changing the sound (a broken turbo stops whining, a broken Classic Exhaust gives the engine its own sound back). A broken engine is silent.
- Engine sound is audio only: nothing in the simulation reads it. Rival cars nearby play their own engine's sound too.

### Progressive Part Breakage & Wrecking
- Touching **Out of Bounds** or submerging half the vehicle's height in **Water** without an intact **Snorkel** (`ATTEMPTED FISHING MINIGAME`) explodes the vehicle immediately (treated as a normal wreck: DNF, 0 Tournament points) and breaks **1–3 random intact parts** (at least 1 required part if any remain). In Cedar Valley these breaks are never free-repaired by the blue tow.
- Dropping below **0 Integrity** (non-OOB) does **not** immediately wreck the vehicle. Instead, **1 random intact installed part** (required or optional) breaks, an on-screen HUD alert announces the broken part and its effect, and the vehicle regains **+25 Integrity** (for a required part) or **+10 Integrity** (for an optional part). This repeats until no intact parts remain, at which point the vehicle officially wrecks (`WRECKED!` / `BREAK DOWN!`).
- **Broken Part Stat Rule**: Every broken part loses all positive (`+`) stat benefits and special features (e.g., Light Bar / La Cucaracha Horn / Snorkel), keeps all negative (`-`) stat penalties, and keeps its full weight. Exception: **Suspension** and **Axles** break at one end only, so they keep **half** of their positive benefits.
- **FUBAR**: Whenever a part breaks (race, wreck, garage install/remove failure, failed break-down, or a completed in-place repair that breaks again), there is a **25%** chance it becomes **FUBAR**. A FUBAR part is still broken for driving. Repairing it in the garage takes **three times** as many skill-check questions as a normal broken part. Heavy Metal still charges the normal broken-part price. Dusty's Dirtpile accepts FUBAR parts for trade-up.
- **Damage cues** (look only; they do not change physics): a broken **engine** or **transmission** drips oil and leaves dark round stains of mixed sizes on the ground under the car. A drip whose centre lands inside an existing stain grows that stain, eased, up to about twice a vehicle width. At **50 Integrity** or below the tailpipe smokes, starting white and turning gray then black by about **10 Integrity**, and thicker as Integrity falls. Sparks spray under the car when it bottoms out, and while an **axle** or the **tyres** are broken.
- **Per-Slot Mechanical Failures**:
  - **Engine**: No power/torque output, `0.0K RPM`, and engine audio is silenced.
  - **Transmission**: Automatics lose all power/torque output; Manuals lose **1 random gear (1–5)** and automatically skip over the lost gear when shifting.
  - **Steering**: Steering locks at the exact steering input position when it broke (randomized at start in Practice).
  - **Axles**: The **front or rear** axle breaks at random (50/50). Either negates all **Wear Armor** (`0%`), and changes driven-axle behavior:
    - *Front*: `FWD` loses all power/torque; `AWD`/`4WD`/`2/4WD` becomes `RWD` (`2WD`).
    - *Rear*: `RWD` loses all power/torque; `AWD`/`4WD`/`2/4WD` becomes `FWD`.
    - *Axles missing* (Practice): All drivetrains lose power/torque.
  - **Drivetrain**: No power/torque output.
  - **Front Brakes**: No braking deceleration or brake oversteer recovery.
  - **Rear Brakes**: No drifting.
  - **Tires**: Randomly pulls/drags the car toward the left or right side while moving, and the tread's grip and armor bonuses are lost. The diameter's weight, Handling, Lift and gearing stay.
  - **Suspension**: The **front or rear** breaks at random (50/50). Either negates all **Lift** and **Lift Armor** (`0%`).
  - Suspension and axles are one part each, so they break **once**: the other end cannot break later. The HUD shows which end broke.
- **DEAD Vehicle**: A vehicle with no power/torque output or with broken **Steering** counts as **DEAD**. The HUD drive box shows `DEAD` and the Pit Girl calls the run over. A car with broken steering still has engine power.
- **AI Auto-Forfeit**: AI rivals automatically forfeit **3 seconds** after their vehicle is DEAD. The clock waits while they are on a Pit Strip being repaired.
- **Persistence & Forfeit**: Parts broken during Time Trial, Contest, Tournament, or Online races remain broken on your career save even if you **Forfeit** or finish the race, unless a **Pit Strip repair** fixed them during it. Broken parts stay attached to the build until removed or repaired in the Garage (and in Tournaments you can switch to another eligible backup rig between rounds).
- **Tournament Spare-Part Swap**: After each non-final round of a tournament started from a track POI (whether you finished or wrecked), every broken part on your race car (each player's in split screen) is swapped for an intact spare of the same slot from the race pool, if one fits (it must pass the part's requirements and not duplicate another installed part). Highest quality wins, then highest Rainforest price. The broken part takes the spare's place in that cargo container, so cargo use does not change. This happens **before** Pit Girl Repair.
- **Leaving a race (pause menu)**: Only **Contest** and **Tournament** races offer **FORFEIT** (Practice offers **RESTART**). No pause menu goes straight to the main menu:
  - **Time Trial → LEAVE**: the run is recorded as a DNF (so soft-lock repairs still apply) and you go back to the **Time Trial menu**, never to the Cedar Valley Garage. The results screen's **LEAVE** does the same. When the run started at a track stop, your car is parked there again and BACK from the menu returns to that stop. After a **DNF**, if a race-ready car is still in your race inventory (the raced car counts if it still runs), the results screen also offers **CHANGE COURSE**, **CHANGE CAR** and **RETRY** (RETRY opens the vehicle picker when the raced car is too broken). A clean finish, or a DNF with no race-ready car left, only offers the way out. RETRY SAVE appears if saving failed.
  - **LEAVE becomes TOW HOME** only when the car you drove there is **DEAD** (no power output or broken steering) or wrecked. Other broken parts keep LEAVE. It applies to: Time Trial pause and results screens, track stops, closed businesses, and the BACK button of open shops. It is judged on the car you drove there; another car in cargo or the Pit Girl Tow does not change it. These follow the normal tow rules (red outside the town fence: ends the day, damage kept) and a red tow asks for confirmation first. A repair at Heavy Metal fixes the car you are driving right away, so BACK returns.
  - **Out of Bounds in a Time Trial** always turns LEAVE into TOW HOME when it happens to a car you drove there (Player 2's too), even if that car could still be driven. It stays that way for the rest of the visit, including after RETRY, CHANGE CAR or CHANGE COURSE.
  - **Practice → LEAVE** returns to the garage.
  - **Tournament → QUIT TOURNAMENT** (also on the between-round results screen) confirms the consequences first: a **DNF (0 PTS)** in the current race (if it is not already scored) and every remaining race. Rivals' remaining races are scored on paper (seeded order favouring their points so far), then the tournament ends with final standings and pays out normally for the place you still hold, including a win and cup clear. The entry fee is never refunded, damage already committed stays, and there is no Pit Girl repair or spare swap for unraced rounds. A live-authority round is forfeited through the race server first.
  - While a forfeit or quit waits on the server, a **RETIRING... / QUITTING TOURNAMENT...** screen says what it is waiting for (with **RESEND** if a live forfeit takes over 25 s). Offline forfeits skip the in-browser simulation of the rest of the field; the server computes the official result.
- **Tournament Pit Girl Repair**: Between Tournament rounds (offline or online), whether you **finish, DNF, or forfeit**: first every broken part is swapped for an intact spare of the same slot from your race inventory (POI tournaments), then Pit Girl fixes **1** remaining broken part per car (a required part first, otherwise an optional one). Only then is the vehicle checked for next-round legality; if it is legal you can continue.

---

## 6. Vehicle Builds, Parts & Quality System

### Quality Tiers
Every chassis and part has a quality tier that scales its benefits, its non-intrinsic drawbacks, price, and breakage risk during failed mechanic checks. **Intrinsic drawbacks** (physics v5) are the physical cost of what a part does — a transmission's gear ratio, a lift kit's or big tyre's handling loss, an independent axle's lower ride height, a heavy engine's mass up front — and are the **same at every quality**: High quality no longer softens them and Low quality no longer worsens them. Every part with a drawback declares it intrinsic except **drum brakes**, whose handling penalty still scales with quality. A part's `intrinsic` list can also name a physical *benefit* (a tire's Lift or Handling from its diameter): that is fixed too, and stays when the part breaks. Part tooltips show the adjusted values.

| Quality | Positive Effects (`+`) | Negative Effects (`-`) | Cost Mult | Break Chance on Failed Check |
| --- | --- | --- | --- | --- |
| **LOW** | `0.40×` | `1.35×` | `0.60×` | `50%` |
| **STANDARD** | `0.80×` | `1.00×` | `1.00×` | `35%` |
| **HIGH** | `1.35×` | `0.65×` | `1.70×` | `20%` |

The Negative Effects column applies only to drawbacks that are not intrinsic. Part type decides what a rig is good at; quality decides how good. All-Low builds top out at `3.5★` in any one stat and all-Standard builds at `4.0★`, both with every point still worth its full amount. `5.0★` takes mostly High parts that raise that stat (see **Weight & Stat Scaling**).

### Chassis Catalog

| Chassis | Examples | Base Cost | Base Weight | Max Weight | Drag area (CdA) | Yaw inertia | Ride height (Lift norm) | Axle ratio | Other |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Cars** | Impreza / Miata / Civic | `$1,600` | `1,650 lbs` | `3,600 lbs` | `0.83` | `0.964` | `-0.096` | `1.161` | |
| **2-Door Compact** | Wrangler / FJ | `$1,800` | `2,200 lbs` | `4,550 lbs` | `1.00` | `0.982` | `-0.048` | `1.00` | |
| **4-Door SUV** | Cherokee / 4Runner / Explorer | `$2,000` | `2,800 lbs` | `5,900 lbs` | `1.00` | `1.00` | `0` | `1.00` | Neutral |
| **Full-Size Truck** | Tacoma / Ram 1500 / F-150 | `$2,200` | `3,500 lbs` | `7,900 lbs` | `1.13` | `1.018` | `+0.048` | `0.95` | `+1 IMP ARM` (frame) |

**Chassis identity is physical (physics v5)**, not stat bonuses: **drag area** sets the rated top speed for a given power; **yaw inertia** divides steering response and slip recovery (not braking); **ride height** adds to the suspension's Lift before the soft cap; the **axle ratio** multiplies wheel torque (launch, hills) without changing top speed. A car is slippery and short-geared, a truck bluff and tall-geared with a frame that takes hits. The values are calibrated so a mid-range build drives about as it did with the old bonuses (`+2 HND +2 PWR -2 LIFT` car, `+1 HND -1 LIFT` compact, `-1 HND -1 PWR +1 LIFT +1 TRQ` truck). A chassis's **advantages** (CdA or yaw below 1, extra ride height, axle above 1) scale with chassis quality like any benefit (the table shows them at `1.00×`; a Standard car's drag area is `0.864`); its **disadvantages** are intrinsic.

### Part Slots & Catalog
A build has **9 Required Slots** (1 part each) and a set of **Option Slots** (1 optional part each, within your chassis weight budget). Chassis type and **chassis quality** set how many:

| Chassis | LOW | STANDARD | HIGH |
| --- | --- | --- | --- |
| **Car** | 2 | 3 | 4 |
| **2-Door Compact** | 3 | 4 | 5 |
| **4-Door SUV** | 3 | 4 | 5 |
| **Full-Size Truck** | 4 | 6 | 8 |

Every part in Options uses a slot, including trailers and broken parts. A vehicle that already had more options than slots when this rule arrived keeps them, but cannot take another until it is below its limit. AI opponents follow the same table: in a lower class they drop the last options on their template.


Each entry lists stat effects, then the part's mechanical profile in brackets where it has one (see **Mechanical Profiles** below). These are catalog values, before quality: a `+` gives `0.40×` / `0.80×` / `1.35×` of it at Low / Standard / High.

- **Engine**: *Inline-4 Engine* (`+1 HND, +2 PWR, +1 TRQ`, [high-rpm pull ×1.06, engine braking ×0.85], 310 lbs, C1), *V6 Engine* (`+3 PWR, +3 TRQ`, 490 lbs, C2), *Performance V8 Engine* (`-1 HND, +6 PWR, +3 TRQ`, [high-rpm pull ×1.08, engine braking ×1.1], 660 lbs, C3), *Heavy Diesel Engine* (`-2 HND, +6 PWR, +7 TRQ, +1 WEAR ARM`, [low-rpm pull ×1.12, high-rpm pull ×0.88, engine braking ×1.6], 860 lbs, C3). The V8 is the top-end engine; the diesel pulls hardest low down and holds descents, but is heavier and runs out of breath sooner.
- **Transmission** (Manual = 5-speed + R, 160 lbs, C1; Auto = 4-speed + R, 240 lbs, C2; Overdrive Auto = 5-speed + R, 240 lbs, C2, higher cost). A gearbox no longer adds Power or Torque; it sets the gearing:
  - *High-Gear* ([final drive ×0.90]): taller in every gear: more reach on boost and descents, less pull.
  - *Med-Gear*: reference gearing.
  - *Low-Gear* ([final drive ×1.12]): shorter: harder launches and climbs, revs out sooner (a 4-speed tops out below its rated speed).
  - *Overdrive* boxes add [top-gear ratio ×0.88, driveline loss 2%]: a long top gear that coasts further and pulls weakly.
- **Drivetrain**:
  - *Front-Wheel Drive* (`-1 HND, +1 PWR`, 85 lbs, C0, `FWD`)
  - *Rear-Wheel Drive* (`+2 HND, +1 PWR`, 140 lbs, C1, `RWD`)
  - *Full-Time AWD* (`+1 HND`, [grip loose / mud ×1.04, driveline loss 3%], 210 lbs, C2, `AWD`)
  - *4WD Transfer Case* (`-2 HND, -1 PWR, +1 WEAR ARM, +1 IMP ARM`, [low range ×1.6 in 1st, mud grip ×1.05], 270 lbs, C2, `4WD`)
  - *Selectable 4WD* (`+1 WEAR ARM, +1 IMP ARM`, [low range ×1.3 in 1st], 300 lbs, C3, `2/4WD` mid-race toggle)
  - An engaged part-time 4WD centre binds on pavement while turning (scrub ×0.08); AWD has a centre differential and does not.
- **Axles** (one part for both axles): *Independent Axles* (`+4 HND, -2 LIFT`, 230 lbs, C1), *Straight Axles* (`+2 LIFT, +2 WEAR ARM`, 520 lbs, C1), *Heavy Straight Axles* (`-2 HND, +2 LIFT, +4 WEAR ARM, +2 IMP ARM`, 900 lbs, C2)
- **Tires**: every tire is one diameter and one tread, 16 in all (`public/src/parts/tires/_tire-catalog.js`). No tire adds Power or Torque.
  - **Diameter** is physical: the same at LOW, STANDARD and HIGH, and it stays when the tires break. A bigger tire is taller gearing (more reach, less pull). It never adds grip.

    | Diameter | Weight | Handling | Lift | Final drive | Complexity | Street set |
    | --- | --- | --- | --- | --- | --- | --- |
    | 28" | 160 lbs | +2 | -1 | ×1.10 | C0 | $340 |
    | 32" | 260 lbs | 0 | +1 | ×1.00 | C1 | $520 |
    | 36" | 400 lbs | -2 | +2 | ×0.93 | C2 | $780 |
    | 40" | 560 lbs | -3 | +3 | ×0.85 | C3 | $1,050 |

  - **Tread** multiplies the ground's own grip for driving and braking; half of the difference also reaches slide recovery (`TIRE_LATERAL_SHARE`). Values are catalog values (`1.00×`). Quality scales what is above 1 (and lower rolling resistance and armor); what is below 1 is the same at every quality. A broken set keeps only its drawbacks.

    | Ground | Street | Rally | Mud/Weather | Crawler |
    | --- | --- | --- | --- | --- |
    | Dry pavement | **1.15** | 1.00 | 0.95 | 0.85 |
    | Wet pavement | 1.00 | 1.05 | **1.15** | 0.85 |
    | Dirt Track | 0.90 | **1.20** | 1.05 | 0.95 |
    | Dirt | 0.94 | **1.15** | 1.10 | 1.05 |
    | Grass, mud, water | 0.75 | 1.00 | **1.35** | 1.15 |
    | Rocks, offroad | 0.80 | 1.00 | 1.10 | **1.35** |
    | Ice | 0.85 | 0.95 | **1.25** | 0.90 |
    | Rolling resistance | 0.92 | 1.00 | 1.08 | 1.15 |
    | Armor | – | – | +1 Wear | +1 Wear, +1 Impact |
    | Price | ×1.00 | ×1.08 | ×1.13 | ×1.20 |

  - Wet pavement grip comes on top of rain's own braking and cornering penalties. On dry pavement and hard dirt the brake pads, not the tires, set the stopping distance.
  - The four older tires keep their part ids: `tires_28` is 28" Street, `tires_32` 32" Rally, `tires_36` 36" Mud/Weather, `tires_40` 40" Crawler. The rest are `tires_<diameter>_<tread>`.
  - In a Dock trade-up the four treads of a diameter share one ticket.
- **Steering**: *Rack and Pinion* (`+2 HND, -1 LIFT`, [full steering at ×0.9 speed], 40 lbs, C2), *Pitman Arm* (`+1 WEAR ARM`, [×1.1], 75 lbs, C1), *Hydraulic Assist Steering* (`+1 HND, +1 WEAR ARM, +1 IMP ARM`, [×0.8], 110 lbs, C3)
- **Suspension** (one part for the whole car): *Leaf Springs* (`+4 LIFT, -3 HND, +2 WEAR ARM, +2 IMP ARM`, [harsh ×1.21], 330 lbs, C0), *Spring & Shocks* (`+4 LIFT, +2 WEAR ARM`, 290 lbs, C1), *Coilovers* (`+4 HND, -2 LIFT`, [travel −6, harsh ×1.10], 230 lbs, C2), *Bypass Shocks* (`+2 HND, +6 LIFT, +2 WEAR ARM`, [travel +10, harsh ×0.72], 310 lbs, C3)
- **Older saves**: separate front and rear suspension and axles became these combined parts. The front one stayed installed and the rear one went to the inventory, even past the garage limit.
- **Front / Rear Brakes**: *Drum Brakes* (`-1 HND`, 60/55 lbs, C0), *Disc Brakes* (`+0.5 HND`, 42/38 lbs, C1)
- **Options (limited by chassis and chassis quality)**:
  - *Sway Bars* (`+2 HND, -2 LIFT`, [travel −4], 55 lbs, C1)
  - *Long Arms* (`-1 HND, +2 LIFT, +1 WEAR ARM`, [travel +5], 145 lbs, C2)
  - *Diff Lockers* (`-2 HND`, [grip loose ×1.10 / mud ×1.25, bind 0.12 on pavement], 115 lbs, C2)
  - *Slip Yoke Eliminator* (`+1 WEAR ARM`, 75 lbs, C3)
  - *Stinger Bumper* (`-1 HND, +2 IMP ARM`, 210 lbs, C1)
  - *Rock Sliders* (`-1 HND, +1 IMP ARM`, [underbody 0.15], 190 lbs, C1)
  - *Panel Armor* (`-1 HND, +2 IMP ARM`, 260 lbs, C1)
  - *Turbocharger* (`+3 PWR`, [low-rpm pull ×0.94 (lag), high-rpm pull ×1.06], 65 lbs, C3)
  - *Supercharger* (`+1 PWR, +3 TRQ`, [low-rpm pull ×1.05, driveline loss 3%], 115 lbs, C3)
  - *Cold Air Intake* (`+1 PWR`, 25 lbs, C0)
  - *Roll Cage* (`+2 IMP ARM`, 180 lbs, C2)
  - *Skid Plate* (`+1 WEAR ARM`, [underbody 0.35], 130 lbs, C1)
  - *Rear Wing Spoiler* (`DOWNFORCE AT SPEED`, [downforce 0.22, drag ×1.05], 30 lbs, C1, $640)
  - *Body Kit Side Skirts* (`-1 LIFT`, [downforce 0.12, drag ×0.98], 45 lbs, C1, $520)
  - *Light Bar* (`WIDE LED BEAM`, 25 lbs, C1)
  - *La Cucaracha Horn* (`LA CUCARACHA HORN`, 15 lbs, C0)
  - *Classic Exhaust* (`CLASSIC ENGINE SOUND` — replaces the engine's own sound with the original engine voice, 30 lbs, C1, $300; audio only)
  - *Snorkel* (`DEEP WATER INTAKE` — prevents underwater DNF when submerged ≥ half vehicle height, 20 lbs, C1)

### Mechanical Profiles (physics v5)
A part may carry a `mech` block alongside its stat effects. Stats are the broad strokes (Power, Torque, Handling, Lift); the profile is what the part physically does to the machine. `computeBuildStats` combines every installed part's profile into `stats.mech`, and `applyBuildToSpec` puts it on the spec as flat `mech*` numbers (so online snapshots and the replay hash carry them).

| Field | Neutral | Range | Stacks | What it does |
|---|---|---|---|---|
| `powerScale` | 1 | 0.8–1.25 | × | Peak power (sustained speed) |
| `torqueLow` / `torqueHigh` | 1 | 0.6–1.6 | × | Pull at low / high rpm (launch and hills / upper part of each gear) |
| `parasitic` | 0 | 0–0.2 | + | Share of engine output lost in the driveline |
| `engineBrake` | 1 | 0.4–2.5 | × | Engine braking off throttle |
| `shiftTime` | 1 | 0.5–2 | × | Shift (clutch-open) time |
| `finalDrive` | 1 | 0.7–1.3 | × | Every gear: above 1 is shorter (more pull, less reach) |
| `topGear` | 1 | 0.7–1.2 | × | Highest gear only (below 1 is an overdrive) |
| `lowRange` | 1 | 1–2.2 | max | 1st-gear crawl ratio |
| `gripPaved` / `gripLoose` / `gripMud` | 1 | 0.7–1.4 (mud 1.9) | × | Driveline grip (driven axles, lockers) on pavement / dirt, Dirt Track, rocks, grass / mud and water |
| `tireDry` / `tireWet` / `tireTrack` / `tireDirt` / `tireSoft` / `tireRock` / `tireIce` | 1 | 0.6–1.6 | × | Tire tread grip on dry pavement / pavement in rain / Dirt Track / Dirt / grass, mud, water / rocks, offroad / ice. Multiplies the driveline grip once (`mechGripFor`, together kept within 0.5–1.9) |
| `rollResist` | 1 | 0.7–1.5 | × | Rolling resistance |
| `bind` | 0 | 0–0.4 | + | Locked-driveline scrub when turning on pavement |
| `travel` | 0 | −12–20 | + | Suspension travel, added to the safe landing speed (wu/s) |
| `damping` | 1 | 0.5–1.6 | × | Rough-ground damage (harshness) |
| `skid` | 0 | 0–0.8 | + | Underbody protection (scrape and bottom-out damage) |
| `cda` | 1 | 0.75–1.4 | × | Drag area |
| `downforce` | 0 | 0–0.5 | + | Extra load at rated speed, in g (grows with speed²), while on the ground |
| `yawRamp` | 1 | 0.6–1.5 | × | Speed at which steering reaches full authority |

- **Quality**: the beneficial part of a deviation scales with the quality's positive multiplier; drawbacks (and tradeoff fields such as gearing and engine braking) never scale. A **broken** part keeps its drawbacks and loses its benefits, like stat effects (suspension and axles, broken at one end, keep half: half of an added value, the square root of a multiplier).
- **Stacking** is order-independent (parts are combined in part-id order) and the total is clamped to each field's range.
- **Gearing**: a build's gear table is the base 5-speed table scaled by `finalDrive` (all gears), `lowRange` (1st) and `topGear` (the box's highest gear). The Garage-relevant **geared top speed** (`spec.gearedTopSpeed`) is the highest flat-pavement speed any gear can hold; it equals the rated speed unless short gearing revs out first.
- **Garage readout**: `TOP SPEED` (garage spec card, build summaries and the race build picker) is the geared top speed, and `LAUNCH` is first-gear pull capped by what the driven tyres can put down on dry pavement (a light, powerful rear-drive car spins its tyres off the line). `tools/test-garage-readout.mjs` drives the starter and all 8 vehicle templates in every quality on flat pavement and requires the shown top speed within 2% and the launch within 5% of what the car really does (today both agree to within 0.4%).
- **Tooltips**: part descriptions in the garage, Rainforest.com and FaceSpace list the stat effects, then up to three of the part's profile effects at that quality, largest first (for example `ROCKS +28% • TALL GEARS -15% • MUD/GRASS +12%` on Standard 40" Crawler tires, after their `BEST: ROCKS` label).
- **Downforce** raises grip with speed² and pulls a grounded or drooping body down harder, so a car with a wing follows small crests at speed instead of floating off them. Once the car is airborne only gravity acts; downforce never changes a flight.
- **Sim hooks** are range-checked centrally: a non-finite number a hook returns is rejected (the previous value stays) and a value outside its legal range is clamped (`SIM_HOOK_FIELD_RANGES` in `part-hooks.js`); `hookGuard` counts both and the shipped catalog trips neither.

### Weight & Stat Scaling
- Raw stat totals are converted into physics norms (`Handling`, `Lift`, `Power`, `Torque`) via `STAT_NORM_CONFIG` with **soft caps** (physics v5): the mapping is linear over the working range (`Handling` `-2.1` to `+21.4`, `Lift` `-1.3` to `+15.9` less the chassis ride height, `Power` `-2.5` to `+14.7`, `Torque` `-2.7` to `+12.4` raw), then bends smoothly toward a ceiling of `1.15` above and a floor of `0` below, which it never reaches. There is no hard cap any more: every extra point is worth a little, with diminishing returns, at both ends. The upper bend is placed past anything an all-Low or all-Standard build can reach: it takes at least five High Handling parts, three High Lift parts on an SUV (two on a truck), three High Power parts, or a High diesel with a High supercharger for Torque. A car can carry neither that Torque nor a truck's Lift. `tools/stat-progression-audit.mjs` measures all of this. `computeBuildStats` reports each stat's raw total, effective norm and the gain from one more (and one fewer) point in `statDetails`. Displayed **1.0★–5.0★** ratings still map from the norm (`0` = 1.0★, `1.0` and above = 5.0★). The handling floors in the spec are soft too, so the least-handling builds keep about their old value and still gain from every point.
- **Mass** is the real build weight (`mass = totalWeight / 4600`; sanity bounds `0.2–5` only, never reached by a legal build), so a 2,945 lb car and a 7,900 lb truck are 0.64 and 1.72. Every force divides by it, and rolling resistance and grade scale with it, so lighter builds accelerate, climb and brake faster (Garage `LAUNCH` readout). Rated top speed falls slightly with weight through rolling resistance; aero does not depend on weight. Lighter builds also turn faster and take less **barrier-wall** impact damage, while heavier builds take **less** damage (and deal **more**) in car-to-car collisions and movable **Rock Boulder** hits, and take **more** damage when slamming into immovable walls. Dirt berms, terrain steps and hard landings do **not** scale their impact damage with weight; they scale with low Lift.
- **Cargo Mass**: Outside of races, `totalWeight` includes chassis + installed parts **plus** every part in the vehicle bed and every part/chassis in an attached trailer (a hauled chassis adds its own installed weight). When a race/tournament/contest starts, vehicle cargo, any installed trailer option, and that trailer's cargo are parked for the session (`EXTRA_PARTS` / race extras stash) and the race build runs without them; they are available again after the race or tournament ends. Starting a **Contest** or **Tournament** from a track POI also parks every cargo part in the race pool (driven car bed, attached trailer, Pit Girl Tow, and Player 2's cargo when it is in the pool) into that session's **race inventory**; spare-part swaps read those containers, and the parts return to cargo when the event ends.
- **Overweight Penalty**: If `totalWeight > maxWeight`, the suspension sags (Lift is reduced by `overweight × 0.5`) and handling and braking are reduced; the extra weight is already in the mass, so it is not counted twice. The vehicle takes continuous **Overweight Wear Damage** to Integrity while moving above **1 MPH** (mitigated by Wear Armor; no wear while sitting still).

---

## 7. Garage & Mechanic Skill Checks

The Garage features a radial part wheel around a spinning 16-angle turntable preview of the build (accessible in **View-Only** mode while paused or mid-tournament).

### Garage Bays & Space
- Garages are measured in **Bays**; players start with **1 Bay**.
- **1 Bay** holds **12 parts** of space.
- Each **chassis / build** uses **8 parts** of space, and each loose part in inventory (including parts listed on FaceSpace) uses **1 part** of space. Parts loaded as cargo do not count.
- Players cannot buy new parts or vehicles, or remove parts from a build into inventory (including **Break Down Build**), unless they have enough free garage space—with one anti-deadlock exception: if the garage is full with **only cars** (`0` loose parts in inventory), players may go **over the garage limit by 1** when removing a single part.
- Players can own at most **5 vehicles** at a time, regardless of how much garage space is available.
- For single-part (required) slots, an installed part must be removed before a new part can be installed in that slot.
- A vehicle cannot have two copies of the same part catalog id installed at once, even at different qualities (Options allow different parts, up to the chassis's option slots).
- Broken parts stay attached to the vehicle and offer two options: **Remove** (into inventory, requiring free garage space, for standard repair) or **Repair In-Place** (without removing, requiring the same number of questions as removing and installing: **2 to 8** in a row). A **FUBAR** part uses the same two options, at three times those repair questions.
- Additional **Garage Bay** upgrades can be purchased under the **Tools** tab on **Rainforest.com** starting at **$4,000** and increasing by **+$4,000** each level (`$4,000` / `$8,000` / `$12,000` / `$16,000`, up to **5 bays** max / `60` part spaces).
- **Mechanic Tools** (Ratchet Set, Mig Welder, Jack Set) are inventory-only items bought from Rainforest **Tools** (Low/Std), Ace's Hardware (Low/Std at **1.25×**), and Mark's Precision Parts (High). Rainforest prices are quality-priced (`baseCost` `$270` → Low **`$300`** / Std **`$500`** / High **`$850`**). They occupy **1** garage space each, show as display-only icons in free space below the Garage **BAYS** card (not selectable/inspectable), cannot be installed on a vehicle, and can be listed on FaceSpace like normal parts.

### Skill Check Rules
- **Installing**, **Removing**, or **Repairing** a part triggers a **Mechanic Skill Check** backed by QuizBank mastery questions. When the player is in a Formbar class (and the class is not using a teacher quiz override URL), each answered question is graded by QuizBank and advances that student's `task_mastery`. Teacher override URLs and out-of-class `DEFAULT_URL_PICK` questions are graded locally and do not write mastery. Each answer costs **1 career hour**. If midnight falls in the middle of an install, remove, or break-down, remaining questions still run (clock continues 12:00 AM, 1:00 AM, …); when the action succeeds or fails the day ends and the player is returned to Cedar Valley Garage with the next morning at **8:00 AM**. If a repair answer puts the clock past midnight, the repair stops there.
- **Required Correct Streak** depends on part complexity (`C0`–`C3`):
  - Install / Remove: `complexity + 1` questions (**1 to 4** in a row).
  - Repair Broken Part (in inventory): `complexity + 2` questions (**2 to 5** in a row). A FUBAR part needs **three times** that count, after tool discounts and the class complexity multiplier.
  - Repair In-Place (attached to vehicle): `2 × (complexity + 1)` questions (**2 to 8** in a row, equal to Remove + Install without the separate Repair check), no garage space required. A FUBAR part needs **three times** that count, after tool discounts and the class complexity multiplier. Upon completing the skill check, Repair In-Place rolls a quality-based **Break Chance** (**20%** Low, **15%** Standard, **10%** High); if it breaks, the part stays broken and installed, and that new break can itself become FUBAR.
- **Repair progress**: Each correct repair answer is saved on that part. Leaving the check, or being stopped at midnight, keeps the answered questions. The next repair of the same part only asks for the remaining questions. A failed repair answer resets that part's progress to zero. Success clears the progress with the repair.
- **Mechanic Tool Discounts** (no stacking; floor **1** question; applied before class complexity multiplier):
  - **Ratchet Set**: Remove actions cost **1** fewer question.
  - **Mig Welder**: Repair (inventory) and Repair In-Place actions cost **1** fewer question.
  - **Jack Set**: Install actions cost **1** fewer question.
  - If multiple copies of the same tool type are owned, only the **highest quality** copy is used (still only **-1**).
  - FaceSpace-listed tools do not apply until the listing is cancelled.
  - When a matching tool is used (including when the streak was already 1 and cannot drop further), it rolls a tool **Break Chance** by quality (**Low** `10%` / **Std** `5%` / **High** `1%`). On break the tool is **deleted** from inventory (not repairable).
  - **Break Down Build** is unaffected by mechanic tools.
- **On Failure**:
  - The action is aborted.
  - For Install/Remove, the part rolls its quality's **Break Chance** (`50%` Low / `35%` Standard / `20%` High). If it breaks during Install, it is marked **Broken** in inventory; if it breaks during Remove, it is marked **Broken** and stays attached to the vehicle until removed to inventory for repair.
  - Failed Repairs leave the part broken or FUBAR (it is not destroyed) and reset its saved repair progress.
- **Teacher Mode**: Accounts flagged as teachers automatically skip all skill checks.
- **Break Down Build**: Strips **all** installed parts off the active build back to inventory in one action, requiring a **5-question** mechanic skill check. On failure, the breakdown is aborted and **1 random intact installed part** on the rig rolls its quality's Break Chance.

---

## 8. Economy & Marketplaces

### FaceSpace (Used Market)
- **Buying Used Rigs**: Offers 6 rotating used builds. Half are complete drivable rigs (`62%` of raw value); half are cheaper project rigs missing 1–3 required parts (`46%` of raw value), with a 45% chance to include 1–2 bonus optional parts. Listings refresh when the **career day changes**.
- **Selling Parts & Bare Chassis**: Spare parts (`65%` of value if intact, `30%` if broken) and bare chassis with no parts attached (`42%` of value, must keep at least 1 build) can be queued for sale. When the day changes, each queued item has a **50% chance to sell** for cash.

### Rainforest.com (New Retail)
- Sells individual parts in **Low** and **Standard** at a steep **`1.85×`** retail markup. Parts are charged immediately and **ship in 2 days**, arriving at **12:00 PM** on the delivery day (queued in career `pendingShipments`). No shop sells chassis, and builds cannot be repainted (a crated chassis keeps its color).
- **Tools Tab**: Sells **Garage Bay** upgrades (`+12` part spaces per bay), starting at **$4,000** and increasing by **+$4,000** per level (`$4,000` / `$8,000` / `$12,000` / `$16,000`) for immediate delivery, plus inventory **mechanic tools** (Ratchet Set / Mig Welder / Jack Set) in Low and Standard quality at the normal Rainforest `1.85×` markup (`baseCost` `$270` → Low **`$300`** / Std **`$500`**). High tools are **`$850`** at Mark's.

### Race Cash Payouts & Job Income
- **Job (Build Submenu)**: Players start with a job. Endless QuizBank shift earning **`$25`** per correct answer by default (`$0` on incorrect answers). In-class mastery-path answers update QuizBank `task_mastery`. Missed-answer streaks persist when leaving and reopening the Job menu. Missing **3 questions in a row** fires the player; getting hired again (**Find New Job**) requires **5 correct answers in a row** with no cash payout. A hidden correct streak (default **20** in a row, teacher-adjustable) awards a raise (**+$5** per correct by default, also teacher-adjustable). Raise levels persist between sessions while employed; getting fired resets raises. Wrong answers reset the hidden streak only.
- **Time Trial & Practice**: **`$0`** (no cash payout).
- **Online Play (Online Tournament & Online Contest)**: **`$0`** entry fee and **`$0`** payout.
- **Contests (Single Random-Map Race, Winner Takes All)**: Entry fee is paid upfront; **1st place** wins the prize (`$0` for 2nd–6th or DNF). Entry (`$50` base) and prize (`$150` base) scale by cup (`1×`/`2×`/`4×`) and class (entry: **Low** `0.60×`, **Std** `1.00×`, **High** `1.70×`; prize: **Low** `1.00×`, **Std** `1.62×`, **High** `2.04×`):
  - **Green Circle Cup**: **Low** `$30` entry / `$150` prize — **Std** `$50` entry / `$245` prize — **High** `$85` entry / `$305` prize.
  - **Blue Square Cup**: **Low** `$60` entry / `$300` prize — **Std** `$100` entry / `$485` prize — **High** `$170` entry / `$610` prize.
  - **Black Diamond Cup**: **Low** `$120` entry / `$600` prize — **Std** `$200` entry / `$970` prize — **High** `$340` entry / `$1,225` prize.
- **Offline Tournaments**: Entry fee is paid when starting; no per-round cash is awarded. Payouts are awarded only upon finishing the tournament, scaled by competition class (entry: **Low** `0.60×`, **Std** `1.00×`, **High** `1.70×`; payouts: **Low** `1.00×`, **Std** `1.62×`, **High** `2.04×`; 4th–6th finishers always receive half the entry fee back):
  - **Green Circle Cup**:
    - **Low Class**: `$150` entry — **1st:** `$1,500`, **2nd:** `$900`, **3rd:** `$500` (`$75` refund for 4th–6th).
    - **Std Class**: `$250` entry — **1st:** `$2,430`, **2nd:** `$1,460`, **3rd:** `$810` (`$125` refund for 4th–6th).
    - **High Class**: `$425` entry — **1st:** `$3,060`, **2nd:** `$1,835`, **3rd:** `$1,020` (`$213` refund for 4th–6th).
  - **Blue Square Cup**:
    - **Low Class**: `$300` entry — **1st:** `$3,000`, **2nd:** `$1,800`, **3rd:** `$1,000` (`$150` refund for 4th–6th).
    - **Std Class**: `$500` entry — **1st:** `$4,860`, **2nd:** `$2,915`, **3rd:** `$1,620` (`$250` refund for 4th–6th).
    - **High Class**: `$850` entry — **1st:** `$6,120`, **2nd:** `$3,670`, **3rd:** `$2,040` (`$425` refund for 4th–6th).
  - **Black Diamond Cup**:
    - **Low Class**: `$600` entry — **1st:** `$6,000`, **2nd:** `$3,600`, **3rd:** `$2,000` (`$300` refund for 4th–6th).
    - **Std Class**: `$1,000` entry — **1st:** `$9,720`, **2nd:** `$5,830`, **3rd:** `$3,240` (`$500` refund for 4th–6th).
    - **High Class**: `$1,700` entry — **1st:** `$12,240`, **2nd:** `$7,345`, **3rd:** `$4,080` (`$850` refund for 4th–6th).

### Ledger (Hub → Receipts)
Every cash movement is stored server-side as an itemized row in the SQLite `ledger_entries` table (no cap). The row is written in the same save as the money change. Amounts are signed: **+** is money in, **−** is money out.

| Category | Source |
|---|---|
| **WINNINGS** | Tournament payouts (including 4th–6th half-entry returns) and contest prizes |
| **SALES** | FaceSpace sales, one row per sold part or chassis |
| **PURCHASES** | Rainforest/shop parts and tools, and FaceSpace rigs |
| **ENTRY FEES** | Tournament and contest entry fees (−) and cancel refunds (+) |
| **REPAIRS** | Shop repairs |
| **JOB PAY** | Job answers. Same-day pay merges into one line with an `xN` answer count |
| **ADJUST** | Dev-console and teacher money changes |

- **Layout:**
  - Category chips run across the top. `ALL` turns every category on, or off if they are all on already.
  - The left third shows **Net Total**, **Gross In**, **Out** and a per-category breakdown for the selected categories. These are all-time totals.
  - The right two-thirds lists the newest 500 matching line items.
- **Controls:**
  - Left/right moves between chips, and A toggles one.
  - Moving **right past the last chip** (or pressing down) enters the list.
  - In the list, up/down scrolls. Up at the top, or left, returns to the chips.
  - B backs out.
- Resetting the career clears the ledger. Migration 018 backfills existing saves from the old 80-receipt `career_json` ledger.

### Calendar (Hub → Calendar)
A wall calendar opens on the current month's photo (`public/assets/ui/calendar/<month>-year-<n>.png`, one per career month). After 1 second it scrolls down to the month grid. Down, A or a click skips the wait.
- It opens on the current career month. You can view any month from **June (Year 1)** to **July (Year 2)**, the championship deadline.
- **Sun–Fri** cells list that day's 7 PM contest map for each cup, color-coded Green Circle, Blue Square and Black Diamond. The weekday picks the map index (Sun = map 1 … Fri = map 6).
- **Saturday** cells are stamped **TOURNAMENT** (enter by noon).
- Today has a red outline. Past days are faded and crossed out.
- A past day shows a **blue ribbon** if you won a contest that day, or a **gold trophy** if you won a tournament. Tournament wins from before dates were recorded (`career.tournamentWins`) have no trophy.
- A **moon-phase icon** sits beside the weather icon on every day (full through new and back). A **tree icon** beside those icons marks a day when a Rainforest.com delivery is due (noon). Past days keep their weather and delivery icons, faded with the rest of the day (`career.weatherHistory`, `career.deliveryHistory`). Days that passed before this history was recorded show only the moon.
- Weekdays carry over between months (June 1, Year 1 is a Sunday). In a month that needs six weeks, days 30 and 31 share a split cell with the day one week earlier (e.g. 24/31).
- **Controls:** Left/right, a sideways swipe or the on-screen arrows change the month, on the photo or the dates. From the dates, Up selects BACK and Up again slides up to the photo (or swipe down / wheel up). Down, A, a tap, swipe up or wheel down returns to the dates. B, Escape or BACK returns to the hub.

### Trophy Room (Hub → Trophies door)
A full-screen menu with three parts (data from `GET /api/trophy-room`):
- **Cup trophies:** one column per cup: Green Circle, Blue Square, Black Diamond and All Star (yellow star). The All Star Cup has no tournament yet, so it always shows as not won. You earn a cup's trophy by winning its tournament. The highest class you have won sets the metal: Low = **bronze**, Std = **silver**, High = **gold**. Until then it shows a faded **NOT WON YET**. Under each trophy is your tournament win count per class (LOW / STD / HIGH).
- **Stats:** contests entered and won, tournaments entered and won, and **#1 Time Trial records** (leaderboards, any map and weather, where your time is the fastest).
- **Contest wins:** every contest win, newest first, with the game date, cup, track, class and prize. The list scrolls (up/down, mouse wheel). B, Escape or BACK returns to the hub.
- The server records the counts in `career.stats` and the win history in `career.contestWins` (newest 500 kept). An entry counts when the race starts, and a failed-start refund takes it back. A contest counts as won when P1 or P2 finishes 1st. A tournament counts as won when P1 or P2 is 1st in the final standings. For saves made before stats were tracked, tournament wins are seeded from cup clears, and entries are never shown below wins.

---

## 9. Cups, Tracks & Race Rules

### Cups & Track Roster
- **Green Circle Cup** (`1.0×` cash — `$2,430` Std 1st, 6 rounds, **7 laps/round** in Tournaments / 3 laps in Time Trial): Classic rallycross circuits with balanced terrain.
- **Blue Square Cup** (`2.0×` cash — `$4,860` Std 1st, 6 rounds): 1.5× larger pro circuits featuring steep hills (`maxHeight` up to `72`), banked turns, rapid asphalt chicanes, and winding low dirt channels.
- **Black Diamond Cup** (`4.0×` cash — `$9,720` Std 1st, 6 rounds): 2× scale extreme circuits (`2048px`, endurance `3072px`, `maxHeight` up to `96`) with towering summits, heavy boulder fields, deep winding dirt channels, and long technical layouts designed for fully built high-quality endgame vehicles.

| Cup | Track | Size | Laps (TT / Tourn) | Par Time | Profile |
| --- | --- | --- | --- | --- | --- |
| Green Circle | **Canyon Rallycross** | `1024px` | 3 / 7 | `71s` | Balanced 50/50 asphalt & canyon dirt/rocks |
| Green Circle | **Apex Shortcuts** | `1024px` | 3 / 7 | `65s` | Mostly asphalt with 2 rocky dirt shortcuts |
| Green Circle | **Baja Bypass** | `1024px` | 3 / 7 | `49s` | Mostly rough dirt with 2 fast asphalt bypasses |
| Green Circle | **Switchback Gorge** | `1024px` | 3 / 7 | `112s` | Relentless hairpins, balanced dirt & asphalt |
| Green Circle | **Velocity Flats** | `1024px` | 3 / 7 | `68s` | Long top-speed straights, balanced surfaces |
| Green Circle | **Grand Endurance** | `1536px` | 3 / 7 | `181s` | Large endurance circuit with 3 pit strips |
| Blue Square | **Razor Lakes** | `1536px` | 3 / 3 | `100s` | 1.5× asphalt straights, chicanes & steep dirt shortcuts |
| Blue Square | **Diablo Bypass** | `1536px` | 3 / 3 | `75s` | 1.5× steep winding dirt & technical asphalt bypasses |
| Blue Square | **Valley Rally** | `1536px` | 3 / 3 | `182s` | 1.5× extreme switchbacks & steep gorge climbs |
| Blue Square | **The Long Shot** | `1536px` | 3 / 3 | `183s` | 1.5× high-speed straights, chicanes & steep dirt ridges |
| Blue Square | **Hourglass Pass** | `1536px` | 3 / 3 | `146s` | 1.5× hourglass crossing: narrow center dirt pass jumped by an asphalt pit-strip ramp |
| Blue Square | **Titan Serpent** | `2304px` | 3 / 3 | `280s` | Colossal marathon with towering climbs & 3 pit strips |
| Black Diamond | **Obsidian Basin** | `2048px` | 3 / 3 | `233s` | 2× balanced multi-quadrant canyon weave, towering climbs & rocks |
| Black Diamond | **Dagger Cut** | `2048px` | 3 / 3 | `172s` | 2× sprawling asphalt loop with 3 steep, boulder-choked dirt shortcuts |
| Black Diamond | **Cinder Bypass** | `2048px` | 3 / 3 | `197s` | 2× brutal volcanic dirt spine with 3 sweeping outer asphalt bypasses |
| Black Diamond | **Fang Switchbacks** | `2048px` | 3 / 3 | `316s` | 2× relentless 14-hairpin drift labyrinth across asphalt & dirt |
| Black Diamond | **Mach Canyon** | `2048px` | 3 / 3 | `235s` | 2× stacked 5th-gear asphalt drag corridors & steep dirt ridge return |
| Black Diamond | **Abyss Marathon** | `3072px` | 3 / 3 | `412s` | Colossal 2× endurance marathon, 50/50 surfaces & 4 pit strips |

### Laps, Sectors & Scoring
- **Grid revs**: while the grid waits for GO, bots near you rev their engines, each with its own habit (quick blips, big pumps, a long hold, near-redline show-offs, or calm taps), dealt anew every race. Most hold launch revs for the last second. Sound only: it gives no start advantage.
- **Pre-race banter**: **Contest** and **Tournament** races (offline and online) hold on the grid for **3 seconds** before the 3-2-1 countdown. After the first second, a random character (Pit Girl, Gravel, Dusty, Mark or Ace) says a line over the radio. Every Tournament round gets one. Time Trials and Practice go straight to the countdown.
- **NPC dialogue**: conversations live in `public/data/dialogue/*.txt`. A file starts with `speaker:` (Pit Girl, Gravel, Dustin/Dusty, Mark, Ace, Ms. County Fair, or any other name). Blank lines or `---` split pages. The window types each letter; click, Enter, Space, or A finishes the page, then continues. A filled speaker shows that character’s full-size picture on the left behind the box. An empty speaker shows the box alone. The teacher console can preview a window with `DIALOGUE "Pit Girl","This is message part 1","This is message part 2"`, play a file with `DIALOGUE FILE pit-girl-hello`, or list files with `DIALOGUE LIST`.
- **Lead callout**: When a player starts a new lap in **1st**, Pit Girl waits for the next car to start that lap, then says **"You are about X seconds ahead"** (X is the gap rounded to a whole second, 1–10). A second line follows: 2+ seconds **"Hold them off!"**, 5+ **"You have some time."**, 8+ **"Bring it home!"** (also said on its own when the gap is over 10). The time update cuts off other radio lines and cannot be cut off itself. Losing 1st place first cancels it.
- **Anti-Cheat Sectors**: Each lap requires passing three sequential track progress checkpoints (`t >= 0.22`, `t >= 0.48`, `t >= 0.74`) before crossing the start/finish line. No branch bypasses a whole checkpoint, so a lap through any branch counts (`tools/test-branch-laps.mjs`).
- **Wrong Way**: Driving opposite the spline tangent at speed (`> 39` units/s) for **2 seconds** straight flashes a `WRONG WAY!` warning and plays a wrong-way voiceline. Shorter moments, such as turning on a bypass, do not trigger it.
- **Tournament Points**: `1st: 12`, `2nd: 9`, `3rd: 7`, `4th: 5`, `5th: 4`, `6th: 3`, `7th: 2`, `8th: 1`, `Wrecked (DNF): 0`.
- **Leaderboards & Top-5 Server Replays**: Persistent per-map top-5 boards stored in SQLite and seeded with 5 AI rival benchmarks (`0.94×` to `1.24×` par time). Every clean finish from a server-authorized race (Time Trial, Contest, Tournament round, or Public Online) posts to that track’s single shared board. The top 5 real (non-rival) server runs per track are saved as replay JSON files on server disk (`data/replays/`), with older runs pruned as faster runs displace them. Replay files record the physics protocol and rules hash they were raced under.
- **Physics versions**: every board row carries a `physics_version`. Boards, records, rival seeds and replays use only the current version (6, the rebalanced part stats); times set under older physics (version 5: the same force model with the stronger old part stats; version 4: the physics before that) are kept in the database, archived, and no longer shown or compared. Each map gets fresh rivals for the new version. Par times are the median AI Time Trial time of the 8 vehicle templates (`tools/physics-lab/matrix.mjs --seeds 1,7`), rounded to a second; re-measure them when the templates change. Boards that already have rivals keep them. Par only sets the seeded rivals' times; it never limits what a player may post. `MAP_PAR_TIMES` in `routes/api.js` and `server/leaderboard-service.mjs` and `parTime` in `track-data.js` hold the same values.
- **Rules check**: every race is stamped with a hash of the simulation rules (`SIM_COMPAT_HASH`: physics, parts catalog, AI and track code and data) and of its track. Starting, finishing or replaying a race, and joining an online lobby, is refused with `VERSION_MISMATCH` when the client, the stored race or the track no longer match the server: no payout and no damage, never re-scored under new rules. A browser running old code reloads once to pick up the new version. An unsettled race made under old rules is re-issued under the current ones when rejoined.
- **Human Finish Window & AI Fast-Forward**: In multi-racer server-authorized races, once the first human cleanly finishes, remaining humans have **60 seconds** to finish before receiving a **no-part-break DNF**. Once all humans are done or DNF, any player may click **Next** to run an instant headless server simulation for the official AI standings/points/payout while clients continue displaying the AI racing live.

---

## 10. AI Drivers

There are 8 AI drivers, two per chassis: one build **maximized** for what the chassis does best, one **minimized** to cover its weaknesses. Bots fill the 8-car grid so that each chassis appears twice, counting yours: alone, you face seven of them, and the one missing is the minimized driver of your own chassis. Each drives a real weight-legal build across all 9 required slots + options whose chassis and every installed part match the selected competition class (**Low**, **Std**, or **High** quality; a lower class has fewer option slots, so the build keeps its most important options). AI driving skill also scales by cup (**Green Circle** `1.00×`, **Blue Square** `1.05×`, **Black Diamond** `1.10×`).

| Chassis | Maximized | Minimized |
| --- | --- | --- |
| Car | **Tarmac Blitz**: pavement speed, all-wheel drive and overdrive boost, still finishes offroad | **Moab Viper**: rides the packed-dirt grooves on 32" rally tires with a skid plate; slower and duller on pavement |
| Compact | **Apex Nomad**: V8 all-wheel drive all-rounder with a snorkel | **Mesa Scout**: light rock and hill climber, crawler tires and low-range gearing |
| SUV | **Ridge Crawler**: dirt, mud and rock, mud tires, straight axle and bypass shocks | **Dune Hawk**: street-tired pavement sprinter with a skid plate and roll cage |
| Truck | **Iron Titan**: heavy diesel attacker with a stinger and armor, boosts through terrain | **Canyon Runner**: lighter V8 truck on street tires that hunts on pavement |

The same 8 builds are the shared vehicle templates (`public/data/vehicle-templates.json`). The teacher panel hands out either set of four, with the Jeep Cherokee starter, through **Load Maximized Builds** and **Load Minimized Builds**.

- **Personalities**: each bot drives to its chassis class, with a small individual variation (at most ±6%) so two bots of one class are not identical. **Trucks** spend Integrity freely, take more route risk, keep a smaller boost reserve and go looking for contact; **SUVs** are similar but milder and only rarely ram; **rally compacts** drift more, leave other cars room and move aside for faster cars; **street cars** guard their Integrity, avoid risky routes, lean hardest toward packed-dirt grooves and boost away from a truck or SUV closing behind. None of this changes the car: it only changes how the bot prices wear, danger and other cars.
- **Ramming**: a truck or SUV may go for a rival (player or bot) ahead or alongside when the hit is worth it: the rival's contact damage and the shove off its line, against the rammer's own damage and lost speed (the same contact rule the physics applies, so a heavy, armoured truck gains most from hitting a light car and nothing from hitting another truck). A shove from behind is worth nothing (it pushes the car forward). It never rams near its own Integrity floor, in the air, on water or a pit strip, before a crest it must lift for, at a fork or a lapped car. After a ram it backs off, and it leaves that rival alone for `10 s`. Cedar Valley traffic never rams and never races anyone.
- **Skill and race pressure**: a better rival (higher grid tier, harder cup) corners and brakes closer to its car's limits, reacts sooner and slips less often (an occasional short lift); a weaker one leaves more margin. No rival is slowed down or sped up for being ahead of or behind you. Close racing changes how a rival spends: one within about 3 s behind any rival (you or another bot) boosts sooner and takes a little more risk while it closes the gap (not once alongside, and not when it is already badly damaged); one with a rival close behind keeps a little more Integrity in hand, but never moves over or slows for it.
- **Cup mastery**: harder cups know more ways round a corner. **Green Circle** rivals drive every corner on grip. **Blue Square** rivals also trail-brake into a turn, lift off to turn a front-drive car in, and slide the car round with Drift. **Black Diamond** rivals add the powered slide (Drift and Boost together), compare more entry speeds and decide more often. Before the turn, the rival works out how its own car would get through with each technique (its real power, brakes, tyres, weight, gearing and the ground there) and only uses one that beats plain grip after paying for the Integrity it costs. A technique that would leave the line, reach a wall, water, a boulder or a parked car, arrive too fast for what comes next, or launch off a crest is never tried. Harder cups also corner and brake closer to the limit, compare more lines across the road (shoulders included), start braking for a fork earlier, go round pit and gully sides they could stall on, and keep off the banks of deep water. Black Diamond rivals refuse the routes marked most dangerous. Cedar Valley traffic does none of this.
- **Lap checkpoints**: rivals never take a shortcut that skips a lap checkpoint, since the lap would not count.
- **Rivals and weather**: rivals plan on the ground the weather gives them: they drive straight over a frozen pool in snow instead of treating it as deep water or a gap to jump, and in a snowstorm they plan every surface as mud (pit strips still heal and still disable boost).
- **Rival boost**: a rival only boosts where a point of Integrity buys it real time. A light car with no Wear Armor burns Integrity several times faster than an armoured rig, so it needs a bigger speed gain: with a short-geared automatic, already near its top speed on pavement, it saves boost for escapes, jumps and getting unstuck, while an overdrive gearbox leaves room to boost there too. SUVs and trucks boost nearly everywhere. A rival dumps boost before a Pit Strip only when it is going to drive through that pit.
- **Rival help by cup**: Blue Square and Black Diamond rivals get help a player does not. It is the same for every class, fixed for the race, and never depends on where you are. Green Circle rivals and Cedar Valley traffic get none, and nobody gets more power or armor.

| Cup | Integrity cost of Boost | Integrity cost of Drift | Steering |
| --- | --- | --- | --- |
| Green Circle | ×1 | ×1 | ×1 |
| Blue Square | ×0.5 | ×0.5 | ×1.1 |
| Black Diamond | ×0.25 | ×0.25 | ×1.2 |

  Together with the better driving, a Blue Square rival needs about 10% less time and a Black Diamond rival about 19% less time than a Green Circle rival in the same car. Since boost is cheap for them, a point of Integrity buys them more, so they price ground damage at 2 times (Blue) and 3 times (Black) what a Green rival does.
- **Shared predictions**: apart from that table, bots drive the same physics as players. Every judgement they make comes from the rules the car will actually obey (`public/src/sim/route-model.js`, the terrain footprint, the damage model and the flight predictor), so there are no fixed per-class or per-terrain preferences: a route suits a build only because that build is faster or less damaged on it.
- **Build-Aware Route Planning**: At track forks (rocky dirt shortcuts or smooth asphalt bypasses), each AI prices both routes along three lines across the road: the speed its build can hold on each surface and grade (from its real power, gearing, grip and mass, including where it would stall), corner speed from its effective handling on that surface, geometry and abrasion damage, landing damage from drops, and expected **boulder** hits on Rocks (live boulder positions, the same impact rule as the physics), plus pit-strip healing and how much Integrity it can spare. Boulders are priced as an expectation, since no bot can pick a clean line through a field: each boulder in the road corridor is met with the chance that the bot's path crosses it, passed at the speed below, and hit at the rate measured for these bots (36% of boulders passed within 6 units). Expected Integrity loss costs `0.04 s` a point (`×1.25` below 75, `×1.85` below 55): Integrity a route does not cost gets spent on boost, and boost buys about `0.037 s` per point. A route that would leave the car under 18 Integrity is avoided outright, and so is an optional route with a climb the build cannot make under power while the main road has none (a stall on a narrow branch rolls the car back off the road). The cheaper route wins. The bot may take any of five lines across the road at each station and change between them (sideways movement costs distance and turning; a step between lines that a mound flank or ledge would stop counts as a stall), so a groove through mounds is priced as the groove, not as the centreline. Corner speed comes from the same formula the bot drives with, and the speeds along the chosen line are limited by what the build can accelerate to between stations and brake from before the next one (its real drive force, resistance and brakes), so a twisty, crested road is not priced as if the car reached every station's best speed. A route along an exposed, narrow ridge (ground falling away on both sides, under 16 units of half-width) is treated as impassable: no build holds such a crest at racing speed. Once on a branch, the bot re-prices the rest of it from where it is, and only abandons it when the main road is clearly faster.
- **Boulder caution**: when a boulder lies on the line the bot is actually travelling, it brakes to arrive no faster than the speed at which an expected hit fits its damage budget (the same budget as crest lift-off; never below `45` units/s, where steering is near full authority and a hit costs about half). A healthy car takes light boulders at pace; heavy boulders or low Integrity slow it down. No boost while braking for one.
- **Groove following**: on Canyon Dirt and Dirt Track a bot also considers the lowest smooth line ahead (the groove between mounds) as a lane, and checks that it can reach a lane without meeting a face it would stop on.
- **Lift-off before crests**: a bot looks ahead along its line (main track or branch) for crests and drops that would throw it into a damaging landing, works out the fastest safe launch speed with the flight predictor, and lifts off (braking only if coasting is too late) just in time to arrive at that speed. It accepts a small hit while healthy and treads more carefully as Integrity falls. Whether the car leaves the ground at all is judged with its own downforce, exactly as the physics applies it: a car with a Rear Wing Spoiler or Side Skirts stays planted over crests that would float a bare car (a spoiler raises the speed a street car holds over a hump by about 9–19%), so it lifts later or not at all. A flight that would come down on a wall or out of bounds is never affordable. Designed jumps that need launch speed are left to the jump logic.
- **Braking points**: a bot brakes for corners, boulders and faces from what its own car can do at that speed: its brakes, tyre grip on that surface (its own tread, wet pavement in rain; raised by downforce at speed), engine braking, rolling and aero drag, plus gravity along the road to the corner. Downhill it starts braking earlier, uphill later; a winged car's extra grip shortens its stops at speed.
- **Stalls and run-ups**: a bot that is still gaining speed is never treated as stuck. Stalled on the same climb twice (mud, a steep pitch), it backs straight down farther each time and takes a run-up instead of revving against the hill.
- **Faces, walls and obstacles**: before steering at its aim point, a grounded bot checks whether the straight line there runs into a face it cannot climb (the same face test the physics uses, from its own Lift). If so it aims at a nearer clear, drivable point on the same line, so it follows a hairpin instead of cutting across the bank. It brakes before a face it is heading into fast enough to take flank damage, aiming to meet it below the damage speed. Pinned on a wall or obstacle, it reverses turning toward the open side (or toward its aim), then drives forward on the opposite lock, a three-point turn that grows longer on each repeat. Lanes that fold back across a hairpin are not chosen.
- **Crest arrival speed**: the crest planner follows the speed the car would actually carry along the line, under throttle and coasting, including the grade, from where the car is to the lane it is heading for, and judges contact along the car's length. It lifts only when coasting would still arrive within `4` units/s of the safe launch speed, and brakes only when coasting would arrive more than `4` units/s too fast.
- **Lookahead Lane & Overtake Optimization**: Evaluates candidate lateral lanes ahead using both the surface map and heightmap to avoid walls, grass, rocks, and unclimbable slopes, actively target Boost Pads, hug corner apexes/banking, cleanly pass nearby rivals, and proactively line up for available Pit Strips with priority scaling continuously by missing Integrity (including favoring main-track routes over shortcuts when low on Integrity).
- **High-Pace Cornering, Drift-Boosting & Smart Boosting**: AI carries higher entry speeds into corners using drift carving and true braking zones, and aggressively uses turbo boost on straights, approaching Pit Strips, when chasing a rival close ahead, and during final-lap sprints while keeping a safety buffer in close traffic and on rough offroad terrain. Above Green Circle the cornering itself is chosen as described under **Cup mastery**. Non-FWD bots also utilize simultaneous **drift-boosting** (`1.65×` power / `1.10×` corner cap) when off the brake, aligned around the curve, and clear of walls—budgeting combined manual-boost + weight-scaled drift wear (mitigated by Wear Armor), preserving integrity for upcoming jumps and straightaway boosts, and scaling aggressiveness across cup difficulty and bot skill tiers. Bots never boost mid-air or while on Pit Strips, and leaders stay on pace (only lightly easing if more than `0.55` laps ahead).
- **General Ramp & Jump Awareness**: `Track` automatically detects ramps, wall-crossing jumps, and intersecting underpasses from surface and heightmap geometry. Bots boost while heading toward jumps, steer off Pit Strips during jump approaches so boost is not blocked, and detect missed jumps to recover and go around again (following intersecting underpasses or backing up for a run-up).

---

## 11. Modular Vehicle Parts Plugin Architecture & Garage Studio

Full Send's vehicle parts are implemented as self-contained, auto-discovered ES modules under `public/src/parts/<category>/<part_id>.js`. Adding a new part requires only dropping a module file into the matching category folder (or creating it in Garage Studio) — no registry edits, switch statements, or core engine changes are needed.

### Directory Layout & Auto-Discovery
- **Categories**: `suspension/`, `axles/`, `brakes/`, `steering/`, `engines/`, `tires/`, `transmissions/`, `drivetrains/`, `options/`.
- **Node.js Discovery** (`public/src/parts-registry.js`): Walks `public/src/parts/**/*.js` directly on disk, verifies real paths remain inside the trusted `parts/` root, sorts lexicographically, and imports each module.
- **Browser Discovery**: Express serves `GET /parts-manifest.json` (`app.js`, `tools/balance-sim/server.mjs`, `tools/garage-studio/server.mjs`); the client validates each relative path against `/^parts\/[a-z0-9_-]+\/[a-z0-9_]+\.js$/` and dynamically imports all modules in parallel.
- **Startup Validation**: Every module is validated for unique `id` (matching filename stem), valid `slot`, non-negative `baseCost`/`weight`, integer `complexity` (`0..3`), finite `effects`, and valid hook domain/name declarations.

### Part Module Interface (`PartDefinition`)
Ordinary stat-based parts only need metadata and `effects`:
- `id` (string, required): Unique identifier matching filename (`<id>.js`) and persisted player saves.
- `slot` (string, required): Slot key (`suspension`, `axles`, `frontBrakes`, `rearBrakes`, `steering`, `engine`, `tires`, `transmission`, `drivetrain`, `options`, or inventory-only `tool`).
- `category` (string, required): Category subdirectory name (`tools` for mechanic tools).
- `required` (boolean, required): `true` for required slots, `false` for `options` / `tool`.
- `name` (string, required): Display name.
- `baseCost` (number, required): Base retail benchmark before quality & Rainforest multipliers.
- `weight` (number, required): Weight in lbs.
- `complexity` (integer `0..3`, required): Skill check complexity tier.
- `effects` (object, optional): `{ handling, lift, power, torque, wearArmor, impactArmor }` (forbidden on `tool` parts).
- `intrinsic` (`true` or string[], optional): drawbacks that are the physical cost of the part and do not change with quality. `true` covers every negative effect; a list names the stats, and may include a physical benefit, which is then fixed too and survives breakage (tires).
- `mech` (object of numbers, optional): the part's mechanical profile (see **Mechanical Profiles**). Unknown fields, non-finite numbers and values outside a field's range are rejected at load.
- `meta` (object, optional): Slot metadata such as `{ transmissionMode, maxGears }`, `{ drivetrainMode }`, `{ tireDiameter, tireTread }` (both required on tires), or tool `{ toolAction: 'remove'|'repair'|'install' }`.
- `featureLabels` (string[], optional): Extra UI summary badges shown in Garage & Marketplaces.
- `capabilities` (object, optional): Declarative flags synced in online snapshots and queryable via `hasRacerCapability()` / `getRacerCapability()` (e.g. `deepWaterIntake`, `ledLightBar`, `customHorn`).
- `requirements` (object, optional): `{ chassisIds?, minQuality?, incompatiblePartIds? }` checked by `checkPartRequirements()`.
- `hooks` (object, optional): Separated strictly into `hooks.sim` (authoritative deterministic) and `hooks.cosmetic` (client-only visual/audio).

### Plugin Hook System (`public/src/part-hooks.js`)
Hooks are compiled once per racer at race init and recompiled only if a part breaks mid-race (`handleIntegrityDepleted()`), ensuring broken parts automatically detach all hooks and capabilities with near-zero 60 Hz overhead.

**Authoritative Simulation Hooks (`hooks.sim`)** — Must be deterministic and isomorphic (never touch DOM, Web Audio, or `Math.random()`):
- `onComputeBuildStats(ctx, stats)` — Adjusts computed build stats in `computeBuildStats()` (e.g. disc/drum brake factors).
- `onBuildSpec(ctx, spec)` — Modifies derived vehicle spec in `applyBuildToSpec()`.
- `onRaceInit(ctx, racer)` — Initializes deterministic per-racer plugin state on `racer.partState`.
- `onPhysicsStep(ctx, racer)` — Runs at `phase: 'pre'` and `phase: 'post'` of each 60 Hz tick.
- `onPowerAndTorque(ctx, value)` — Modifies `{ enginePower, torqueFlat, gearWheel, climbWheel }`.
- `onAccelAndTopSpeed(ctx, value)` — Modifies `{ accel, maxSpd, activeGearCap }`.
- `onTractionAndHandling(ctx, value)` — Modifies `{ effHandlingFactor, effLateralGrip, frontBrakeFactor, rearBrakeFactor }`.
- `onSuspensionAndTerrain(ctx, value)` — Modifies `{ phase: 'surface', surfSpeedMult, surfAccelMult, surfDrag }` and `{ phase: 'waterSubmersion', submergedDepth, carHeight, fatalSubmersion }`.
- `onFuelConsumption(ctx, value)` — Modifies `{ boostDrainRate, fuelBurnRate }` on `phase: 'boost'` or `phase: 'cruise'`.
- `onDamageAndDurability(ctx, value)` — Modifies incoming `{ amount, reason }` on `phase: 'integrityDamage'` or `{ restoreIntegrity }` on `phase: 'partBreak'`.
- `onRaceComplete(ctx, result)` — Runs when a racer finishes or wrecks.

**Client-Only Cosmetic Hooks (`hooks.cosmetic`)** — Never executed on the authoritative server and must not mutate physics state:
- `onVisualEffect(ctx, visual)` — Customizes client rendering (e.g. `kind: 'headlightBeam'` for LED Light Bar).
- `onAudioEffect(ctx, audioEvent)` — Customizes client audio (e.g. `kind: 'horn'` for La Cucaracha Horn).

### Execution Order, Priorities & Stacking Rules
Each hook may be a plain function (default `{ priority: 0, mode: 'modify' }`) or `{ priority, mode, handler }`:
- **Deterministic Sort**: `priority` ascending (`-100..100`) → `SLOT_PRIORITY_ORDER` → ASCII `partId`.
- **Stacking Modes**:
  - `override`: Evaluated first in **descending** priority order; the highest-priority override returning a defined (`!== undefined`) value replaces the result and short-circuits.
  - `add`: Adds numeric delta(s) (scalar or matching object keys) to the running value.
  - `multiply`: Multiplies numeric factor(s) onto the running value.
  - `modify`: Receives `(ctx, currentValue, baseValue)` and returns the transformed value.

### Standalone Advanced Garage Studio (`npm run garage-studio`)
Runs a local workbench (`http://127.0.0.1:3004`, `tools/garage-studio/`) with two tabs:
- **Vehicle Templates**: Loads, edits, clones, and saves shared templates in `public/data/vehicle-templates.json` (consumed by the main game's `AI_BUILD_TEMPLATES`, teacher test builds, `tools/balance-sim`, and headless balance tests) with live star bars (with what the next stat point is still worth under the soft caps), weight budget gauge, geared top speed and launch, gearbox wheel-push bars, and active hook badges. A **Physics v5 Readout** (`public/src/build-readout.js`) shows mass, power and torque, drag area and downforce, tyre grip and cruise speed on pavement / dirt / mud, steepest climb, braking at 60 MPH and at top speed, the speed the car holds over a sharp and a long crest, and its safe landing speed; the combined part **mechanical profile** and chassis physics are listed under it. A legality card flags anything `tools/test-build-legality.mjs` would reject (missing parts, overweight, parts above the template's class, too many options for the chassis, part requirements, soft caps). Saving rejects a part placed in a slot it does not fit and reports legality warnings for the shipped groups.
- **Part Browser & Editor**: Browses all auto-discovered part modules (with a column of each part's mechanical profile), edits metadata/stats/pricing with live economy previews, the **mechanical profile** (every field with its range, stacking rule and neutral value; validated before saving), and **intrinsic drawbacks**, creates new part modules, and atomically writes updates back to `public/src/parts/<category>/<id>.js` while preserving custom `hooks` blocks and every `meta` key it does not edit (tool actions). The LOW/HIGH quality preview applies the same rules as the game (intrinsic drawbacks and mech drawbacks do not scale).

### Balance Simulator (`npm run balance-sim`)
Runs a local visual simulator (`http://127.0.0.1:3003`, `tools/balance-sim/`) that races any templates or edited builds with the shared physics, AI and `stepWorld`. The build inspector shows the same physics v5 readout as Garage Studio (geared top speed, not the rated figure). Damage telemetry comes straight from the single damage path, by cause (boost, drift, landing, boulder, abrasion, flank, ...); wall hits are wall and face damage events; pit repair and the Integrity restored when a part breaks are counted separately. It also tracks how long the AI spent lifting off for crests. The JSON export (`full-send-balance-sim/v2`) adds the rules hash, damage by cause, soft-cap stat details, the mech profile and a physics block per car.

