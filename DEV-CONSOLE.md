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
| `WEATHER` | Rerolls the rain forecast for today and the next 7 days, using the normal rain odds, and prints the result. Today can come up the same again |
| `UNLOCK` | Clears the career soft-lock |
| `TIMESCALE N` | Sets how fast the open-world clock runs, in in-game minutes per real second (default 2; `0` pauses it). Lasts until the page reloads |
| `HELP` | Lists the commands |
| `CLEAR` | Clears the console log |
| `CLOSE` | Closes the console |

## Keys

- **`** or **Esc**: close the console
- **Enter**: run the command
- **Up / Down**: scroll through past commands

## Notes

- Commands are not case-sensitive.
- `WEATHER` affects the Calendar and any Contest, Tournament or Time Trial you start afterwards. A race or tournament already under way keeps its weather, and open-world driving is always clear.
