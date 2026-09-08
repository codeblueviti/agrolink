const { body } = require('express-validator');

const {
    FARMER_RENEWAL_PAYMENT_METHODS
} = require('../models/SubscriptionRenewalRequest');

const renewalRequestRules = [
    body('paymentMethod')
        .trim()
        .isIn(FARMER_RENEWAL_PAYMENT_METHODS)
        .withMessage('Choose a valid payment method.'),

    body('paymentReference')
        .trim()
        .isLength({ min: 2, max: 120 })
        .withMessage(
            'Enter a payment or receipt reference between 2 and 120 characters.'
        ),

    body('note')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 500 })
        .withMessage('Renewal note must be 500 characters or fewer.')
];

const renewalReviewRules = [
    body('decision')
        .trim()
        .isIn(['approved', 'rejected'])
        .withMessage('Choose approve or reject.'),

    body('adminNote')
        .optional({ checkFalsy: true })
        .trim()
        .isLength({ max: 500 })
        .withMessage('Admin note must be 500 characters or fewer.')
        .custom((value, { req }) => {
            if (
                req.body.decision === 'rejected' &&
                !String(value || '').trim()
            ) {
                throw new Error(
                    'Add a reason when rejecting a renewal request.'
                );
            }

            return true;
        })
];

module.exports = {
    renewalRequestRules,
    renewalReviewRules
};