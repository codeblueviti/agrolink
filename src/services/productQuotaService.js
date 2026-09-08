const User = require('../models/User');
const {
    isActiveFarmerSubscription,
    getFarmerProductLimit
} = require('./subscriptionService');

class ProductLimitError extends Error {
    constructor(limit) {
        super(
            `You can keep up to ${limit} active product listings on your farmer subscription.`
        );
        this.name = 'ProductLimitError';
        this.status = 422;
    }
}

class SubscriptionRequiredError extends Error {
    constructor() {
        super('Your farmer subscription is not active. Renew your subscription before adding or making produce listings available.');
        this.name = 'SubscriptionRequiredError';
        this.status = 402;
    }
}

async function reserveProductSlot(farmerId, session) {
    const farmer = await User.findOne({
        _id: farmerId,
        role: 'farmer'
    }).session(session || null);

    if (!farmer || !isActiveFarmerSubscription(farmer)) {
        throw new SubscriptionRequiredError();
    }

    const productLimit = getFarmerProductLimit(farmer);

    const updatedFarmer = await User.findOneAndUpdate(
        {
            _id: farmerId,
            role: 'farmer',
            $expr: {
                $lt: [
                    '$marketplaceStats.activeProductCount',
                    productLimit
                ]
            }
        },
        {
            $inc: {
                'marketplaceStats.activeProductCount': 1
            }
        },
        {
            new: true,
            session
        }
    );

    if (!updatedFarmer) {
        throw new ProductLimitError(productLimit);
    }

    return updatedFarmer;
}

async function releaseProductSlot(farmerId, session) {
    await User.updateOne(
        {
            _id: farmerId,
            role: 'farmer',
            'marketplaceStats.activeProductCount': { $gt: 0 }
        },
        {
            $inc: {
                'marketplaceStats.activeProductCount': -1
            }
        },
        {
            session
        }
    );
}

module.exports = {
    ProductLimitError,
    SubscriptionRequiredError,
    reserveProductSlot,
    releaseProductSlot
};