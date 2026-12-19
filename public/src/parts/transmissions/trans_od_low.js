export default {
  "id": "trans_od_low",
  "slot": "transmission",
  "category": "transmissions",
  "required": true,
  "name": "Overdrive Low-Gear Trans",
  "baseCost": 1380,
  "weight": 240,
  "complexity": 2,
  "effects": {
    "power": -3,
    "torque": 3
  },
  "intrinsic": true,
  "meta": {
    "transmissionMode": "AUTO",
    "maxGears": 5
  }
};
