// Menu screens for tools/test-43-mode.mjs: how to reach each one in the page, and made-up view
// data for the ones a guest without a server cannot reach. `run` executes in the browser.

/** Installed once per page load: keeps the last view model and lets a scenario override parts of it. */
export const PAGE_HELPERS = `(() => {
  const F = window.__FULL_SEND__;
  const T = window.__T = { over: null, vm: null, focus: null };
  const base = F.menuUI.render.bind(F.menuUI);
  F.menuUI.render = (vm, dt) => {
    T.vm = vm;
    F.garage.turntableAngle = 0;
    const shown = { ...vm, ...(T.over ? T.over(vm) : null) };
    if (T.focus) shown.focusId = T.focus;
    T.shown = shown;
    base(shown, 0);
  };
  T.frames = (n = 3) => new Promise((done) => {
    const step = () => (n-- > 0 ? requestAnimationFrame(step) : done());
    step();
  });
  T.reset = async () => {
    T.over = null; T.focus = null;
    if (T.vm && T.vm.settingsModal) T.vm.actions.closeSettings();
    if (T.vm && T.vm.activeConfirm) T.vm.actions.closeConfirm();
    if (T.vm && T.vm.vehicleSelectModal) T.vm.actions.closeVehicleSelect();
    await T.frames();
    if (T.vm && T.vm.practiceWeatherModal) T.vm.actions.closePracticeWeather();
    F.state.hubRoom = 'main';
    F.state.mode = 'GARAGE_HUB';
    await T.frames();
  };
})()`;

const mode = (m) => `F.state.mode = '${m}'`;
const LISTING = `(() => {
  const b = JSON.parse(JSON.stringify(vm.builds[0]));
  b.name = 'DESERT HAMMER';
  return { id: 'l1', build: b, price: 12450, chassisName: 'STREET CAR', stats: vm.garageInfo.stats };
})()`;
const ROWS = `Array.from({ length: 8 }, (_, i) => ({
  left: ['1ST','2ND','3RD','4TH','5TH','6TH','7TH','8TH'][i] + '  ' + (i === 2 ? 'TEST DRIVER (YOU)' : 'CANYON CRUSHER ' + i),
  right: i === 7 ? 'DNF (WRECKED)' : '01:2' + i + '.45 | +' + (12 - i) + ' PTS',
  rowClass: i === 2 ? 'player-row' : '', body: ['suv','truck','car'][i % 3], color: [60 + i * 20, 200 - i * 20, 120],
}))`;
const PART = (id, extra = '') => `{ uid: 'u-${id}', partId: '${id}', quality: 'HIGH' ${extra} }`;

