const mongoose = require('mongoose');

const config = require('../config/env');

const {
    SubscriptionRenewalRequest
} = require('../models/SubscriptionRenewalRequest');

async function main() {
    await mongoose.connect(config.mongoUri, {
        dbName: config.mongoDatabaseName,
        autoIndex: false
    });

    await SubscriptionRenewalRequest.syncIndexes();

    console.log(
        'Subscription renewal request indexes are ready.'
    );
}

main()
    .catch((error) => {
        console.error(
            'Unable to apply subscription renewal indexes:',
            error
        );

        process.exitCode = 1;
    })
    .finally(async () => {
        await mongoose.disconnect();
    });