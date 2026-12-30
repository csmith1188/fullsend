export default {
  "id": "opt_supercharger",
  "slot": "options",
  "category": "options",
  "required": false,
  "name": "Supercharger",
  "baseCost": 1060,
  "weight": 115,
  "complexity": 3,
  "capabilities": {
    "superchargerSound": true
  },
  "effects": {
    "power": 1,
    "torque": 3
  },
  "mech": {
    "torqueLow": 1.05,
    "parasitic": 0.03
  }
};
