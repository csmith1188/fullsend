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

const CALENDAR = `T.vm.hubActions.find((a) => a.key === 'calendar').onClick()`;
const CONSOLE = `{ input: 'money 5000', busy: false, lines: [['cmd', '> help'], ['info', 'Commands: money, give, class, weather, proving list, and several more that make this line wrap over the edge of the screen'], ['ok', 'Money set to $5,000'], ['err', 'Unknown command: hlep']].map(([kind, text]) => ({ kind, text })) }`;
const DOCK = `{
  kind: 'cargo', title: 'DOCK', cols: 6, action: null, selectedKey: 'c1',
  containers: [['TOOL SHED', '4/12'], ['HAULER TRAILER', '10/10 LOCKED'], ['BAY 2', '0/8'], ['CRATED', '3 CRATES']].map(([name, detail], i) => ({ key: 'c' + i, name, detail, inspect: [name, detail + ' CARGO', 'HOLDS LOOSE PARTS'] })),
  items: Array.from({ length: 40 }, (_, i) => {
    const partId = ['engine_v8', 'tires_40', 'opt_turbo', 'engine_light'][i % 4];
    const base = { name: ['V8 ENGINE', '40 INCH MUD TIRES', 'TURBOCHARGER', 'LIGHT ENGINE'][i % 4], quality: ['LOW', 'STANDARD', 'HIGH'][i % 3], broken: i === 2, highlight: i < 8, locked: i === 5 };
    const row = i === 9 ? { ...base, name: 'CUSTOM RIG 4', kind: 'crate', body: 'truck', colorIdx: 3, liveryHex: '#3a7bd5' } : { ...base, kind: 'part', partId };
    return { ...row, inspect: [row.name, row.quality, 'IN THIS CONTAINER', '2 CARGO', 'SELECT TO UNLOAD'] };
  }),
}`;
const STATUS = `{
  sessionMode: 'CONTEST', contestTitle: 'CONTEST • BLUE SQUARE • STANDARD CLASS', mapName: 'Canyon Rallycross', raceTime: 83.4, totalLaps: 3, trackSize: 1024,
  racers: Array.from({ length: 8 }, (_, i) => ({ rank: i + 1, name: i === 2 ? 'CUSTOM RIG (YOU)' : 'CANYON CRUSHER ' + i, rowClass: i === 2 ? 'player-row' : i === 4 ? 'player2-row' : i === 5 ? 'disconnected-row' : '',
    body: ['suv', 'truck', 'car'][i % 3], color: [60 + i * 20, 200 - i * 20, 120], lap: 2, integrity: 100 - i * 13, finished: i === 0, finishTime: 81.2, exploded: i === 7, dnfReason: i === 7 ? 'WEAR' : null, disconnected: i === 5,
    x: 512 + Math.cos(i) * 330, y: 512 + Math.sin(i) * 330, heading: i, isLocal: i === 2, isP2: i === 4, isHuman: i === 2 || i === 4, mapTag: i === 2 ? 'YOU' : i === 4 ? 'P2' : '' })),
}`;

