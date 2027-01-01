// Cedar Valley Gazette phrase lists. Text only: gazette.js picks and fills them.
//
// Tokens (gazette.js `fillPhrase` upper-cases the first letter of any token that starts a sentence):
//   {P} player, full billing. The first mention in a story.   {p} player, short billing. Later mentions.
//   {w} race winner   {a} {b} other drivers, {ra} {rb} their places   {d} a driver who did not finish
//   {map} track   {day} weekday   {cup} cup   {place} player's place   {time} record time   {n} round number
//
// Rules for new lines:
//   - Name the person in every sentence. No he, she, they or "the driver" on its own.
//   - Everybody on the grid is from Cedar Valley, so never use the town to tell the player apart.
//     The player is the one from the garage.
//   - "The garage car" is always the player's car.

/** How the paper refers to the player: `full` once per story, then `short`. Keep them lower case. */
export const PLAYER_BILLINGS = Object.freeze([
  { full: 'the new driver from Cedar Valley Garage', short: 'the new driver' },
  { full: 'the driver from Cedar Valley Garage', short: 'the garage driver' },
  { full: 'the rookie from Cedar Valley Garage', short: 'the garage rookie' },
  { full: 'the new racer at Cedar Valley Garage', short: 'the garage racer' },
  { full: 'the new face at Cedar Valley Garage', short: 'the garage newcomer' },
  { full: 'the rig builder from Cedar Valley Garage', short: 'the garage builder' },
  { full: 'the young hopeful from Cedar Valley Garage', short: 'the garage hopeful' },
]);

/** Another driver won a contest. Opens the story, so the winner comes first. */
export const CONTEST_RESULT = [
  '{w} won the {cup} contest at {map} on {day}.',
  '{day}\'s {cup} contest at {map} went to {w}.',
  '{w} took {map} on {day}, and the {cup} prize money with it.',
  'On {day}, {w} was first home at {map}.',
  '{w} left {map} with {day}\'s win.',
  'Nobody caught {w} at {map} on {day}.',
  '{day} night at {map} belonged to {w}.',
  'The {cup} crowd came out to {map} on {day} and watched {w} win.',
  '{w} had the answer at {map} on {day}.',
  'The {day} flag at {map} fell for {w}.',
];

/** Another driver won a tournament round. */
export const ROUND_RESULT = [
  '{w} won round {n} at {map}.',
  'Round {n} at {map} went to {w}.',
  'In round {n}, {w} was first home at {map}.',
  '{w} took round {n} and the points at {map}.',
  'Nobody caught {w} in round {n} at {map}.',
  'Round {n} sent the field to {map}, where {w} won.',
  '{map} hosted round {n}. {w} won it.',
  'The round {n} flag at {map} fell for {w}.',
];

/** What the player did, when another driver won. */
export const PLAYER_RESULT = {
  front: [
    '{P} finished {place}, close enough to be counted.',
    '{P} came home {place}.',
    '{place} place went to {P}.',
    '{P} kept the leaders honest and took {place}.',
    '{P} drove to {place}, a result worth pinning up.',
    'Not far behind the winner, {P} crossed {place}.',
    '{P} stayed in the front half and finished {place}.',
  ],
  back: [
    '{P} finished {place}.',
    '{P} crossed the line {place} and saw the whole distance.',
    'Further back, {P} came home {place}.',
    '{P} had a long night and finished {place}.',
    '{P} was {place} at the flag.',
    'The sheet has {P} in {place}.',
  ],
  dnf: [
    '{P} did not finish.',
    '{P} never saw the flag.',
    'The race ended early for {P}.',
    '{P} is on the sheet without a finishing place.',
    'The track kept the garage car. {P} did not reach the finish.',
  ],
  quitClean: [
    '{P} quit with the garage car undamaged and running, and people noticed.',
    '{P} pulled out of the race. Nothing was wrong with the garage car.',
    '{P} drove a healthy car off the track and went home.',
    'The garage car had not a scratch on it when {P} gave up the race.',
    '{P} withdrew in a sound car. The grandstand had questions.',
  ],
  quitHurt: [
    '{P} quit in a damaged car that could still race.',
    '{P} called it a night. The garage car was hurt, but it was still running.',
    '{P} gave up the race with a bent car and laps to go.',
    'The garage car was battered but moving when {P} retired it.',
    '{P} chose the trailer over the finish. The garage car still had some fight in it.',
  ],
  quitDead: [
    '{P} retired after the garage car died. Nobody blamed the call.',
    'The garage car was dead when {P} gave up the race.',
    '{P} had no car left to race and withdrew.',
    'With the garage car dead on the track, {P} was done for the night.',
  ],
  deadFinish: [
    '{P} crossed the line {place} in a dead car.',
    'The garage car died, and {P} still got it over the line in {place}.',
    '{P} finished {place} with a car that should have been on a tow hook.',
    'The garage car quit before {P} did. Dead or not, it was scored {place}.',
  ],
};

