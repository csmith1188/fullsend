export default {
  id: 'opt_trailer_medium',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'Medium Trailer',
  baseCost: 1600,
  weight: 680,
  complexity: 1,
  effects: {},
  featureLabels: ['+8 CARGO', 'HAULS A CHASSIS'],
  capabilities: {
    trailer: true,
    cargoBonus: 8,
    trailerLength: 16,
    trailerSheet: 'medium',
  },
};
