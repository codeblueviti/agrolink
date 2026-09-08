const FARMER_MONTHLY_SUBSCRIPTION_PLAN = {
    key: 'farmer_monthly',
    label: 'Farmer Monthly',
    priceFjd: 50,
    trialDays: 30,
    renewalDays: 30,
    productLimit: 10
};

const FARMER_SUBSCRIPTION_PLAN_KEYS = [
    FARMER_MONTHLY_SUBSCRIPTION_PLAN.key
];

const FARMER_SUBSCRIPTION_STATUSES = [
    'none',
    'trialing',
    'active',
    'expired',
    'cancelled'
];

const SUBSCRIPTION_PAYMENT_METHODS = [
    '',
    'mpaisa',
    'mycash',
    'direct_deposit',
    'cheque',
    'cash',
    'manual'
];

function getFarmerSubscriptionPlan() {
    return FARMER_MONTHLY_SUBSCRIPTION_PLAN;
}

function getFarmerSubscriptionPlanLabel() {
    return FARMER_MONTHLY_SUBSCRIPTION_PLAN.label;
}

module.exports = {
    FARMER_MONTHLY_SUBSCRIPTION_PLAN,
    FARMER_SUBSCRIPTION_PLAN_KEYS,
    FARMER_SUBSCRIPTION_STATUSES,
    SUBSCRIPTION_PAYMENT_METHODS,
    getFarmerSubscriptionPlan,
    getFarmerSubscriptionPlanLabel
};