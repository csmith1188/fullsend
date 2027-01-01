# Teacher Dev Console

Press **`** (backtick) in-game while logged in as a teacher to open the developer console. It works in menus and while driving; the car coasts while the console is open.

Commands change **your own save only**. The server checks teacher permission for every command (`POST /api/teacher/dev`).

## Commands

| Command | What it does |
|---|---|
| `STATUS` | Shows the date, time, year, money and whether the career is soft-locked |
| `TIME 18:30` / `TIME 6pm` / `TIME 6:30am` | Sets the clock without rolling to the next day |
| `DATE 7/4 [year]` | Sets the date. Year 1 is the first career year. Dates past the July 31 deadline soft-lock the career, the same as normal play |
| `DAY [N]` / `DAY -N` | Ends N days (1–60) the normal way, so FaceSpace sales and shipments still happen. A negative N goes back up to 60 days; this only moves the date and undoes nothing. Refused if it would land before June 1, year 1 or after July 31, year 2 (use `DATE` to go past the deadline) |
| `MONEY 5000` / `MONEY +500` / `MONEY -500` | Sets or adjusts cash |
| `WEATHER` | Rerolls the forecast for today and the next 7 days, using the normal rain, snow, storm, and fog odds, and prints the result. Today can come up the same again |
| `WEATHER STORM` / `WEATHER RAIN` / `WEATHER SNOW` / `WEATHER SNOWSTORM` / `WEATHER FOG` / `WEATHER HELL` / `WEATHER CLEAR` | Sets today's weather and applies it immediately to the current drive, including Cedar Valley, Practice, and a local Contest, Tournament, or Time Trial already under way |
| `UNLOCK` | Clears the career soft-lock |
| `TIMESCALE N` | Sets how fast the open-world clock runs, in in-game minutes per real second (default 2; `0` pauses it). Lasts until the page reloads |
| `PRACTICE <map> [weather]` | Starts Practice on that map with your active build. Weather is `clear`, `rain`, `storm`, `snow`, `snowstorm`, `fog`, `night` or `hell`; without it, the weather on screen is kept. `PRACTICE LIST` prints every map |
| `TIMETRIAL <map>` / `TT <map>` | Starts a Time Trial on that map |
| `CONTEST <map> [LOW\|STD\|HIGH]` | Starts a Contest on that map, on any day and at any time. The class is STD if you leave it out |
| `CONTEST <cup> [LOW\|STD\|HIGH]` | The same, on that cup's map for today (the cup's first map on a Saturday) |
| `TOURNAMENT <cup> [LOW\|STD\|HIGH]` | Starts a cup Tournament, on any day and at any time. `TOURNAMENT LIST` prints the cups |
| `PROVING [sector]` | Opens the Proving Ground physics test map as a Practice session with your active build. With a sector (`P05.climb5-30`) or fixture (`J03`) it puts the car at that test's start. `PROVING LIST` lists them. Refused during any other race |
| `PGRESET` | Puts the car back at the start of the current Proving Ground sector |
| `PGOVERLAY` | Shows or hides the physics readout on the Proving Ground: speed, gear, contact, grade, cross slope, slip, integrity and the last damage event |
| `ENDLESS [chunkId] [seed]` | Starts endless chunk driving as Practice, on a new road each time. A seed (shown in the overlay) repeats a road. `ENDLESS LIST` prints starter ids (`straight`, `technical`, `corner`). A chunk id forces the start tile. Refused during a scored race |
| `ENDLESSOVERLAY` | Shows or hides the endless chunk overlay: seed, ids, rotations, sockets, resident count, chunks placed and unloaded, generate/load times, atlas uploads |
| `BOT` | Adds one AI racer while driving. With no template it picks a random STANDARD vehicle template. `BOT LIST` prints every template id |
| `BOT ai_crimson` / `BOT iron titan` | Adds that template. Ids, unique prefixes, and display names all work (`BOT canyon runner`) |
| `HELP` | Lists the commands |
| `CVAR HELP` | Lists every editable physics tuning name, its current value, and the shipped default |
| `CVAR <name>` | Prints the current value. Nested names use a group plus a key, for example `CVAR abrasion smoothDirt` |
| `CVAR <name> <value>` | Sets the value for this page session. Examples: `CVAR lateralSlopeForceCap 0.75`, `CVAR abrasion smoothDirt 0.4` |
| `CVAR RESET` | Restores the shipped defaults |
| `CLEAR` | Clears the console log |
| `CLOSE` | Closes the console |

## Keys

- **`** or **Esc**: close the console
- **Enter**: run the command
- **Up / Down**: scroll through past commands

## Notes

- Commands are not case-sensitive.
- Map and cup names can be ids or display names, and part of a name is enough when only one matches: `PRACTICE DAGGER`, `TT LONG SHOT`, `CONTEST MACH CANYON HIGH`, `TOURNAMENT BLUE LOW`.
- `TIMETRIAL`, `CONTEST` and `TOURNAMENT` start the real event with your active build (and Player 2's, in split screen). Entry fees, prizes, damage, trophies and records all count, and the clock moves as it does after a normal start. Only the day and time limits are skipped; a soft-locked career still needs `UNLOCK` for Contests and Tournaments.
- The four event commands work from menus and from Practice. They are refused during any other race, between Tournament rounds, and while you are out in Cedar Valley.
- The Proving Ground is a Practice session: nothing is saved, paid or ranked, and every Time Trial, tournament, contest, online and leaderboard route rejects the map. It is not listed in the Practice menu.
- `WEATHER` updates the Calendar, Cedar Valley, and the drive already on screen. A local Contest, Tournament, Time Trial, or Practice already under way switches with it. Online races stay Clear. `DATE` and `DAY` also refresh Cedar Valley and career drives to the new day's forecast.
- `BOT` works while driving locally (Practice, Cedar Valley, Time Trial, Contest, Tournament). It is refused online. Extra bots are session-only and are not part of a scored field.
- `CVAR` is session-only and teacher-only. A change takes effect on the next physics or AI read. Route bakes stay at the shipped defaults. Online rooms keep the shipped values so the client and server stay in sync. Editable names include abrasion (`smoothDirt`, `roughDirt`, `dirtTrack`, `grass`, `mud`, `rocks`, `offroad`), `dirt.smoothSpeed`, `lateralSlopeForceCap`, climb (`gripStart`, `gripFull`, `tractionMin`, `dirt`, `rocks`, `offroad`, `mud`), terrain deadbands (`roughnessDeadband`, `kinkDeadband`, `compressionDeadband`, `supportTolerance`, `contactFollow`, `contactSmooth`) and groove blend thresholds (`camberSmooth`, `camberRough`, `residualSmooth`, `residualRough`).