/** name, run (page JS; F = game, T = helpers), focus ids that must exist, core = has a 4:3 layout. */
export const SCENARIOS = [
  { name: 'boot-loading', run: `T.over = () => ({ mode: 'LOADING', boot: { phase: 'assets', loaded: 40, total: 100, label: 'CANYON RALLYCROSS' } })` },
  { name: 'boot-error', run: `T.over = () => ({ mode: 'LOADING', boot: { phase: 'error', loaded: 0, total: 1, error: 'Asset manifest HTTP 500' } })`, focus: ['boot-retry-btn'] },
  { name: 'gate', run: `T.over = () => ({ mode: 'GATE', boot: { phase: 'ready' } })` },
  { name: 'gate-auth', run: `T.over = () => ({ mode: 'GATE', gateAuthOpen: true, gateAuthError: 'COULD NOT END SESSION' })`, focus: ['gate-auth-0', 'gate-auth-1', 'gate-auth-back-btn'] },
  { name: 'race-loading', run: `T.over = () => ({ mode: 'RACE_LOADING', raceLoading: { progress: 0.62, label: 'LOADING CANYON RALLYCROSS' } })` },
  { name: 'office', run: mode('GARAGE_HUB'), focus: ['hub-spot-garage', 'hub-spot-trophy', 'hub-spot-calendar', 'hub-spot-laptop', 'hub-spot-ledger', 'hub-spot-leave', 'hub-settings'] },
  { name: 'laptop', run: `F.state.hubRoom = 'laptop'`, focus: ['hub-btn-0', 'hub-btn-1', 'hub-btn-2', 'hub-back'] },
  {
    name: 'town-stop',
    run: `T.over = () => ({ mode: 'WORLD_STOP', worldStop: { name: 'BLUE SQUARE TOURNAMENT • SELECT CLASS', buttons: [
      { label: 'LOW CLASS • $1,250 ENTRY • 1ST WINS $12,500', onClick() {} }, { label: 'STANDARD CLASS • $2,500 ENTRY • 1ST WINS $25,000', onClick() {} },
      { label: 'CLOSED • OPENS AT 9 AM', disabled: true }, { label: 'BACK', variant: 'danger', onClick() {} } ] } })`,
    focus: ['stop-btn-0', 'stop-btn-3'],
  },
  { name: 'garage-stats', run: `T.vm.actions.openGarage()`, focus: ['garage-fleet-0', 'garage-back-btn', 'garage-dock-btn'] },
  {
    name: 'garage-inspector',
    run: `T.vm.actions.openGarage(); await T.frames(); T.vm.actions.selectGarageSlot('engine');
      T.over = () => ({ getSlotInventory: () => [${PART('engine_v8')}, ${PART('engine_light', ', broken: true')}], garageNotice: 'Need 3 free garage space (1 free). Sell parts or buy a Bay!' })`,
    focus: ['garage-node-engine', 'garage-node-options', 'garage-node-rearBrakes', 'garage-breakdown-btn', 'garage-insp-remove-0', 'garage-insp-inv-0', 'garage-insp-inv-1'],
  },
  {
    name: 'garage-buy-rig',
    run: `T.vm.actions.openGarage(); await T.frames(); T.over = (vm) => ({ garageViewOnly: true, garageFaceSpaceListing: ${LISTING} })`,
    focus: ['garage-buyrig-btn', 'garage-node-engine'],
  },
  {
    name: 'faceplace-buy',
    run: `T.vm.actions.openGarage(); await T.frames(); T.vm.actions.openFaceSpaceFromBuild();
      T.over = (vm) => ({ fpListings: Array.from({ length: 5 }, () => (${LISTING})), fpNotice: 'Listing sold while you were away.' })`,
    focus: ['fp-head-0', 'fp-head-1', 'fp-grid-0', 'fp-grid-4', 'fp-back-btn'],
  },
  {
    name: 'faceplace-sell',
    run: `T.vm.actions.openFaceSpaceFromBuild(); await T.frames(); T.vm.actions.setFpTab('SELL');
      T.over = (vm) => ({ bareBuilds: [vm.builds[0]], listedParts: [${PART('tires_40')}], inventory: [${PART('engine_v8')}, ${PART('opt_turbo', ', broken: true')}, ${PART('tool_jack_set')}] })`,
    focus: ['fp-grid-0', 'fp-grid-1', 'fp-grid-4'],
  },
  { name: 'rainforest', run: `T.vm.actions.openRainforestFromBuild()`, focus: ['rf-cat-0', 'rf-cat-1', 'rf-grid-0', 'rf-grid-9', 'rf-back-btn'] },
  { name: 'time-trial', run: mode('TIMETRIAL_MENU'), focus: ['tt-cup-0', 'tt-cup-2', 'tt-map-0', 'tt-map-4', 'tt-start-btn', 'tt-back-btn'] },
  { name: 'tournament', run: `${mode('TOURNAMENT_MENU')}; T.over = () => ({ money: 125000, cupClears: { 'green-circle': ['LOW', 'STANDARD', 'HIGH'] } })`, focus: ['tourn-cup-0', 'tourn-cup-2', 'tourn-class-0', 'tourn-class-2', 'tourn-start-btn', 'tourn-back-btn'] },
  { name: 'contest', run: mode('CONTEST_MENU'), focus: ['contest-cup-1', 'contest-class-1', 'contest-start-btn', 'contest-back-btn'] },
  { name: 'weather', run: `T.vm.actions.startPractice()`, focus: ['practice-weather-0', 'practice-weather-5', 'practice-weather-back-btn'] },
  {
    name: 'vehicle-select',
    run: `T.over = (vm) => ({ vehicleSelectIdx: 0, vehicleSelectModal: { badge: 'P1: SELECT VEHICLE', title: 'CONTEST • CANYON RALLYCROSS', subtitle: 'STANDARD CLASS: UP TO STANDARD PARTS', rightPill: 'ENTRY $2,500', entryFee: 2500,
      entries: Array.from({ length: 5 }, (_, i) => ({ buildIdx: i, build: { ...vm.builds[0], name: 'CUSTOM RIG ' + i }, stats: vm.garageInfo.stats, mph: 74 + i })) } })`,
    focus: ['veh-select-0', 'veh-select-4', 'veh-select-cancel'],
  },
  {
    name: 'vehicle-none',
    run: `T.over = () => ({ vehicleSelectModal: { title: 'TIME TRIAL', entries: [], canGoToGarage: true, emptyMessage: 'No race-ready vehicles in your Garage. Repair broken parts or install missing required parts!' } })`,
    focus: ['veh-select-garage', 'veh-select-cancel'],
  },
  {
    name: 'quiz',
    run: `T.over = () => ({ activeQuiz: { actionLabel: 'INSTALL PART', partName: 'V8 ENGINE', quality: 'HIGH', scopeText: 'UNIT 4: LOOPS AND ARRAYS', requiredStreak: 5, correctStreak: 2,
      promptText: 'What does **this** loop print?\\n\\n\`\`\`js\\nfor (let i = 0; i < 3; i++) {\\n  console.log(i * 2);\\n}\\n\`\`\`',
      choices: ['The numbers \`0 2 4\`, one on each line', 'The numbers 1, 2 and 3', 'Nothing, because the *condition* is false before the first pass through the loop body', 'An error: \`i\` is not defined'],
      resultNotice: 'Correct! 3 more to go.' } })`,
    focus: ['quiz-choice-0', 'quiz-choice-3', 'quiz-cancel-btn'],
  },
  { name: 'confirm', run: `T.vm.actions.resetCareer()`, focus: ['confirm-ok-btn', 'confirm-cancel-btn'] },
  { name: 'confirm-three', run: `T.over = () => ({ activeConfirm: { badge: 'CONFIRM PURCHASE', price: 12450, title: 'V8 ENGINE', confirmLabel: 'BUY', altLabel: 'BUY + SHIP', balanceText: 'BALANCE AFTER: $1,250' } })`, focus: ['confirm-ok-btn', 'confirm-alt-btn', 'confirm-cancel-btn'] },
  { name: 'sponsor', run: `T.over = () => ({ sponsorModal: true })`, focus: ['sponsor-ack-btn'] },
  { name: 'morning', run: `T.over = () => ({ morningModal: { index: 0, total: 3, dateLabel: 'FRI AUG 12', event: { kind: 'delivered', title: 'ORDER DELIVERED', text: 'Your Rainforest order arrived overnight: V8 ENGINE (HIGH) and 40 INCH TIRES (STANDARD) are now in the garage inventory.' } } })`, focus: ['morning-next-btn'] },
  { name: 'settings-audio', run: `T.vm.actions.openSettings()`, focus: ['settings-tab-audio', 'audio-row-0', 'audio-mute-btn', 'audio-restart-btn', 'audio-reset-btn', 'settings-close-btn'] },
  { name: 'settings-general', run: `T.vm.actions.openSettings(); await T.frames(); T.vm.actions.setSettingsTab('general')`, focus: ['settings-camera-effects-btn', 'settings-aspect43-btn', 'career-reset-btn'], changed: true },
  { name: 'settings-keyboard', run: `T.vm.actions.openControls(); T.over = () => ({ lastInputDevice: 'keyboard' })`, focus: ['controls-test-btn', 'settings-close-btn'] },
  { name: 'settings-gamepad', run: `T.vm.actions.openControls(); T.over = () => ({ lastInputDevice: 'gamepad' })`, focus: ['controls-test-btn', 'controls-swap-btn', 'controls-onehanded-btn', 'controls-rumble-btn'] },
  { name: 'settings-onehanded', run: `T.vm.actions.openControls(); T.over = () => ({ lastInputDevice: 'gamepad', oneHandedControls: true })` },
  { name: 'pause', run: `T.over = () => ({ mode: 'PAUSED', sessionMode: 'ONLINE', pauseItems: ['RESUME','VIEW CAR','SETTINGS','RESTART RACE','QUIT TO MENU'].map((label, i) => ({ id: 'pause-' + i, label, run() {} })) })`, focus: ['pause-0', 'pause-4'] },
  {
    name: 'finish',
    run: `T.over = () => ({ mode: 'FINISHED', finishData: { badge: 'BLUE SQUARE • RD 2/5 • RACE RESULTS', rankTitle: '3RD PLACE! (+7 PTS)', subtitle: 'CANYON RALLYCROSS  •  Best lap 00:41.22', verificationStatus: 'VERIFIED_FINISH',
      digipogReward: { amount: 250, status: 'AWARDED' }, rows: ${ROWS}, buttons: [{ label: 'NEXT', onClick() {} }, { label: 'MENU', variant: 'danger', onClick() {} }] } })`,
    focus: ['finish-0', 'finish-1'],
  },
  {
    name: 'finish-backup',
    run: `T.over = (vm) => ({ mode: 'FINISHED', builds: [vm.builds[0], vm.builds[0], vm.builds[0]], finishData: { badge: 'TOURNAMENT STANDINGS', rankTitle: 'WRECKED (0 PTS)', subtitle: 'BAJA BYPASS', verificationStatus: 'VERIFIED_DNF', nextRoundNum: 3, backupBuildIndices: [0, 1, 2], selectedBackupIdx: 1,
      rows: ${ROWS}, showSecondary: true, onPrimary() {}, onSecondary() {}, primaryLabel: 'NEXT RACE' } })`,
    focus: ['finish-backup-0', 'finish-backup-2', 'finish-0', 'finish-2'],
  },
  { name: 'calendar', run: mode('CALENDAR'), core: false, skipBaseline: true },
  { name: 'build-menu', run: mode('BUILD_MENU'), core: false },
];
