When the player goes under 0 integrity, instead of immediately wrecking, a random part breaks and the player regains 25 integrity. This repeats until they have no more parts to break and they officially wreck, or they forfeit. AI will always forfeit 3 seconds after they lose power/torque output or steering.

- engine: no power / torque output. no engine sound or rpm
- transmission: automatics, no power / torque. manuals only lose one gear at random
- steering: steering is stuck at the position it was in when it broke
- front / rear axle: if it is a driven axle, it changes the drive behavior. Negates all wear armor
    - Front Axle:
        - FWD: no power/torque output
        - AWD/4WD: becomes 2WD
    - Rear Axle:
        - RWD: no power/torque
        - AWD/4WD: becomes FWD
- Drive train: no power / torque output
- front brakes: no braking
- rear brakes: no drifting
- tires: pick a side at random. the car drags to that side.
- suspension: negates all lift and lift armor

Players can enter Practice without required parts. random break effects are rerolled at start. Parts broken during practice are restore on exit or disconnect.

in addition, a broken part loses all benefits, keeps all negatives, and keeps its weight.

display an alert telling the player what part broke.

Forfeiting the race does not restore these parts

