const User = require('../models/User');
const {
    getFarmerSubscriptionPlan,
    getFarmerSubscriptionPlanLabel
} = require('../config/subscriptionPlans');

function isActiveFarmerSubscription(user, now = new Date()) {
    if (!user || user.role !== 'farmer') {
        return false;
    }

    const subscription = user.farmerSubscription || {};
    const status = subscription.status || 'none';

    if (!['trialing', 'active'].includes(status)) {
        return false;
    }

    if (!subscription.endsAt) {
        return false;
    }

    const endsAt = new Date(subscription.endsAt);

    if (Number.isNaN(endsAt.getTime())) {
        return false;
    }

    return endsAt >= now;
}

function canFarmerRequestSubscriptionRenewal(
    user,
    now = new Date()
) {
    if (!user || user.role !== 'farmer') {
        return false;
    }

    const endsAt = user.farmerSubscription?.endsAt
        ? new Date(user.farmerSubscription.endsAt)
        : null;

    if (!endsAt || Number.isNaN(endsAt.getTime())) {
        return false;
    }

    return endsAt < now;
}


function getComputedFarmerSubscriptionStatus(user, now = new Date()) {
    if (!user || user.role !== 'farmer') {
        return 'none';
    }

    const subscription = user.farmerSubscription || {};
    const status = subscription.status || 'none';

    if (['trialing', 'active'].includes(status) && subscription.endsAt) {
        const endsAt = new Date(subscription.endsAt);

        if (!Number.isNaN(endsAt.getTime()) && endsAt < now) {
            return 'expired';
        }
    }

    return status;
}

function getFarmerProductLimit(user) {
    if (!user || user.role !== 'farmer') {
        return 0;
    }

    const plan = getFarmerSubscriptionPlan();

    return Number(plan.productLimit || 0);
}

function getFarmerSubscriptionSummary(user, now = new Date()) {
    const plan = getFarmerSubscriptionPlan();
    const status = getComputedFarmerSubscriptionStatus(user, now);

    return {
        plan: plan.key,
        planLabel: getFarmerSubscriptionPlanLabel(),
        priceFjd: plan.priceFjd,
        productLimit: plan.productLimit,
        status,
        isActive: isActiveFarmerSubscription(user, now),
        canRequestRenewal: canFarmerRequestSubscriptionRenewal(
            user,
            now
        ),
        startedAt: user?.farmerSubscription?.startedAt || null,
        endsAt: user?.farmerSubscription?.endsAt || null,
        lastPaymentMethod: user?.farmerSubscription?.lastPaymentMethod || '',
        lastPaymentReference: user?.farmerSubscription?.lastPaymentReference || '',
        note: user?.farmerSubscription?.note || ''
    };
}

async function getEligibleFarmerIdsForMarketplace(now = new Date()) {
    const farmers = await User.find({
        role: 'farmer',
        accountStatus: 'active',
        'farmerSubscription.status': { $in: ['trialing', 'active'] },
        'farmerSubscription.endsAt': { $gte: now }
    })
        .select('_id')
        .lean();

    return farmers.map((farmer) => farmer._id);
}

module.exports = {
    isActiveFarmerSubscription,
    canFarmerRequestSubscriptionRenewal,
    getComputedFarmerSubscriptionStatus,
    getFarmerProductLimit,
    getFarmerSubscriptionSummary,
    getEligibleFarmerIdsForMarketplace
};