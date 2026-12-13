export default {
  id: 'opt_trailer_small',
  slot: 'options',
  category: 'options',
  required: false,
  name: 'Small Trailer',
  baseCost: 900,
  weight: 420,
  complexity: 1,
  effects: {},
  featureLabels: ['+4 CARGO', 'ONE TRAILER'],
  capabilities: {
    trailer: true,
    cargoBonus: 4,
    trailerLength: 12,
    trailerSheet: 'small',
  },
};
