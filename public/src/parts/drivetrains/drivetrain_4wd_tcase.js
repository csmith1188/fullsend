export default {
  "id": "drivetrain_4wd_tcase",
  "slot": "drivetrain",
  "category": "drivetrains",
  "required": true,
  "name": "4WD Transfer Case",
  "baseCost": 760,
  "weight": 270,
  "complexity": 2,
  "effects": {
    "handling": -2,
    "lift": 1,
    "power": -1,
    "wearArmor": 1,
    "impactArmor": 1
  },
  "intrinsic": true,
  "mech": {
    "lowRange": 1.6,
    "gripMud": 1.05
  },
  "meta": {
    "drivetrainMode": "4WD"
  }
};
