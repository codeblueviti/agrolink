const mongoose = require('mongoose');

const {
    FARMER_SUBSCRIPTION_PLAN_KEYS,
    SUBSCRIPTION_PAYMENT_METHODS
} = require('../config/subscriptionPlans');

const RENEWAL_REQUEST_STATUSES = ['pending', 'approved', 'rejected'];

const FARMER_RENEWAL_PAYMENT_METHODS = SUBSCRIPTION_PAYMENT_METHODS.filter(
    (method) => method && method !== 'manual'
);

const subscriptionRenewalRequestSchema = new mongoose.Schema(
    {
        farmer: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            required: true,
            index: true
        },
        plan: {
            type: String,
            enum: FARMER_SUBSCRIPTION_PLAN_KEYS,
            required: true
        },
        amountFjd: {
            type: Number,
            required: true,
            min: 0.01,
            max: 1000000
        },
        paymentMethod: {
            type: String,
            enum: FARMER_RENEWAL_PAYMENT_METHODS,
            required: true
        },
        paymentReference: {
            type: String,
            required: true,
            trim: true,
            maxlength: 120
        },
        note: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ''
        },
        status: {
            type: String,
            enum: RENEWAL_REQUEST_STATUSES,
            default: 'pending',
            index: true
        },
        reviewedBy: {
            type: mongoose.Schema.Types.ObjectId,
            ref: 'User',
            default: null
        },
        reviewedAt: {
            type: Date,
            default: null
        },
        adminNote: {
            type: String,
            trim: true,
            maxlength: 500,
            default: ''
        },
        subscriptionEndsAt: {
            type: Date,
            default: null
        }
    },
    { timestamps: true }
);

subscriptionRenewalRequestSchema.index({ status: 1, createdAt: -1 });
subscriptionRenewalRequestSchema.index({ farmer: 1, createdAt: -1 });

subscriptionRenewalRequestSchema.index(
    { farmer: 1, status: 1 },
    {
        name: 'one_pending_subscription_renewal_per_farmer',
        unique: true,
        partialFilterExpression: { status: 'pending' }
    }
);

module.exports = {
    SubscriptionRenewalRequest: mongoose.model(
        'SubscriptionRenewalRequest',
        subscriptionRenewalRequestSchema
    ),
    RENEWAL_REQUEST_STATUSES,
    FARMER_RENEWAL_PAYMENT_METHODS
};