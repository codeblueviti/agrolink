const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');

function addDays(date, days) {
    const result = new Date(date);
    result.setDate(result.getDate() + Number(days || 0));
    return result;
}

async function run() {
    await connectDB();

    const now = new Date();
    const endsAt = addDays(now, 30);

    const result = await User.updateMany(
        {
            role: 'farmer',
            accountStatus: 'active',
            $or: [
                { 'farmerSubscription.status': { $exists: false } },
                { 'farmerSubscription.status': '' },
                { 'farmerSubscription.status': 'none' }
            ]
        },
        {
            $set: {
                'farmerSubscription.plan': 'farmer_monthly',
                'farmerSubscription.status': 'trialing',
                'farmerSubscription.startedAt': now,
                'farmerSubscription.endsAt': endsAt,
                'farmerSubscription.note': 'Initial 30-day trial granted during subscription launch.',
                'farmerSubscription.updatedAt': now
            }
        }
    );

    console.log(`Updated ${result.modifiedCount || 0} active farmers.`);

    await mongoose.disconnect();
}

run().catch(async (error) => {
    console.error(error);

    try {
        await mongoose.disconnect();
    } catch (_) {
        // Ignore disconnect failure.
    }

    process.exit(1);
});