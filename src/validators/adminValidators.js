const { body } = require('express-validator');
const {
    FARMER_SUBSCRIPTION_STATUSES,
    SUBSCRIPTION_PAYMENT_METHODS
} = require('../config/subscriptionPlans');

const accountStatusRules = [
    body('accountStatus')
        .trim()
        .isIn(['active', 'pending_approval', 'suspended'])
        .withMessage('Choose a valid account status.'),
    body('statusNote')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 300 })
        .withMessage('Status note must be 300 characters or fewer.')
];

const documentStatusRules = [
    body('documentStatus')
        .trim()
        .isIn(['pending', 'approved', 'rejected'])
        .withMessage('Choose a valid document status.'),
    body('rejectionReason')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 400 })
        .withMessage('Rejection reason must be 400 characters or fewer.')
];

const farmerSubscriptionRules = [
    body('subscriptionStatus')
        .trim()
        .isIn(FARMER_SUBSCRIPTION_STATUSES)
        .withMessage('Choose a valid subscription status.'),
    body('subscriptionEndsAt')
        .optional({ checkFalsy: true })
        .isISO8601()
        .withMessage('Subscription end date must be a valid date.'),
    body('subscriptionPaymentMethod')
        .optional({ checkFalsy: true })
        .trim()
        .isIn(SUBSCRIPTION_PAYMENT_METHODS)
        .withMessage('Choose a valid subscription payment method.'),
    body('subscriptionPaymentReference')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 120 })
        .withMessage('Subscription payment reference must be 120 characters or fewer.'),
    body('subscriptionNote')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 300 })
        .withMessage('Subscription note must be 300 characters or fewer.')
];

module.exports = {
    accountStatusRules,
    documentStatusRules,
    farmerSubscriptionRules
};