/** The player won. Opens the story. */
export const PLAYER_WIN = [
  '{P} won at {map} on {day}.',
  '{day}\'s race at {map} went to {P}.',
  '{P} was first home at {map} on {day}.',
  'The {day} flag at {map} fell for {P}.',
  '{P} beat the whole {cup} field at {map} on {day}.',
  '{day} night at {map} belonged to {P}.',
  'On {day}, {P} took {map} and the {cup} prize.',
];

export const PLAYER_ROUND_WIN = [
  '{P} won round {n} at {map}.',
  'Round {n} at {map} went to {P}.',
  'In round {n}, {P} was first home at {map}.',
  '{P} took round {n} and the top points at {map}.',
  'The round {n} flag at {map} fell for {P}.',
];

/** Added to a win in a dead car. */
export const DEAD_WIN = [
  'The garage car was dead when it got there. It was still first.',
  'The garage car died on the way and won regardless.',
  'It should have been a tow. The garage car crossed the line dead, and ahead of everyone.',
  'The garage car had nothing left at the flag, and nobody had passed it.',
];

/** The garage car's condition at a live finish. */
export const CONDITION = {
  whole: [
    'The garage car came back without a mark.',
    'The garage car was whole at the flag.',
    'Nothing on the garage car needed fixing.',
    'The garage car looked ready to go again.',
  ],
  damaged: [
    'The garage car came back damaged.',
    'The garage car will need some work.',
    'The garage car wore the race on its panels.',
    'The garage car finished rougher than it started.',
  ],
};

/** The player's car went DEAD, was repaired on a pit strip, and finished. */
export const PIT_REVIVAL = [
  'The garage car had gone dead during the race. {p} got it to a pit strip, had it repaired there, and raced on to the finish.',
  'That finish came after a breakdown. {p} nursed a dead car onto the pit strip, brought it back to life, and saw the race out.',
  'The garage car died mid-race, and the pit strip revived it. {p} would not take the tow.',
  'Spectators had written the garage car off as dead. {p} fixed it on the pit strip and finished.',
  'For a while the garage car was dead. One stop on the pit strip later, {p} was racing again.',
  'The pit strip earned its keep: {p} rolled in with a dead car and drove out to finish the race.',
];

/** The player set the fastest time ever at the track, during a contest or tournament round. */
export const RACE_RECORD = [
  '{p} also set the {map} record: {time}.',
  'The clock read {time}, a new {map} record for {p}.',
  'No one has ever been quicker at {map}. {p} set the record at {time}.',
  'The {map} record book has a new top line: {time}, by {p}.',
  'The old {map} record is gone. {p} ran {time}.',
];

/** The same, set in a time trial or an open online race. Its own story. */
export const TRIAL_RECORD = [
  'The record at {map} fell on {day}. {P} ran {time}, faster than anyone before.',
  '{P} set a new {map} record on {day}. The time was {time}.',
  '{map} has a new fastest time: {time}, set on {day} by {P}.',
  'Cedar Valley\'s timekeepers checked it twice. {P} ran {map} in {time} on {day}, a new record.',
  'Every driver in the valley now has {time} to chase at {map}. {P} set the record on {day}.',
];

/** Real places of two other drivers. */
export const FIELD_PAIR = [
  '{a} finished {ra} and {b} finished {rb}.',
  '{a} brought home {ra} place, with {b} in {rb}.',
  'The sheet shows {a} in {ra} and {b} in {rb}.',
  '{a} took {ra}. {b} took {rb}.',
  '{a} was {ra} at the flag, and {b} was {rb}.',
  'There was also {ra} for {a} and {rb} for {b}.',
];
export const FIELD_ONE = [
  '{a} finished {ra}.',
  '{a} was {ra} at the flag.',
  'The sheet shows {a} in {ra}.',
];
export const FIELD_OUT = [
  '{d} did not finish.',
  '{d} was out before the flag.',
  'It ended early for {d}.',
  '{d} went home on a hook.',
];

