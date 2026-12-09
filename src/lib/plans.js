// Core Stream — plans and limits.
//
// One place that decides what an account may do. The dashboard, the pricing
// page and the API all read from here so the numbers can never drift apart.
//
// Payment is manual for now: a plan is switched by us after the transfer lands.
// That is why the higher plans simply point at WhatsApp.

export const PLANS = {
  free: {
    id: 'free',
    name: 'المجانية',
    priceUsd: 0,
    priceEgp: 0,
    projects: 5,
    monthly: { uploads: 1000, views: 5000, queries: 5000 },
    daily: { uploads: 100, views: 500, queries: 500 },
    note: 'تبدأ بيها على طول من غير كارت.',
  },
  basic: {
    id: 'basic',
    name: 'الأساسية',
    priceUsd: 1,
    priceEgp: 60,
    projects: 20,
    monthly: { uploads: 2000, views: 15000, queries: 15000 },
    daily: { uploads: 500, views: 1500, queries: 1500 },
    note: 'للمشاريع الصغيرة اللي بتكبر.',
  },
  pro: {
    id: 'pro',
    name: 'الاحترافية',
    priceUsd: 4,
    priceEgp: 240,
    projects: 50,
    monthly: { uploads: 10000, views: 50000, queries: 50000 },
    daily: { uploads: 2000, views: 5000, queries: 5000 },
    note: 'للشغل الجاد والفرق.',
  },
};

export const DEFAULT_PLAN = 'free';

export function planOf(user) {
  const id = String((user && user.plan) || DEFAULT_PLAN);
  return PLANS[id] || PLANS[DEFAULT_PLAN];
}

export function limitsOf(user) {
  const plan = planOf(user);
  return { ...plan.monthly, projects: plan.projects, daily: plan.daily, plan: plan.id };
}

// The soft limits never block a request; they are here so the UI can warn early.
export function overLimits(user, totals = {}) {
  const limits = limitsOf(user);
  return Object.keys(planOf(user).monthly).filter((k) => Number(totals[k] || 0) > limits[k]);
}
