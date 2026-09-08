const express = require('express');

const subscriptionController = require(
    '../controllers/subscriptionController'
);

const {
    requireRole,
    requireApprovedFarmer
} = require('../middleware/auth');

const { verifyCsrfToken } = require('../middleware/csrf');

const {
    requireFreshAdminSession,
    requireFreshAdminSessionFor
} = require('../middleware/adminReauth');

const {
    renewalRequestRules,
    renewalReviewRules
} = require('../validators/subscriptionValidators');

const router = express.Router();

router.get(
    '/farmer/subscription',
    requireRole('farmer'),
    requireApprovedFarmer,
    subscriptionController.farmerSubscription
);

router.post(
    '/farmer/subscription/renew',
    requireRole('farmer'),
    requireApprovedFarmer,
    verifyCsrfToken,
    renewalRequestRules,
    subscriptionController.submitFarmerRenewal
);

router.get(
    '/admin/subscriptions',
    requireRole('admin'),
    requireFreshAdminSession,
    subscriptionController.adminSubscriptions
);

router.post(
    '/admin/subscriptions/:id/review',
    requireRole('admin'),
    requireFreshAdminSessionFor(
        '/dashboard/admin/subscriptions?status=pending'
    ),
    verifyCsrfToken,
    renewalReviewRules,
    subscriptionController.reviewRenewal
);

module.exports = router;