/** Contests the player did not enter. */
export const FILLER = [
  '{w} won the {cup} contest at {map} on {day}. {a} was second and {b} third.',
  '{day} at {map} came down to {w} and {a}. {w} got the win, and {b} picked up third.',
  '{a} led early at {map} on {day}, but {w} led at the end. {b} finished third.',
  'On {day}, {w} beat {a} to the line at {map}. {b} was the best of the rest.',
  '{w} made {day} night at {map} look easy. {a} and {b} can say otherwise.',
  '{b} set the pace at {map} on {day} until {w} and {a} went by. {w} won.',
  '{w} held off {a} for the whole last lap at {map} on {day}. {b} watched it all from third.',
  'The {day} crowd at {map} got a fight between {a} and {b} for second. {w} was already home.',
  '{w} took the {cup} money at {map} on {day}. {a} promised a rematch, and {b} wants in on it.',
];

/** A tournament round run after the player quit. */
export const ROUND_WITHOUT_PLAYER = [
  '{P} had already left the tournament.',
  'The grid had a gap where {P} should have been.',
  '{P} was not on the grid after the earlier withdrawal.',
  'The remaining field raced on without {P}.',
  'The garage car was gone by then, and {P} with it.',
];

/** Town news about the other racers. Never a race result, never the player. {w} and {a} are two drivers. */
export const AROUND_TOWN = [
  '{w} spent an evening at the Inn explaining the perfect corner with two salt shakers and a napkin.',
  '{w} and {a} were seen sharing a table at the Inn. Neither would say who paid.',
  '{w} is looking for the owner of a hubcap found in the garden. {a} says to keep it.',
  'Neighbors report that {w} now warms up the engine after breakfast, not before. The Gazette thanks {w}.',
  '{w} gave the school a tour of the workshop. Two children now want to race, and one wants to weld.',
  '{a} beat {w} at checkers on the Inn porch. A rematch is planned.',
  'Somebody left a pie on the hood of {w}\'s car. {a} denies everything.',
  '{w} helped pull a hay wagon out of the ditch by the main road, and would like the rope back.',
  'Every racer on the sheet gets mail in Cedar Valley. This week {w} and {a} got each other\'s.',
  '{w} says the new tires are worth it. {a} says {w} said that about the last set.',
  '{a} has repainted the workshop door. {w} calls the color "brave".',
  '{w} waved at everyone on the main road on Wednesday. {a} waved back with a wrench.',
];

/** Tournament opening paragraph. {w} is the champion, {m} the rounds held. */
export const CUP_CHAMPION = [
  '{w} is the {cup} champion after {m} on Saturday.',
  'The {cup} cup belongs to {w} after {m} on Saturday.',
  'Saturday\'s {cup} tournament ran {m}, and {w} came out on top of the table.',
  'After {m}, {w} took home the {cup} trophy on Saturday.',
  '{w} had the most points when Saturday\'s {cup} tournament closed after {m}.',
];
export const CUP_PLAYER_CHAMPION = [
  '{P} is the {cup} champion after {m} on Saturday.',
  'The {cup} cup belongs to {P} after {m} on Saturday.',
  'Saturday\'s {cup} tournament ran {m}, and {P} came out on top of the table.',
  'After {m}, {P} took home the {cup} trophy on Saturday.',
];

/** Headlines, upper case. {H} is the player's short billing, {W} another driver, {MAP} the track. */
export const HEADLINES = {
  deadWin: ['DEAD CAR, FIRST PLACE: {H} TAKES {MAP}', '{H} WINS {MAP} IN A DEAD CAR'],
  revivedWin: ['FROM DEAD CAR TO FIRST: {H} TAKES {MAP}', '{H} REVIVES DEAD CAR, WINS {MAP}'],
  record: ['{H} SETS {MAP} RECORD', 'NEW {MAP} RECORD FOR {H}', '{MAP} RECORD FALLS TO {H}'],
  revived: ['{H} REVIVES DEAD CAR AT {MAP}', 'BACK FROM THE DEAD: {H} FINISHES {MAP}'],
  deadFinish: ['{H} FINISHES {MAP} IN A DEAD CAR', 'DEAD CAR STILL FINISHES {MAP} FOR {H}'],
  win: ['{H} WINS {MAP}', '{MAP} GOES TO {H}', '{H} BEATS THE FIELD AT {MAP}'],
  quitClean: ['{W} TAKES {MAP}; {H} WALKS OFF', '{W} WINS {MAP} AS {H} QUITS'],
  other: ['{W} TAKES {MAP}', '{MAP} GOES TO {W}', '{W} WINS {MAP}', '{W} ON TOP AT {MAP}'],
  multi: ['BIG WEEK FOR {W}: {N} WINS', '{W} WINS {N} THIS WEEK'],
  champion: ['{W} WINS {CUP} CUP', '{CUP} CUP GOES TO {W}', '{W} IS {CUP} CHAMPION'],
  playerChampion: ['{H} WINS {CUP} CUP', '{CUP} CUP GOES TO {H}', '{H} IS {CUP} CHAMPION'],
};
