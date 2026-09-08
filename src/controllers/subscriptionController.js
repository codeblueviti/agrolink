const mongoose = require('mongoose');
const { validationResult } = require('express-validator');

const User = require('../models/User');

const {
    SubscriptionRenewalRequest,
    RENEWAL_REQUEST_STATUSES,
    FARMER_RENEWAL_PAYMENT_METHODS
} = require('../models/SubscriptionRenewalRequest');

const {
    getFarmerSubscriptionPlan
} = require('../config/subscriptionPlans');

const {
    getFarmerSubscriptionSummary,
    canFarmerRequestSubscriptionRenewal
} = require('../services/subscriptionService');

const {
    createNotification,
    createAdminNotifications
} = require('../services/notificationService');

const { recordAuditLog } = require('../services/auditService');

const TRANSACTION_OPTIONS = {
    readPreference: 'primary',
    readConcern: { level: 'snapshot' },
    writeConcern: { w: 'majority' }
};

function isValidObjectId(value) {
    return mongoose.Types.ObjectId.isValid(value);
}

function addDays(value, days) {
    const date = new Date(value);
    date.setUTCDate(date.getUTCDate() + Number(days || 0));
    return date;
}

function escapeRegex(value) {
    return String(value || '').replace(
        /[.*+?^${}()|[\]\\]/g,
        '\\$&'
    );
}

async function farmerSubscription(req, res, next) {
    try {
        const farmer = await User.findOne({
            _id: req.session.user.id,
            role: 'farmer'
        }).lean();

        if (!farmer) {
            return res.status(404).render('errors/404', {
                title: 'Farmer not found'
            });
        }

        const requests = await SubscriptionRenewalRequest.find({
            farmer: farmer._id
        })
            .populate('reviewedBy', 'name')
            .sort({ createdAt: -1 })
            .limit(20)
            .lean();

        return res.render('subscriptions/farmer', {
            title: 'Subscription and renewal',
            subscriptionSummary: getFarmerSubscriptionSummary(farmer),
            plan: getFarmerSubscriptionPlan(),
            paymentMethods: FARMER_RENEWAL_PAYMENT_METHODS,
            pendingRequest:
                requests.find((request) => request.status === 'pending') ||
                null,
            requests
        });
    } catch (error) {
        return next(error);
    }
}

async function submitFarmerRenewal(req, res, next) {
    try {
        const result = validationResult(req);

        if (!result.isEmpty()) {
            req.session.error = result.array()[0].msg;
            return res.redirect('/dashboard/farmer/subscription');
        }

        const farmer = await User.findOne({
            _id: req.session.user.id,
            role: 'farmer',
            accountStatus: 'active'
        }).lean();

        if (!farmer) {
            req.session.error =
                'Only approved farmers can request a subscription renewal.';

            return res.redirect('/dashboard/farmer');
        }

        if (!canFarmerRequestSubscriptionRenewal(farmer)) {
            req.session.error = farmer.farmerSubscription?.endsAt
                ? `You can submit a renewal request after your subscription expires on ${new Date(
                    farmer.farmerSubscription.endsAt
                ).toLocaleDateString('en-FJ')}.`
                : 'A subscription expiry date must be set before you can request a renewal.';

            return res.redirect('/dashboard/farmer/subscription');
        }

        const existingPending =
            await SubscriptionRenewalRequest.findOne({
                farmer: farmer._id,
                status: 'pending'
            }).lean();

        if (existingPending) {
            req.session.error =
                'You already have a renewal request waiting for admin review.';

            return res.redirect('/dashboard/farmer/subscription');
        }

        const plan = getFarmerSubscriptionPlan();
        let renewalRequest;

        try {
            renewalRequest = await SubscriptionRenewalRequest.create({
                farmer: farmer._id,
                plan: plan.key,
                amountFjd: plan.priceFjd,
                paymentMethod: req.body.paymentMethod,
                paymentReference: req.body.paymentReference,
                note: req.body.note || '',
                status: 'pending'
            });
        } catch (error) {
            if (error?.code === 11000) {
                req.session.error =
                    'You already have a renewal request waiting for admin review.';

                return res.redirect('/dashboard/farmer/subscription');
            }

            throw error;
        }

        await recordAuditLog(req, {
            action: 'subscription.renewal_requested',
            targetType: 'SubscriptionRenewalRequest',
            target: renewalRequest._id,
            targetLabel: `${farmer.name} subscription renewal`,
            message: 'Farmer submitted a subscription renewal request.',
            metadata: {
                plan: renewalRequest.plan,
                amountFjd: renewalRequest.amountFjd,
                paymentMethod: renewalRequest.paymentMethod
            }
        });

        await createAdminNotifications({
            actor: farmer._id,
            actorRole: 'farmer',
            title: 'Subscription renewal requested',
            message:
                `${farmer.name} submitted a farmer subscription ` +
                'renewal request for admin review.',
            link: '/dashboard/admin/subscriptions?status=pending'
        });

        req.session.success =
            'Your renewal request was submitted for admin review.';

        return res.redirect('/dashboard/farmer/subscription');
    } catch (error) {
        return next(error);
    }
}

