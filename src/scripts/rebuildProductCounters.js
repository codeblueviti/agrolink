const mongoose = require('mongoose');
const connectDB = require('../config/db');
const User = require('../models/User');
const { Product } = require('../models/Product');

async function run() {
    await connectDB();

    await User.updateMany(
        { role: 'farmer' },
        { $set: { 'marketplaceStats.activeProductCount': 0 } }
    );

    const counts = await Product.aggregate([
        {
            $match: {
                status: { $ne: 'removed' }
            }
        },
        {
            $group: {
                _id: '$farmer',
                count: { $sum: 1 }
            }
        }
    ]);

    for (const item of counts) {
        await User.updateOne(
            { _id: item._id, role: 'farmer' },
            {
                $set: {
                    'marketplaceStats.activeProductCount': item.count
                }
            }
        );
    }

    await mongoose.disconnect();
}

run().catch(async (error) => {
    console.error(error);

    try {
        await mongoose.disconnect();
    } catch (_) {
        // Ignore disconnect errors during failed migration exit.
    }

    process.exit(1);
});