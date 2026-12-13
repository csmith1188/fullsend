export default {
  id: 'opt_trailer_large',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'Large Trailer',
  baseCost: 2400,
  weight: 920,
  complexity: 1,
  effects: {},
  featureLabels: ['+12 CARGO', 'HAULS A CHASSIS'],
  capabilities: {
    trailer: true,
    cargoBonus: 12,
    trailerLength: 20,
    trailerSheet: 'large',
  },
};