async function adminSubscriptions(req, res, next) {
    try {
        const filters = {
            status: RENEWAL_REQUEST_STATUSES.includes(req.query.status)
                ? req.query.status
                : '',
            q: String(req.query.q || '').trim().slice(0, 120)
        };

        const requestFilter = {};

        if (filters.status) {
            requestFilter.status = filters.status;
        }

        if (filters.q) {
            const search = new RegExp(escapeRegex(filters.q), 'i');

            const farmers = await User.find({
                role: 'farmer',
                $or: [
                    { name: search },
                    { email: search },
                    { 'farmerProfile.farmName': search },
                    { 'farmerProfile.farmLocation': search }
                ]
            })
                .select('_id')
                .lean();

            requestFilter.farmer = {
                $in: farmers.map((farmer) => farmer._id)
            };
        }

        const [
            requests,
            pendingCount,
            approvedCount,
            rejectedCount
        ] = await Promise.all([
            SubscriptionRenewalRequest.find(requestFilter)
                .populate(
                    'farmer',
                    'name email accountStatus farmerProfile farmerSubscription'
                )
                .populate('reviewedBy', 'name')
                .sort({ createdAt: -1 })
                .limit(200)
                .lean(),

            SubscriptionRenewalRequest.countDocuments({
                status: 'pending'
            }),

            SubscriptionRenewalRequest.countDocuments({
                status: 'approved'
            }),

            SubscriptionRenewalRequest.countDocuments({
                status: 'rejected'
            })
        ]);

        return res.render('subscriptions/admin-index', {
            title: 'Subscription renewals',
            requests,
            filters,
            statuses: RENEWAL_REQUEST_STATUSES,
            metrics: [
                { label: 'Pending review', value: pendingCount },
                { label: 'Approved', value: approvedCount },
                { label: 'Rejected', value: rejectedCount }
            ]
        });
    } catch (error) {
        return next(error);
    }
}

async function reviewRenewal(req, res, next) {
    try {
        const result = validationResult(req);

        if (!result.isEmpty()) {
            req.session.error = result.array()[0].msg;

            return res.redirect(
                '/dashboard/admin/subscriptions?status=pending'
            );
        }

        if (!isValidObjectId(req.params.id)) {
            req.session.error = 'Renewal request not found.';

            return res.redirect(
                '/dashboard/admin/subscriptions?status=pending'
            );
        }

        const decision = req.body.decision;
        const adminNote = String(req.body.adminNote || '').trim();
        const reviewedAt = new Date();

        let renewalRequest;
        let farmer;

        await mongoose.connection.transaction(async (session) => {
            renewalRequest =
                await SubscriptionRenewalRequest.findOne({
                    _id: req.params.id,
                    status: 'pending'
                }).session(session);

            if (!renewalRequest) {
                return;
            }

            farmer = await User.findOne({
                _id: renewalRequest.farmer,
                role: 'farmer'
            }).session(session);

            if (!farmer) {
                throw new Error(
                    'The farmer account for this renewal request no longer exists.'
                );
            }

            renewalRequest.status = decision;
            renewalRequest.reviewedBy = req.session.user.id;
            renewalRequest.reviewedAt = reviewedAt;
            renewalRequest.adminNote = adminNote;

            if (decision === 'approved') {
                const plan = getFarmerSubscriptionPlan();

                const currentEndsAt =
                    farmer.farmerSubscription?.endsAt
                        ? new Date(farmer.farmerSubscription.endsAt)
                        : null;

                const extensionBase =
                    currentEndsAt && currentEndsAt > reviewedAt
                        ? currentEndsAt
                        : reviewedAt;

                const renewedEndsAt = addDays(
                    extensionBase,
                    plan.renewalDays
                );

                farmer.farmerSubscription.plan = plan.key;
                farmer.farmerSubscription.status = 'active';

                farmer.farmerSubscription.startedAt =
                    farmer.farmerSubscription.startedAt || reviewedAt;

                farmer.farmerSubscription.endsAt = renewedEndsAt;

                farmer.farmerSubscription.lastPaymentMethod =
                    renewalRequest.paymentMethod;

                farmer.farmerSubscription.lastPaymentReference =
                    renewalRequest.paymentReference;

                farmer.farmerSubscription.note =
                    adminNote || 'Renewal request approved by admin.';

                farmer.farmerSubscription.updatedAt = reviewedAt;
                farmer.farmerSubscription.updatedBy = req.session.user.id;

                renewalRequest.subscriptionEndsAt = renewedEndsAt;

                await farmer.save({ session });
            }

            await renewalRequest.save({ session });
        }, TRANSACTION_OPTIONS);

        if (!renewalRequest) {
            req.session.error =
                'This renewal request was already reviewed or no longer exists.';

            return res.redirect(
                '/dashboard/admin/subscriptions?status=pending'
            );
        }

        await recordAuditLog(req, {
            action: `subscription.renewal_${decision}`,
            targetType: 'SubscriptionRenewalRequest',
            target: renewalRequest._id,
            targetLabel: `${farmer.name} subscription renewal`,
            message:
                `Admin ${decision} a farmer subscription renewal request.`,
            metadata: {
                farmer: farmer._id,
                plan: renewalRequest.plan,
                amountFjd: renewalRequest.amountFjd,
                subscriptionEndsAt:
                    renewalRequest.subscriptionEndsAt || null
            }
        });

        await createNotification({
            recipient: farmer._id,
            actor: req.session.user.id,
            actorRole: 'admin',

            title:
                decision === 'approved'
                    ? 'Subscription renewal approved'
                    : 'Subscription renewal not approved',

            message:
                decision === 'approved'
                    ? `Your farmer subscription renewal was approved and is active until ${renewalRequest.subscriptionEndsAt.toLocaleDateString('en-FJ')}.`
                    : `Your farmer subscription renewal was not approved.${adminNote ? ` Reason: ${adminNote}` : ''}`,

            link: '/dashboard/farmer/subscription'
        });

        req.session.success =
            decision === 'approved'
                ? `${farmer.name}'s subscription renewal was approved.`
                : `${farmer.name}'s subscription renewal was rejected.`;

        return res.redirect(
            '/dashboard/admin/subscriptions?status=pending'
        );
    } catch (error) {
        return next(error);
    }
}

module.exports = {
    farmerSubscription,
    submitFarmerRenewal,
    adminSubscriptions,
    reviewRenewal
};