export default {
  "id": "engine_diesel",
  "slot": "engine",
  "category": "engines",
  "required": true,
  "name": "Heavy Diesel Engine",
  "baseCost": 1380,
  "weight": 860,
  "complexity": 3,
  "capabilities": {
    "engineSound": "diesel"
  },
  "effects": {
    "handling": -2,
    "power": 6,
    "torque": 7,
    "wearArmor": 1
  },
  "intrinsic": true,
  "mech": {
    "torqueLow": 1.12,
    "torqueHigh": 0.88,
    "engineBrake": 1.6
  }
};
