# Cargo
- Chassis have cargo space: Car = 1, Compact = 2, SUV = 3, Truck = 4
- Trailers are option part that add 4, 8, and 12 (small, medium, large trailers) when installed. Only one trailer per chassis.
- Trailer vehicle shown behind vehicle while driving (generate sprites for this). Trailer hitbox counts as player's vehicle hitbox and transfers damage to player's vehicle when colliding (not other types of damage)
- Vehicles and chassis take 8 cargo space and can only be loaded into vehicles with a trailer.
- Containers can only hold one chassis with no parts installed and can hold nothing else


# Open world map
- Main menu is actually world map. Time moves at 1 second -> 1 in-game minute
- If within 1024 x/y of the top left corner, time stops.
- If within a Point of Interest circle.
- Time does not move while in a menu (at a point of interest).
- Start the play session in the Cedar Valley Garage
- World map does not track laps, timers, wrong direction, hand braking, and boosting. Vehicles don't take damage (even yours). Out of bounds still wrecks vehicles like normal, sending the player back to Cedar Valley Garage.
- The 8 default cars from racing will lap around the main track (4 in each direction, each lateral offset by 2o units to be in "lane"), but are have the same limitations, and also will not accelerate when they are going over 40 mph.

## Light
- Takes two hours to go from Day to Night lighting and vice versa
- On June 1st, it transitions from night/day from 4AM to 6AM and Day/night from 7PM to 9PM. The morning transtion is offest 1 minute later every day and the night offset is 1 minute later every day until Dec 1, where this process reverses.
- Time trials light match the current time.
- Contests take place at 7pm and light accordingly
- Tournaments must be started at or before 12PM (this needs changed). First race starts at 1PM, and each race starts one hour later.

## Character Points of Interest

### Cedar Valley Garage
- Office
  - Calendar and events
  - Ledger: All receipts, Total spent, total entry fees, total winnings, total sales
  - Laptop: FaceSpace and Rainforest (no submenu. two buttons)
- Trophy Room
  - Trophies
  - Win Records
  - Fish Trophies
- Garage
  - Remove Teacher tag and replace with Dock button
  - Dock a list of loadable containers (Vehicles with cargo space, trailers, and crates). Inventory grid shows all items not installed to a vehicle and all chassis and vehciles. Selecting a container highlights all inventory items in contains. Selecting one removes it from the container. Selecting an unloaded item loads it on that container.
- Leave
  - Choose minivan or chassis with all required parts
  - Spawn into the main world map

### Gravel's Machine Shop
- Pay half rainforest retail price to instantly fix any part, installed or not. Reuse garage menu.

### Dusty's Yard
- Reuse Dock interface to show all uninstalled parts (no chassis), but container section is now three trade-up slots. Load a part into each slot to enable "Trade up" button. Confirmnation modal tells player that this will remove the three parts, then give one item at random of one quality higher than the lowest quality in the slots (tell them what quality their selection  makes). Three High qualities make a chassis with no installed parts. Do not show the part given until the trade up is confirmed.

### Mark's Prestige Parts
- rainforest.com no longer sells any High quality parts (remove sort buttons and combine into same category menus)
- Reuse rainforest.com menu, but show only High quality parts

### Ace's Hardware
- Reuse rainforest.com menu. Sells low and medium quality parts, instantly, but at 1.5x the normal price.

## Track Points of Interest

On arrival, pause time, show a modal. Tournament/Contest if on or before 12PM on a Tournament day, and if on or before 6PM on a contest day (show appropirate information on button), Time Trial (shows existing menu), and Leave (exit modal and resume time). Finishing/qutting a Contest or Tournament sends player back to Cedar Valley Garage with vehilce. Finishing/Quitting a TIme trial goes back to time trial menu. Backing out of the time trial menu goes back to the Track POI modal.

Each Track POI contains all the maps for one cup. 

### Cedar Valley Trails
- Contains all Green Circle Cup Tournaments, Contests, and Time Trials

### Valley Bottom Tracks
- Contains all Blue Circle Cup Tournaments, Contests, and Time Trials

### Devil's Teeth Offroad
- Contains all Black Diamond Cup Tournaments, Contests, and Time Trials
