'use strict';

// Apex Browser subscription plans (V1).
// Prices below are Apex Browser's own normal pricing.
// 2026-11-30 user update: Public free limit raised 3 -> 10 profiles.
// Paid tiers were raised with it (Pro 10 -> 30, Business 50 -> 100) so
// paid plans stay above the free tier; prices are unchanged.
// They are NOT Incogniton's $13.99 / $20.99 / $55.99 / $104.99.
// No payment collection in V1 — upgrade buttons show "Coming soon"
// and do not collect cards or any payment details.

const PLANS = [
  {
    id: 'free',
    name: 'Free',
    price: 0,
    currency: 'USD',
    interval: 'forever',
    profiles: 10,
    features: [
      '10 browser profiles',
      'USA proxy support',
      'Kill-switch',
      'Fingerprint masking',
    ],
  },
  {
    id: 'pro',
    name: 'Pro',
    price: 4.99,
    currency: 'USD',
    interval: 'month',
    profiles: 30,
    features: [
      '30 browser profiles',
      'All Free features',
      'Priority proxy check',
      'Backup & Recovery',
    ],
  },
  {
    id: 'business',
    name: 'Business',
    price: 9.99,
    currency: 'USD',
    interval: 'month',
    profiles: 100,
    features: [
      '100 browser profiles',
      'All Pro features',
      'Team seats',
      'Subscription management',
    ],
  },
];

function getPlanById(id) {
  return PLANS.find((plan) => plan.id === id) || PLANS[0];
}

module.exports = { PLANS, getPlanById };
