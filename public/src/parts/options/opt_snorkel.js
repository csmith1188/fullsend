export default {
  "id": "opt_snorkel",
  "slot": "options",
  "category": "options",
  "required": false,
  "name": "Snorkel",
  "baseCost": 420,
  "weight": 20,
  "complexity": 1,
  "effects": {},
  "featureLabels": [
    "DEEP WATER INTAKE"
  ],
  "capabilities": {
    "deepWaterIntake": true
  },
  hooks: {
    sim: {
      onSuspensionAndTerrain: {
        priority: 10,
        mode: 'override',
        handler(ctx, state) {
          if (state && state.phase === 'waterSubmersion') {
            return { ...state, fatalSubmersion: false };
          }
          return undefined;
        },
      },
    },
  },
};