/** name, run (page JS; F = game, T = helpers), focus ids that must exist, core = has a 4:3 layout. */
export const SCENARIOS = [
  { name: 'boot-loading', run: `T.over = () => ({ mode: 'LOADING', boot: { phase: 'assets', loaded: 40, total: 100, label: 'CANYON RALLYCROSS' } })` },
  { name: 'boot-loaded', run: `T.over = () => ({ mode: 'LOADING', boot: { phase: 'loaded', loaded: 100, total: 100, label: 'READY TO RACE' } })`, focus: ['boot-start-btn'] },
  { name: 'boot-error', run: `T.over = () => ({ mode: 'LOADING', boot: { phase: 'error', loaded: 0, total: 1, error: 'Asset manifest HTTP 500' } })`, focus: ['boot-retry-btn'] },
  { name: 'gate', run: `T.over = () => ({ mode: 'GATE', boot: { phase: 'ready' } })` },
  { name: 'gate-auth', run: `T.over = () => ({ mode: 'GATE', gateAuthOpen: true, gateAuthError: 'COULD NOT END SESSION' })`, focus: ['gate-auth-0', 'gate-auth-1', 'gate-auth-back-btn'] },
  { name: 'gate-auth-logged-in', run: `T.over = (vm) => ({ mode: 'GATE', gateAuthOpen: true, gateAuthError: 'COULD NOT END SESSION', user: { ...vm.user, isLoggedIn: true, username: 'TEST DRIVER' } })`, focus: ['gate-auth-0', 'gate-auth-1', 'gate-auth-2', 'gate-auth-back-btn'] },
  { name: 'race-loading', run: `T.over = () => ({ mode: 'RACE_LOADING', raceLoading: { progress: 0.62, label: 'LOADING CANYON RALLYCROSS' } })` },
  { name: 'office', run: mode('GARAGE_HUB'), focus: ['hub-spot-garage', 'hub-spot-trophy', 'hub-spot-calendar', 'hub-spot-laptop', 'hub-spot-ledger', 'hub-spot-leave', 'hub-settings'] },
  { name: 'inn', run: mode('INN_HUB'), focus: ['inn-spot-exit', 'inn-spot-leave', 'inn-settings'] },
  {
    name: 'inn-evening',
    run: `${mode('INN_HUB')}; T.over = (vm) => ({ career: { ...vm.career, hour: 19, minute: 40 }, innTvWeather: null, innGuests: ['mark', 'dusty', 'ace', 'gravel', 'viper', 'wrecker'].map((id, seat) => ({ id, seat })) })`,
    focus: ['inn-spot-exit', ...['mark', 'dusty', 'ace', 'gravel', 'viper', 'wrecker'].map((id) => `inn-spot-guest-${id}`), 'inn-spot-leave', 'inn-settings'],
  },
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
    run: `T.vm.actions.openGarage(); T.vm.actions.selectGarageSlot('tires'); await T.frames(); T.vm.actions.selectGarageSlot('engine');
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
  {
    name: 'rainforest-tires', // 16 tires x 2 qualities
    run: `T.vm.actions.openRainforestFromBuild(); await T.frames(); T.vm.actions.setRfCategory('tires')`,
    focus: ['rf-grid-0', 'rf-grid-31', 'rf-back-btn'],
  },
  {
    name: 'garage-tires',
    run: `T.vm.actions.openGarage(); await T.frames(); T.vm.actions.selectGarageSlot('tires');
      T.over = () => ({ getSlotInventory: () => [${PART('tires_36_rally')}, ${PART('tires_28_mud', ', broken: true')}, ${PART('tires_40_street')}] })`,
    focus: ['garage-node-tires', 'garage-insp-inv-0', 'garage-insp-inv-1', 'garage-insp-inv-2'],
  },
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
    name: 'finish-long-dnf',
    run: `T.over = () => ({ mode: 'FINISHED', finishData: { badge: 'ONLINE BLACK DIAMOND TOURNAMENT  •  RD 2/5  •  RACE RESULTS', rankTitle: 'P1 DNF (ATTEMPTED FISHING MINIGAME) | P2 DNF (ATTEMPTED FISHING MINIGAME)',
      subtitle: 'Broken parts (remove in Garage to repair): HEAVY DUTY TRANSMISSION, 40 INCH MUD TIRES, LONG TRAVEL SUSPENSION  •  Next: Canyon Rallycross in 10s', digipogReward: { amount: 250, status: 'PENDING' },
      rows: ${ROWS}.map((r, i) => ({ ...r, left: i % 3 ? r.left : r.left + ' EXPRESS DELIVERY [BOT]', right: 'DNF (ATTEMPTED FISHING MINIGAME) | 0 PTS', weather: i % 2 ? 'storm' : null })), buttons: [{ label: 'NEXT', onClick() {} }] } })`,
    focus: ['finish-0'],
  },
  {
    name: 'finish-backup',
    run: `T.over = (vm) => ({ mode: 'FINISHED', builds: [vm.builds[0], vm.builds[0], vm.builds[0]], finishData: { badge: 'TOURNAMENT STANDINGS', rankTitle: 'WRECKED (0 PTS)', subtitle: 'BAJA BYPASS', verificationStatus: 'VERIFIED_DNF', nextRoundNum: 3, backupBuildIndices: [0, 1, 2], selectedBackupIdx: 1,
      rows: ${ROWS}, showSecondary: true, onPrimary() {}, onSecondary() {}, primaryLabel: 'NEXT RACE' } })`,
    focus: ['finish-backup-0', 'finish-backup-2', 'finish-0', 'finish-2'],
  },
  { name: 'build-menu', run: `${mode('BUILD_MENU')}; T.over = () => ({ career: { ...T.vm.career, softLocked: false }, careerBeforeEvening: true })`, focus: ['build-mode-0', 'build-mode-2', 'build-mode-4', 'build-back-btn'] },
  { name: 'build-menu-locked', run: `${mode('BUILD_MENU')}; T.over = () => ({ career: { ...T.vm.career, softLocked: true }, legalRaceBuildCount: 0 })` },
  { name: 'online-contest', run: `T.over = () => ({ mode: 'ONLINE_SINGLE_MENU', onlineScope: 'local' })`, focus: ['online-single-start-btn', 'online-single-back-btn'] },
  {
    name: 'online-join',
    run: `T.over = () => ({ mode: 'ONLINE_TOURNAMENT_MENU', onlineTournTab: 'JOIN_ANY', getLegalBuildCountForClass: (id) => (id === 'LOW' ? 0 : 2), onlineOpenLobbies: [
      ['blue-square', 'STANDARD', 3], ['black-diamond', 'LOW', 5], ['green-circle', 'HIGH', 7], ['blue-square', 'HIGH', 1], ['green-circle', 'STANDARD', 2],
    ].map(([cupId, classId, playerCount]) => ({ cupId, classId, playerCount, maxPlayers: 8 })) })`,
    focus: ['online-tourn-tab-0', 'online-tourn-tab-1', 'online-tourn-join-any-btn', 'online-tourn-back-btn'],
  },
  { name: 'online-join-empty', run: `T.over = () => ({ mode: 'ONLINE_TOURNAMENT_MENU', onlineTournTab: 'JOIN_ANY', onlineOpenLobbies: [] })`, focus: ['online-tourn-join-any-btn'] },
  { name: 'online-create', run: `T.over = () => ({ mode: 'ONLINE_TOURNAMENT_MENU', onlineTournTab: 'CREATE_CUSTOM' })`, focus: ['online-tourn-tab-1', 'online-tourn-cup-0', 'online-tourn-class-2', 'online-tourn-start-btn'] },
  { name: 'online-create-illegal', run: `T.over = () => ({ mode: 'ONLINE_TOURNAMENT_MENU', onlineTournTab: 'CREATE_CUSTOM', getLegalBuildsForClass: () => [] })` },
  {
    name: 'online-lobby',
    run: `T.over = () => ({ mode: 'ONLINE_LOBBY', onlineRemainingSec: 8.4, onlineLobby: { status: 'LOOKING_FOR_MORE', message: 'LOOKING FOR MORE PLAYERS...', mode: 'tournament', cupId: 'blue-square', cupName: 'BLUE SQUARE', classId: 'STANDARD', playerCount: 3, maxPlayers: 8,
      players: ['MR DRIVER', 'A VERY LONG USERNAME HERE', 'SAM'].map((username, i) => ({ username, buildName: 'CUSTOM RIG ' + i, chassisName: 'STREET CAR', body: ['suv', 'truck', 'car'][i], color: [200 - i * 60, 90, 60 + i * 70], liftNorm: i / 2 })) } })`,
    focus: ['online-lobby-back-btn'],
  },
  { name: 'online-lobby-search', run: `T.over = () => ({ mode: 'ONLINE_LOBBY', onlineLobby: { status: 'SEARCHING_ANY', anyEligible: true, message: 'SEARCHING FOR AN OPEN TOURNAMENT LOBBY...', mode: 'tournament', players: [], maxPlayers: 8 } })` },
  { name: 'online-lobby-error', run: `T.over = () => ({ mode: 'ONLINE_LOBBY', onlineLobby: { status: 'ERROR', mode: 'single', players: [], maxPlayers: 8, error: 'This page is running an older version of the game than the server. Reload the page to get the current rules, then join again.' } })` },
  {
    name: 'online-mode',
    run: `T.over = () => ({ onlineModeModal: { title: 'PLAY ONLINE', options: ['GLOBAL TOURNAMENT', 'GLOBAL CONTEST', 'LOCAL TOURNAMENT', 'LOCAL CONTEST'].map((label, i) => ({ label, disabled: i === 1 })) } })`,
    focus: ['online-mode-0', 'online-mode-3', 'online-mode-back-btn'],
  },
  {
    name: 'custom-maps',
    run: `T.over = () => ({ practiceCustomMapModal: { weatherLabel: 'RAIN STORM', maps: Array.from({ length: 9 }, (_, i) => ({ id: 'custom-map-' + i, name: 'Quarry Run ' + i, badge: 'Custom track', size: 1024 })) } })`,
    focus: ['practice-custom-map-0', 'practice-custom-map-8', 'practice-custom-map-back-btn'],
  },
  { name: 'custom-maps-empty', run: `T.over = () => ({ practiceCustomMapModal: { weatherLabel: 'CLEAR', maps: [] } })`, focus: ['practice-custom-map-back-btn'] },
  {
    name: 'dock',
    run: `T.over = () => ({ mode: 'DOCK', dock: ${DOCK} })`,
    focus: ['inv-list-0', 'inv-list-3', 'inv-grid-0', 'inv-grid-7', 'inv-grid-39', 'dock-back'],
  },
  { name: 'dock-real', run: `T.vm.actions.openGarage(); await T.frames(); T.vm.actions.openDock()`, focus: ['dock-back', 'inv-list-0'] },
  {
    name: 'dock-trade',
    run: `T.over = () => { const dock = ${DOCK}; return { mode: 'DOCK', backIsTow: true, dock: { ...dock, kind: 'trade', title: "DUSTY'S DIRTPILE", containers: dock.containers.slice(0, 3), items: dock.items.slice(0, 9), action: { label: 'TRADE UP', enabled: true, inspect: ['REWARD: HIGH ENGINE PART', 'THE THREE PARTS ARE SPENT'] } } }; }`,
    focus: ['inv-act', 'inv-grid-8', 'inv-list-2'],
  },
  {
    name: 'ledger',
    run: `const { LEDGER_CATEGORIES: C } = await import('/src/career-calendar.js');
      const text = (n) => (n < 0 ? '-$' : '+$') + Math.abs(n).toLocaleString();
      T.over = () => ({ mode: 'LEDGER', ledgerView: { chips: [{ id: 'ALL', label: 'ALL', active: true }, ...C.map((c, i) => ({ ...c, active: i !== 3 }))],
        totals: { net: 1234567, grossIn: 2345678, out: 1111111, perCategory: C.map((c, i) => ({ ...c, net: i % 2 ? -12345 * i : 456789, count: i * 7 + 1 })) },
        rows: Array.from({ length: 40 }, (_, i) => { const c = C[i % C.length], amount = i % 2 ? -12450 : 25000; return { date: 'AUG 12 Y2 10:30PM', label: i % 3 ? 'V8 ENGINE (HIGH) FROM RAINFOREST.COM' : 'CONTEST WIN', categoryLabel: c.label, color: c.color, amount, amountText: text(amount) }; }), truncated: true, totalCount: 812 } })`,
    focus: ['ledger-chip-0', 'ledger-chip-7', 'ledger-row-0', 'ledger-row-39', 'ledger-back-btn'],
  },
  { name: 'ledger-empty', run: `T.over = () => ({ mode: 'LEDGER', ledgerView: { chips: [], rows: [], error: 'Session expired. Please log in with Formbar.' } })`, focus: ['ledger-back-btn'] },
  {
    name: 'trophy-room',
    run: `const { CUPS } = await import('/src/track-data.js');
      const cls = [['LOW', '#9fb3c8'], ['STANDARD', '#52e5ff'], ['HIGH', '#ffd23f']];
      T.over = () => ({ mode: 'TROPHY_ROOM', trophyRoomView: { cups: CUPS.map((cup, i) => ({ cup, won: i !== 2, metal: ['gold', 'silver', 'bronze', 'bronze'][i], classes: cls.map(([label, color], n) => ({ label, color, count: i === 2 ? 0 : 2 - n })) })),
        stats: ['CONTEST WINS', 'TOURNAMENT WINS', 'PRIZE MONEY', 'RACES', 'BEST STREAK'].map((label, i) => ({ label, value: i * 123 })),
        rows: Array.from({ length: 20 }, (_, i) => { const cup = CUPS[i % CUPS.length], c = cls[i % 3]; return { date: 'AUG ' + (i + 1), cup, cupName: cup.name, cupColor: cup.color, trackName: 'CANYON RALLYCROSS', classLabel: c[0], classColor: c[1], prizeText: '+$12,500' }; }) } })`,
    focus: ['trophy-row-0', 'trophy-row-19', 'trophy-back-btn'],
  },
  { name: 'calendar', run: `${CALENDAR}; await new Promise((r) => setTimeout(r, 2700))`, focus: ['calendar-back', 'calendar-next'], skipBaseline: true },
  {
    name: 'gazette',
    run: `T.over = () => ({ mode: 'GAZETTE', gazetteView: { paper: { headline: 'SHOCK TAKES CANYON OPENER; YELL STILL HUNTING CONTACT', dateLabel: 'SATURDAY, JUNE 7, YEAR 1', body: 'Canyon Rallycross opened the Green Circle week. System Shock owned the pavement. The new driver from Cedar Valley Garage left while the Jeep was still clean and still running.\\n\\nApex Shortcuts on Monday went to Walkabout. The garage Jeep finished fourth, panels dented.\\n\\nBaja Bypass belonged to Seabiscuit. The Cedar Valley driver finished third, car whole.' }, page: 0, slide: null, pageCount: 2, canPrev: false, canNext: true, flow: null } });
      await new Promise((r) => setTimeout(r, 400))`,
    focus: ['gazette-back', 'gazette-next'],
    skipBaseline: true,
  },
  {
    name: 'gazette-back',
    run: `T.over = () => ({ mode: 'GAZETTE', gazetteView: { paper: { headline: 'SHOCK HOLDS GREEN CIRCLE; GARAGE JEEP QUITS ONE ROUND HURT', dateLabel: 'SUNDAY, JUNE 8, YEAR 1', body: Array.from({ length: 18 }, (_, i) => 'Round ' + (i + 1) + ': the remaining field ran the cup map. System Shock took the pavement. Rebel Yell looked for contact. The Gazette prints the sheet as race news.').join('\\n\\n') }, page: 1, slide: null, pageCount: 2, canPrev: true, canNext: false, flow: null } });
      await new Promise((r) => setTimeout(r, 400))`,
    focus: ['gazette-back', 'gazette-prev'],
    skipBaseline: true,
  },
  { name: 'calendar-photo', run: `${CALENDAR}; await T.frames(); const v = T.vm.calendarView; T.over = () => ({ calendarView: { ...v, scrollT: 0 } }); await new Promise((r) => setTimeout(r, 1200))`, skipBaseline: true },
  {
    name: 'calendar-full',
    run: `${CALENDAR}; await T.frames();
      const cells = T.vm.calendarView.page.cells;
      T.over = (vm) => ({ calendarView: { ...vm.calendarView, scrollT: 1, page: { ...vm.calendarView.page, firstWeekday: 6, cells: Array.from({ length: 31 }, (_, i) => ({ ...cells[(i + 6 - vm.calendarView.page.firstWeekday + 7) % 7 + 7], day: i + 1,
        isPast: i < 11, isToday: i === 11, weather: ['clear', 'rain', 'storm', 'snow', 'snowstorm', 'fog'][i % 6], moonPhase: i % 8, delivery: i === 4 || i === 13, wonContest: i === 3, wonTournament: i === 7 })) } } })`,
    skipBaseline: true,
  },
  { name: 'race-status', run: `T.over = () => ({ mode: 'RACING', raceStatus: ${STATUS} })` },
  {
    name: 'race-status-tournament',
    run: `T.over = () => { const rs = ${STATUS}; return { mode: 'RACING', raceStatus: { ...rs, isOnline: true, sessionMode: 'ONLINE', isTournament: true, locked: true, finishGraceTimer: 12.2, localStatus: { exploded: true, dnfReason: 'IMPACT', rank: 8 },
      tournamentInfo: { cupName: 'BLUE SQUARE', round: 1, totalRounds: 5, standings: rs.racers.map((r, i) => ({ ...r, points: 40 - i * 5 })) } } }; }`,
  },
  { name: 'race-expanded', run: `T.over = () => ({ mode: 'RACING', raceStatus: { ...${STATUS}, expanded: true } })` },
  {
    name: 'race-expanded-tournament',
    run: `T.over = () => { const rs = ${STATUS}; return { mode: 'RACING', raceStatus: { ...rs, expanded: true, sessionMode: 'TOURNAMENT', isTournament: true,
      tournamentInfo: { cupName: 'BLUE SQUARE', round: 1, totalRounds: 5, standings: rs.racers.map((r, i) => ({ ...r, exploded: false, points: 40 - i * 5 })) } } }; }`,
  },
  { name: 'world-map', run: `T.over = () => { const rs = ${STATUS}; return { mode: 'RACING', raceStatus: { ...rs, sessionMode: 'WORLD' } }; }` },
  {
    name: 'settings-touch',
    run: `T.vm.actions.openControls(); T.over = () => ({ lastInputDevice: 'touch' })`,
    focus: ['mobile-calibrate-btn', 'mobile-tilt-toggle-btn', 'mobile-invert-steer-btn', 'mobile-invert-pitch-btn', 'mobile-reset-btn', 'settings-close-btn'],
  },
  {
    name: 'settings-touch-drag',
    run: `T.vm.actions.openControls(); T.over = () => ({ lastInputDevice: 'touch' }); await T.frames();
      const ui = F.menuUI.active, it = ui.hitItems.find((h) => h.id === 'mobile-drive-surface');
      const cx = it.x + it.w / 2, cy = it.y + it.h / 2;
      it.onDrag(cx, cy); it.onDrag(cx - it.w / 6, cy - it.h / 5)`,
    skipBaseline: true,
  },
  {
    name: 'dev-console',
    run: `T.over = () => ({ devConsoleOnly: true, devConsole: ${CONSOLE} })`,
  },
  { name: 'dev-console-menu', run: `T.over = () => ({ devConsole: ${CONSOLE} })` },
  {
    name: 'dialogue',
    run: `T.over = () => ({ dialogue: { speakerId: 'pit_girl', speakerName: 'Pit Girl', visibleText: 'This is message part 1', pageComplete: true, pageIndex: 0, pageCount: 2 } })`,
    focus: ['dialogue-continue'],
  },
  {
    name: 'dialogue-plain',
    run: `T.over = () => ({ dialogue: { speakerId: '', speakerName: '', visibleText: 'No portrait on this line.', pageComplete: false, pageIndex: 0, pageCount: 1 } })`,
    focus: ['dialogue-continue'],
  },
  {
    name: 'quiz-long',
    run: `T.over = () => ({ activeQuiz: { actionLabel: 'JOB', partName: 'SHIFT', scopeText: 'UNIT 9: OBJECTS', requiredStreak: 1, correctStreak: 0,
      promptText: 'Read the class below, then pick the answer that describes what it does.\\n\\n\`\`\`js\\n' + Array.from({ length: 14 }, (_, i) => '  this.value' + i + ' = compute(' + i + ');').join('\\n') + '\\n\`\`\`',
      choices: Array.from({ length: 4 }, (_, i) => 'Answer ' + i + ': ' + 'the constructor stores every computed value on the new object before any method can run. '.repeat(2)) } });
      await T.frames(); F.menuUI.ensureItemVisible('quiz-choice-0')`,
    focus: ['quiz-choice-3', 'quiz-choice-0', 'quiz-cancel-btn'],
  },
  { name: 'unknown-screen', run: `T.over = () => ({ mode: 'SCREEN_WITHOUT_A_4_3_LAYOUT' })`, core: false, skipBaseline: true },
];
