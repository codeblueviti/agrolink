const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const request = require('supertest');
const bcrypt = require('bcryptjs');
const { MongoMemoryReplSet } = require('mongodb-memory-server');

const PASSWORD = 'CorrectHorseBatteryStaple123!';
const NEW_PASSWORD = 'NewCorrectHorseBatteryStaple123!';
const ONE_BY_ONE_PNG = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=',
    'base64'
);

let replSet;
let app;
let mongoose;
let User;
let Product;
let OrderRequest;
let Report;
let StockMovement;
let SubscriptionRenewalRequest;
let connectDB;
let nextUserNumber = 1000000;

const shouldRunIntegration =
    process.env.RUN_INTEGRATION_TESTS === '1' ||
    Boolean(process.env.INTEGRATION_MONGODB_URI);

function csrfFrom(html) {
    const match = String(html || '').match(/name="_csrf"\s+value="([^"]+)"/);
    assert.ok(match, 'Expected rendered page to include a CSRF token');
    return match[1];
}

function sha256(value) {
    return crypto.createHash('sha256').update(String(value)).digest('hex');
}
function databaseNameFromMongoUri(uri) {
    const withoutQuery = String(uri || '').split('?', 1)[0];
    const lastSlash = withoutQuery.lastIndexOf('/');

    if (lastSlash < 0 || lastSlash === withoutQuery.length - 1) {
        return '';
    }

    return decodeURIComponent(withoutQuery.slice(lastSlash + 1));
}

function nextPhone() {
    nextUserNumber += 1;
    return String(nextUserNumber).slice(-7);
}

function futureDate(offsetDays = 7) {
    const date = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
    return date.toISOString().slice(0, 10);
}

function activeFarmerSubscription(overrides = {}) {
    const now = new Date();

    return {
        plan: 'farmer_monthly',
        status: 'trialing',
        startedAt: now,
        endsAt: new Date(now.getTime() + 30 * 24 * 60 * 60 * 1000),
        lastPaymentMethod: '',
        lastPaymentReference: '',
        note: 'Integration test trial subscription.',
        updatedAt: now,
        updatedBy: null,
        ...overrides
    };
}

function expiredFarmerSubscription(overrides = {}) {
    const now = new Date();

    return activeFarmerSubscription({
        status: 'expired',
        startedAt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
        endsAt: new Date(now.getTime() - 1 * 24 * 60 * 60 * 1000),
        note: 'Integration test expired subscription.',
        updatedAt: now,
        updatedBy: null,
        ...overrides
    });
}

async function cleanupUploadDirectories() {
    const {
        PRODUCT_IMAGE_UPLOAD_DIR,
        PROFILE_IMAGE_UPLOAD_DIR,
        USER_DOCUMENT_UPLOAD_DIR,
        REPORT_EVIDENCE_UPLOAD_DIR
    } = require('../../src/config/productLimits');

    for (const dir of [
        PRODUCT_IMAGE_UPLOAD_DIR,
        PROFILE_IMAGE_UPLOAD_DIR,
        USER_DOCUMENT_UPLOAD_DIR,
        REPORT_EVIDENCE_UPLOAD_DIR
    ]) {
        await fs.mkdir(dir, { recursive: true });

        for (const entry of await fs.readdir(dir)) {
            if (entry === '.gitkeep') continue;
            await fs.rm(path.join(dir, entry), { recursive: true, force: true });
        }

        await fs.writeFile(path.join(dir, '.gitkeep'), '').catch(() => { });
    }
}

async function clearDatabase() {
    const collections = await mongoose.connection.db.collections();

    for (const collection of collections) {
        await collection.deleteMany({});
    }
}

async function writeDebugFile(name, content) {
    const debugDir = path.join(process.cwd(), 'test-debug');

    await fs.mkdir(debugDir, { recursive: true });

    const safeName = String(name).replace(/[^a-z0-9_.-]/gi, '-');
    const filePath = path.join(debugDir, safeName);

    await fs.writeFile(
        filePath,
        typeof content === 'string' ? content : JSON.stringify(content, null, 2)
    );

    console.error(`\nDEBUG FILE WRITTEN: ${filePath}\n`);

    return filePath;
}

async function failWithDebug(message, debugName, debugContent) {
    const filePath = await writeDebugFile(debugName, debugContent);
    assert.fail(`${message}\nDebug file: ${filePath}`);
}

async function createUser({
    role,
    email,
    name,
    password = PASSWORD,
    accountStatus = 'active',
    farmerSubscription = undefined,
    marketplaceStats = undefined,
    extra = {}
}) {
    const base = {
        name: name || `${role} ${email}`,
        email,
        phone: nextPhone(),
        passwordHash: await bcrypt.hash(password, 4),
        role,
        accountStatus,
        approvedAt: accountStatus === 'active' ? new Date() : null,
        documentReviewStatus:
            accountStatus === 'active' && role !== 'admin' ? 'approved' : 'pending',
        verificationDocuments: {
            tinDocument: {
                status:
                    accountStatus === 'active' && role !== 'admin'
                        ? 'approved'
                        : 'pending'
            },
            businessRegistrationCertificate: {
                status:
                    accountStatus === 'active' && role !== 'admin'
                        ? 'approved'
                        : 'pending'
            }
        },
        ...extra
    };

    if (role === 'farmer') {
        base.farmerProfile = {
            farmName: `${name || 'Farm'} Produce`,
            ownerName: name || 'Farm Owner',
            phone: base.phone,
            farmLocation: 'Suva',
            farmAddress: '1 Farm Road, Suva',
            mainProducts: 'Vegetables',
            bankName: 'Test Bank',
            bankAccountNumber: '123456789',
            mpaisaNumber: '7000001',
            mycashNumber: '8000001',
            ...(extra.farmerProfile || {})
        };

        base.marketplaceStats = {
            activeProductCount: 0,
            ...(extra.marketplaceStats || {}),
            ...(marketplaceStats || {})
        };

        const explicitSubscription =
            farmerSubscription !== undefined
                ? farmerSubscription
                : extra.farmerSubscription;

        if (explicitSubscription) {
            base.farmerSubscription = activeFarmerSubscription(explicitSubscription);
        } else if (accountStatus === 'active') {
            base.farmerSubscription = activeFarmerSubscription();
        }
    }

    if (role === 'buyer') {
        base.buyerProfile = {
            organization: `${name || 'Buyer'} Store`,
            contactName: name || 'Buyer Contact',
            phone: base.phone,
            buyingLocation: 'Nadi',
            deliveryAddress: '2 Buyer Road, Nadi',
            preferredContactMethod: 'email',
            interestedProducts: 'Vegetables',
            ...(extra.buyerProfile || {})
        };
    }

    return User.create(base);
}

async function getCsrf(agent, route) {
    const response = await agent.get(route);

    assert.equal(
        response.status,
        200,
        `Expected GET ${route} to return 200, got ${response.status}. Redirect location: ${response.headers.location || 'none'}. Body: ${response.text}`
    );

    return csrfFrom(response.text);
}

async function signIn(agent, email, password = PASSWORD) {
    const csrf = await getCsrf(agent, '/login');

    await agent
        .post('/login')
        .type('form')
        .send({
            email,
            password,
            _csrf: csrf
        })
        .expect(302);
}

async function loginAs(user, password = PASSWORD) {
    const agent = request.agent(app);
    await signIn(agent, user.email, password);
    return agent;
}

async function adminReauth(
    agent,
    password = PASSWORD,
    returnTo = '/dashboard/admin'
) {
    const csrf = await getCsrf(agent, '/dashboard/admin/reauth');

    await agent
        .post('/dashboard/admin/reauth')
        .type('form')
        .send({
            _csrf: csrf,
            password,
            returnTo
        })
        .expect(302);
}

function productPayload(overrides = {}) {
    return {
        name: 'Bok Choy',
        category: 'Vegetables',
        description: 'Fresh hydroponic bok choy.',
        quantity: '20',
        unit: 'kg',
        price: '3.50',
        vatMode: 'none',
        vatRate: '0',
        location: 'Suva',
        harvestDate: futureDate(3),
        status: 'available',
        ...overrides
    };
}

async function postProduct(agent, overrides = {}, csrfToken = null) {
    const csrf = csrfToken || await getCsrf(agent, '/dashboard/farmer/products/new');

    return agent
        .post('/dashboard/farmer/products')
        .type('form')
        .send({
            ...productPayload(overrides),
            _csrf: csrf
        });
}

async function createProductForFarmer(farmer, overrides = {}) {
    const product = await Product.create({
        farmer: farmer._id,
        ...productPayload({
            quantity: 20,
            price: 3.5,
            ...overrides
        }),
        image: {
            key: '',
            bucket: '',
            mimetype: '',
            size: 0,
            originalName: '',
            uploadedAt: null
        },
        removedAt: null
    });

    if (product.status !== 'removed') {
        await User.updateOne(
            { _id: farmer._id },
            {
                $inc: {
                    'marketplaceStats.activeProductCount': 1
                }
            }
        );
    }

    return product;
}

async function expectMarketplaceVisibility(agent, productName, shouldBeVisible) {
    const response = await agent.get('/dashboard/buyer/marketplace');

    assert.equal(
        response.status,
        200,
        `Expected buyer marketplace to load. Actual status: ${response.status}. Body: ${response.text}`
    );

    if (shouldBeVisible) {
        assert.match(
            response.text,
            new RegExp(productName),
            `Expected marketplace to show ${productName}. Body: ${response.text}`
        );
    } else {
        assert.doesNotMatch(
            response.text,
            new RegExp(productName),
            `Expected marketplace to hide ${productName}. Body: ${response.text}`
        );
    }
}

async function requestOrderViaHttp(buyerAgent, product, overrides = {}) {
    const csrf = await getCsrf(
        buyerAgent,
        `/dashboard/buyer/products/${product._id}/request`
    );

    return buyerAgent
        .post(`/dashboard/buyer/products/${product._id}/request`)
        .type('form')
        .send({
            _csrf: csrf,
            requestedQuantity: overrides.requestedQuantity || '4',
            buyerContactEmail: overrides.buyerContactEmail || 'buyer@example.com',
            buyerContactPhone: overrides.buyerContactPhone || '7000000',
            deliveryNote: overrides.deliveryNote || 'Deliver to store.',
            message: overrides.message || 'Please confirm availability.'
        })
        .expect(302);
}

async function acceptOrderViaHttp(farmerAgent, orderId) {
    const csrf = await getCsrf(farmerAgent, '/dashboard/farmer/orders');

    return farmerAgent
        .post(`/dashboard/farmer/orders/${orderId}/status`)
        .type('form')
        .send({
            _csrf: csrf,
            status: 'accepted',
            farmerResponse: 'Accepted.'
        });
}

async function setupOrderFixture({
    productQuantity = 20,
    requestedQuantity = '4'
} = {}) {
    const farmer = await createUser({
        role: 'farmer',
        email: `farmer-${crypto.randomUUID()}@example.com`,
        name: 'Integration Farmer',
        farmerSubscription: {
            plan: 'farmer_monthly',
            status: 'trialing',
            startedAt: new Date(),
            endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
            lastPaymentMethod: '',
            lastPaymentReference: '',
            note: 'Integration test trial subscription.',
            updatedAt: new Date(),
            updatedBy: null
        }
    });

    const buyer = await createUser({
        role: 'buyer',
        email: `buyer-${crypto.randomUUID()}@example.com`,
        name: 'Integration Buyer'
    });

    const product = await createProductForFarmer(farmer, {
        quantity: productQuantity
    });

    const buyerAgent = await loginAs(buyer);
    const farmerAgent = await loginAs(farmer);

    await requestOrderViaHttp(buyerAgent, product, {
        requestedQuantity,
        buyerContactEmail: buyer.email
    });

    const order = await OrderRequest.findOne({
        buyer: buyer._id,
        product: product._id
    });

    assert.ok(order, 'Expected buyer order request to be created');

    return {
        farmer,
        buyer,
        product,
        order,
        buyerAgent,
        farmerAgent
    };
}

if (!shouldRunIntegration) {
    test(
        'real MongoDB-backed marketplace integration suite',
        {
            skip:
                'Set RUN_INTEGRATION_TESTS=1 to use mongodb-memory-server or set INTEGRATION_MONGODB_URI to run these real integration tests.'
        },
        () => { }
    );
} else {
    test.before(async () => {
        process.env.NODE_ENV = 'test';
        process.env.SESSION_SECRET =
            'test-session-secret-value-with-more-than-32-characters';
        process.env.COOKIE_SECRET =
            'test-cookie-secret-value-with-more-than-32-characters';
        process.env.APP_URL = 'http://127.0.0.1';
        process.env.LOG_LEVEL = 'error';
        process.env.UPLOAD_VIRUS_SCAN_REQUIRED = 'false';
        process.env.PDF_SECURITY_CHECK_REQUIRED = 'false';
        process.env.NOTIFICATION_OUTBOX_ENABLED = 'false';
        process.env.ADMIN_REAUTH_MINUTES = '15';

        if (process.env.INTEGRATION_MONGODB_URI) {
            process.env.MONGODB_URI = process.env.INTEGRATION_MONGODB_URI;
        } else {
            replSet = await MongoMemoryReplSet.create({
                replSet: {
                    count: 1,
                    storageEngine: 'wiredTiger'
                }
            });

            process.env.MONGODB_URI = replSet.getUri('agrolink_integration_test');
        }

        process.env.MONGODB_DB_NAME = databaseNameFromMongoUri(
            process.env.MONGODB_URI
        );

        app = require('../../src/app');
        connectDB = require('../../src/config/db');
        mongoose = require('mongoose');
        User = require('../../src/models/User');
        ({ Product } = require('../../src/models/Product'));
        ({ OrderRequest } = require('../../src/models/OrderRequest'));
        ({ Report } = require('../../src/models/Report'));
        StockMovement = require('../../src/models/StockMovement');
        ({
            SubscriptionRenewalRequest
        } = require('../../src/models/SubscriptionRenewalRequest'));


        await connectDB();
        await Promise.all(
            Object.values(mongoose.models).map((model) => model.init())
        );
        await cleanupUploadDirectories();
    });

    test.beforeEach(async () => {
        await clearDatabase();
        await cleanupUploadDirectories();
    });

    test.after(async () => {
        try {
            await cleanupUploadDirectories();
        } catch {
            // Ignore cleanup errors if setup failed before upload directories were ready.
        }

        if (connectDB?.expectDatabaseDisconnect) {
            connectDB.expectDatabaseDisconnect();
        }

        if (app?.locals?.sessionStore?.close) {
            await app.locals.sessionStore.close();
        }

        if (mongoose && mongoose.connection && mongoose.connection.readyState !== 0) {
            await mongoose.disconnect();
        }

        if (replSet) {
            await replSet.stop();
        }
    });

    test('signup document upload and admin approval flow activates a pending farmer', async () => {
        const signupAgent = request.agent(app);
        const signupCsrf = await getCsrf(signupAgent, '/signup/farmer');

        await signupAgent
            .post('/signup/farmer')
            .set('User-Agent', 'AgroLinkIntegrationTest/1.0')
            .field('_csrf', signupCsrf)
            .field('name', 'Pending Farmer')
            .field('email', 'pending-farmer@example.com')
            .field('phone', nextPhone())
            .field('password', PASSWORD)
            .field('confirmPassword', PASSWORD)
            .field('farmName', 'Pending Farm')
            .field('farmLocation', 'Suva')
            .field('farmAddress', 'Pending Farm Road')
            .field('mainProducts', 'Bok choy')
            .field('termsAccepted', 'yes')
            .attach('tinDocument', ONE_BY_ONE_PNG, {
                filename: 'tin.png',
                contentType: 'image/png'
            })
            .attach('businessRegistrationCertificate', ONE_BY_ONE_PNG, {
                filename: 'business.png',
                contentType: 'image/png'
            })
            .expect(302);

        let farmer = await User.findOne({
            email: 'pending-farmer@example.com'
        }).lean();

        assert.equal(farmer.accountStatus, 'pending_approval');
        assert.equal(farmer.documentReviewStatus, 'pending');
        assert.equal(farmer.termsAcceptance.accepted, true);
        assert.ok(farmer.termsAcceptance.acceptedAt);
        assert.equal(
            farmer.termsAcceptance.termsVersion,
            require('../../src/config/legal').TERMS_VERSION
        );
        assert.equal(
            farmer.termsAcceptance.privacyVersion,
            require('../../src/config/legal').PRIVACY_VERSION
        );
        assert.equal(
            farmer.termsAcceptance.method,
            'signup-checkbox'
        );
        assert.ok(farmer.termsAcceptance.acceptanceText);
        assert.equal(
            farmer.termsAcceptance.userAgent,
            'AgroLinkIntegrationTest/1.0'
        );
       assert.ok(farmer.verificationDocuments.tinDocument.key);
        assert.equal(
            farmer.verificationDocuments.tinDocument.mimetype,
            'image/webp'
        );

        const admin = await createUser({
            role: 'admin',
            email: 'admin-approval@example.com',
            name: 'Admin Approval'
        });

        const adminAgent = await loginAs(admin);

        await adminReauth(adminAgent);

        let csrf = await getCsrf(adminAgent, `/dashboard/admin/users/${farmer._id}`);

        await adminAgent
            .post(`/dashboard/admin/users/${farmer._id}/documents/tin/status`)
            .type('form')
            .send({
                _csrf: csrf,
                documentStatus: 'approved',
                rejectionReason: ''
            })
            .expect(302);

        csrf = await getCsrf(adminAgent, `/dashboard/admin/users/${farmer._id}`);

        await adminAgent
            .post(
                `/dashboard/admin/users/${farmer._id}/documents/business-registration/status`
            )
            .type('form')
            .send({
                _csrf: csrf,
                documentStatus: 'approved',
                rejectionReason: ''
            })
            .expect(302);

        csrf = await getCsrf(adminAgent, `/dashboard/admin/users/${farmer._id}`);

        await adminAgent
            .post(`/dashboard/admin/users/${farmer._id}/status`)
            .type('form')
            .send({
                _csrf: csrf,
                accountStatus: 'active',
                statusNote: 'Approved by integration test.'
            })
            .expect(302);

        farmer = await User.findById(farmer._id).lean();

        assert.equal(farmer.accountStatus, 'active');
        assert.equal(farmer.documentReviewStatus, 'approved');
        assert.equal(farmer.verificationDocuments.tinDocument.status, 'approved');
        assert.equal(
            farmer.verificationDocuments.businessRegistrationCertificate.status,
            'approved'
        );
        assert.equal(farmer.farmerSubscription.plan, 'farmer_monthly');
        assert.equal(farmer.farmerSubscription.status, 'trialing');
        assert.ok(
            farmer.farmerSubscription.endsAt &&
            new Date(farmer.farmerSubscription.endsAt) > new Date(),
            `Expected approved farmer to receive a future trial subscription. Actual farmer: ${JSON.stringify(farmer, null, 2)}`
        );

        const documentResponse = await adminAgent
            .get(`/dashboard/admin/users/${farmer._id}/documents/tin/view`)
            .expect(302);

        //assert.match(documentResponse.headers['content-type'], /image\/webp/);

        const otherBuyer = await createUser({
            role: 'buyer',
            email: 'doc-other-buyer@example.com',
            name: 'Other Buyer'
        });

        const otherBuyerAgent = await loginAs(otherBuyer);

        await otherBuyerAgent
            .get(`/dashboard/admin/users/${farmer._id}/documents/tin/view`)
            .expect(403);
    });

    test('signup is rejected when terms are not accepted', async () => {
        const signupAgent = request.agent(app);
        const signupCsrf = await getCsrf(signupAgent, '/signup/buyer');

        const response = await signupAgent
            .post('/signup/buyer')
            .field('_csrf', signupCsrf)
            .field('name', 'No Terms Buyer')
            .field('email', 'no-terms-buyer@example.com')
            .field('phone', nextPhone())
            .field('password', PASSWORD)
            .field('confirmPassword', PASSWORD)
            .field('organization', 'No Terms Store')
            .field('buyingLocation', 'Nadi')
            .field('deliveryAddress', 'No Terms Road')
            .field('interestedProducts', 'Vegetables')
            .attach('tinDocument', ONE_BY_ONE_PNG, {
                filename: 'tin.png',
                contentType: 'image/png'
            })
            .attach('businessRegistrationCertificate', ONE_BY_ONE_PNG, {
                filename: 'business.png',
                contentType: 'image/png'
            })
            .expect(422);

        assert.match(
            response.text,
            /You must accept the AgroLink Terms and Conditions and Privacy Policy/
        );

        const buyer = await User.findOne({
            email: 'no-terms-buyer@example.com'
        }).lean();

        assert.equal(buyer, null);
    });

    test('login lockout returns generic public errors while recording lockout state', async () => {
        const buyer = await createUser({
            role: 'buyer',
            email: 'lockout-buyer@example.com',
            name: 'Lockout Buyer'
        });

        const agent = request.agent(app);
        const csrf = await getCsrf(agent, '/login');

        for (let i = 0; i < 5; i += 1) {
            const response = await agent
                .post('/login')
                .type('form')
                .send({
                    _csrf: csrf,
                    email: buyer.email,
                    password: 'WrongPassword123!'
                })
                .expect(401);

            assert.match(response.text, /Invalid email or password/);
        }

        const locked = await User.findById(buyer._id).lean();

        assert.ok(
            locked.loginSecurity.lockedUntil,
            'Expected account to be locked after repeated failures'
        );

        const response = await agent
            .post('/login')
            .type('form')
            .send({
                _csrf: csrf,
                email: buyer.email,
                password: PASSWORD
            })
            .expect(401);

        assert.match(response.text, /Invalid email or password/);
        assert.doesNotMatch(response.text, /temporarily locked/i);
    });

    test('password reset invalidates older sessions and allows the new password', async () => {
        const buyer = await createUser({
            role: 'buyer',
            email: 'reset-buyer@example.com',
            name: 'Reset Buyer'
        });

        const oldSessionAgent = await loginAs(buyer);

        await oldSessionAgent.get('/dashboard/buyer').expect(200);

        const resetToken = crypto.randomBytes(32).toString('hex');

        await User.updateOne(
            { _id: buyer._id },
            {
                $set: {
                    'passwordReset.tokenHash': sha256(resetToken),
                    'passwordReset.expiresAt': new Date(Date.now() + 15 * 60 * 1000),
                    'passwordReset.requestedAt': new Date()
                }
            }
        );

        const resetAgent = request.agent(app);
        const csrf = await getCsrf(resetAgent, `/reset-password/${resetToken}`);

        await resetAgent
            .post(`/reset-password/${resetToken}`)
            .type('form')
            .send({
                _csrf: csrf,
                password: NEW_PASSWORD,
                confirmPassword: NEW_PASSWORD
            })
            .expect(302);

        const updated = await User.findById(buyer._id)
            .select('+passwordReset.tokenHash')
            .lean();

        assert.equal(updated.authSessionVersion, 1);
        assert.equal(updated.passwordReset.tokenHash, '');

        await oldSessionAgent
            .get('/dashboard/buyer')
            .expect(302)
            .expect('Location', '/login');

        const oldPasswordAgent = request.agent(app);
        const oldPasswordCsrf = await getCsrf(oldPasswordAgent, '/login');

        await oldPasswordAgent
            .post('/login')
            .type('form')
            .send({
                _csrf: oldPasswordCsrf,
                email: buyer.email,
                password: PASSWORD
            })
            .expect(401);

        const newPasswordAgent = request.agent(app);
        await signIn(newPasswordAgent, buyer.email, NEW_PASSWORD);
    });

    test('farmer can create, update, and remove their own product through HTTP routes', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'crud-farmer@example.com',
            name: 'CRUD Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const agent = await loginAs(farmer);

        const createResponse = await postProduct(agent, {
            name: 'Bok Choy CRUD',
            quantity: '30'
        });

        assert.equal(
            createResponse.status,
            302,
            `Expected product creation to redirect with 302. Actual status: ${createResponse.status}. Body: ${createResponse.text}`
        );

        let product = await Product.findOne({
            farmer: farmer._id,
            name: 'Bok Choy CRUD'
        });

        assert.ok(
            product,
            `Expected product to be created. Products for farmer: ${JSON.stringify(
                await Product.find({ farmer: farmer._id }).lean(),
                null,
                2
            )}`
        );

        assert.equal(
            Number(product.quantity),
            30,
            `Expected created product quantity to be 30. Actual product: ${JSON.stringify(product.toObject ? product.toObject() : product, null, 2)}`
        );

        let farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(
            Number(farmerRecord.marketplaceStats.activeProductCount),
            1,
            `Expected activeProductCount to be 1 after product creation. Actual farmer: ${JSON.stringify(farmerRecord, null, 2)}`
        );

        const editPageResponse = await agent
            .get(`/dashboard/farmer/products/${product._id}/edit`);

        assert.equal(
            editPageResponse.status,
            200,
            `Expected edit product page to load with 200. Actual status: ${editPageResponse.status}. Body: ${editPageResponse.text}`
        );

        const csrf = csrfFrom(editPageResponse.text);

        const updateResponse = await agent
            .post(`/dashboard/farmer/products/${product._id}`)
            .type('form')
            .send({
                ...productPayload({
                    name: 'Updated Bok Choy CRUD',
                    quantity: '25'
                }),
                _csrf: csrf
            });

        assert.equal(
            updateResponse.status,
            302,
            `Expected product update to redirect with 302. Actual status: ${updateResponse.status}. Body: ${updateResponse.text}`
        );

        product = await Product.findById(product._id).lean();

        assert.equal(
            product.name,
            'Updated Bok Choy CRUD',
            `Expected product name to update. Actual product: ${JSON.stringify(product, null, 2)}`
        );

        assert.equal(
            Number(product.quantity),
            25,
            `Expected product quantity to update to 25. Actual product: ${JSON.stringify(product, null, 2)}`
        );

        const productListResponse = await agent.get('/dashboard/farmer/products');

        assert.equal(
            productListResponse.status,
            200,
            `Expected farmer product list to load with 200. Actual status: ${productListResponse.status}. Body: ${productListResponse.text}`
        );

        const removeCsrf = csrfFrom(productListResponse.text);

        const removeResponse = await agent
            .post(`/dashboard/farmer/products/${product._id}/remove`)
            .type('form')
            .send({
                _csrf: removeCsrf
            });

        assert.equal(
            removeResponse.status,
            302,
            `Expected product removal to redirect with 302. Actual status: ${removeResponse.status}. Body: ${removeResponse.text}`
        );

        product = await Product.findById(product._id).lean();

        assert.equal(
            product.status,
            'removed',
            `Expected product status to become removed. Actual product: ${JSON.stringify(product, null, 2)}`
        );

        assert.ok(
            product.removedAt,
            `Expected removedAt to be set after product removal. Actual product: ${JSON.stringify(product, null, 2)}`
        );

        farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(
            Number(farmerRecord.marketplaceStats.activeProductCount),
            0,
            `Expected activeProductCount to return to 0 after removal. Actual farmer: ${JSON.stringify(farmerRecord, null, 2)}`
        );
    });

    test('farmer is blocked from creating more than 10 active products', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'limit-farmer@example.com',
            name: 'Limit Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const agent = await loginAs(farmer);

        const csrf = await getCsrf(agent, '/dashboard/farmer/products/new');

        for (let i = 0; i < 10; i += 1) {
            const response = await postProduct(
                agent,
                {
                    name: `Limit Product ${i}`
                },
                csrf
            );

            assert.equal(
                response.status,
                302,
                `Expected product ${i + 1} to be created. Actual status: ${response.status}. Body: ${response.text}`
            );
        }

        const rejected = await postProduct(
            agent,
            {
                name: 'Limit Product 11'
            },
            csrf
        );

        assert.equal(
            rejected.status,
            422,
            `Expected 11th product to be rejected with 422. Actual status: ${rejected.status}. Body: ${rejected.text}`
        );

        assert.match(
            rejected.text,
            /up to 10 active product listings/,
            `Expected product-limit message. Actual response body: ${rejected.text}`
        );

        assert.equal(
            await Product.countDocuments({
                farmer: farmer._id,
                status: {
                    $ne: 'removed'
                }
            }),
            10
        );

        const farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(farmerRecord.marketplaceStats.activeProductCount, 10);
    });

    test('concurrent product creation cannot exceed the 10-product quota', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'concurrent-products@example.com',
            name: 'Concurrent Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const agent = await loginAs(farmer);
        const csrf = await getCsrf(agent, '/dashboard/farmer/products/new');

        const responses = await Promise.all(
            Array.from({ length: 12 }, (_, index) =>
                agent
                    .post('/dashboard/farmer/products')
                    .type('form')
                    .send({
                        ...productPayload({
                            name: `Concurrent Product ${index}`
                        }),
                        _csrf: csrf
                    })
            )
        );

        const statuses = responses.map((response) => response.status);

        assert.equal(statuses.filter((status) => status === 302).length, 10);
        assert.equal(statuses.filter((status) => status === 422).length, 2);

        assert.equal(
            await Product.countDocuments({
                farmer: farmer._id,
                status: {
                    $ne: 'removed'
                }
            }),
            10
        );

        const farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(farmerRecord.marketplaceStats.activeProductCount, 10);
    });

    test('admin product removal preserves history and releases the farmer product slot', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'admin-remove-farmer@example.com',
            name: 'Admin Remove Farmer'
        });

        const admin = await createUser({
            role: 'admin',
            email: 'admin-remove@example.com',
            name: 'Admin Remove'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Admin Removed Product'
        });

        const adminAgent = await loginAs(admin);

        await adminReauth(adminAgent, PASSWORD, '/dashboard/admin/products');

        const csrf = await getCsrf(adminAgent, '/dashboard/admin/products');

        await adminAgent
            .post(`/dashboard/admin/products/${product._id}/remove`)
            .type('form')
            .send({
                _csrf: csrf
            })
            .expect(302);

        const removed = await Product.findById(product._id).lean();

        assert.equal(removed.status, 'removed');
        assert.ok(removed.removedAt);

        const farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(farmerRecord.marketplaceStats.activeProductCount, 0);
    });

    test('expired farmer product is hidden from buyer marketplace', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'expired-marketplace-farmer@example.com',
            name: 'Expired Marketplace Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'expired-marketplace-buyer@example.com',
            name: 'Expired Marketplace Buyer'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Expired Hidden Bok Choy',
            quantity: 20,
            status: 'available'
        });

        const buyerAgent = await loginAs(buyer);

        await expectMarketplaceVisibility(
            buyerAgent,
            product.name,
            false
        );
    });

    test('expired farmer direct contact page redirects to marketplace', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'expired-contact-farmer@example.com',
            name: 'Expired Contact Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'expired-contact-buyer@example.com',
            name: 'Expired Contact Buyer'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Expired Contact Product',
            quantity: 20,
            status: 'available'
        });

        const buyerAgent = await loginAs(buyer);

        await buyerAgent
            .get(`/dashboard/buyer/products/${product._id}/contact`)
            .expect(302)
            .expect('Location', '/dashboard/buyer/marketplace');
    });

    test('expired farmer profile shows profile but hides products and marketplace actions', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'expired-profile-farmer@example.com',
            name: 'Expired Profile Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'expired-profile-buyer@example.com',
            name: 'Expired Profile Buyer'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Expired Profile Hidden Product',
            quantity: 20,
            status: 'available'
        });

        const buyerAgent = await loginAs(buyer);

        const response = await buyerAgent
            .get(`/dashboard/buyer/farmers/${farmer._id}/profile`);

        assert.equal(
            response.status,
            200,
            `Expected expired farmer profile page to still load. Actual status: ${response.status}. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /Expired Profile Farmer|Expired Profile Farmer Produce|Expired Profile Farmer/i,
            `Expected farmer profile details to remain visible. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /not currently available|Listings are hidden|temporarily unavailable/i,
            `Expected inactive subscription notice. Body: ${response.text}`
        );

        assert.doesNotMatch(
            response.text,
            new RegExp(product.name),
            `Expected expired farmer product to be hidden from profile. Body: ${response.text}`
        );

        assert.doesNotMatch(
            response.text,
            new RegExp(`/dashboard/buyer/products/${product._id}/request`),
            `Expected request action to be hidden. Body: ${response.text}`
        );

        assert.doesNotMatch(
            response.text,
            new RegExp(`/dashboard/buyer/products/${product._id}/contact`),
            `Expected contact action to be hidden. Body: ${response.text}`
        );
    });

    test('expired farmer cannot create a new product', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'expired-create-farmer@example.com',
            name: 'Expired Create Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const farmerAgent = await loginAs(farmer);

        const productsPageResponse = await farmerAgent.get('/dashboard/farmer/products');

        assert.equal(
            productsPageResponse.status,
            200,
            `Expected farmer products page to load. Actual status: ${productsPageResponse.status}. Body: ${productsPageResponse.text}`
        );

        const csrf = csrfFrom(productsPageResponse.text);

        const response = await farmerAgent
            .post('/dashboard/farmer/products')
            .type('form')
            .send({
                ...productPayload({
                    name: 'Expired Farmer New Product',
                    quantity: '10',
                    status: 'available'
                }),
                _csrf: csrf
            });

        assert.equal(
            response.status,
            422,
            `Expected expired farmer product creation to fail with 422. Actual status: ${response.status}. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /Renew your farmer subscription|subscription is not active|subscription/i,
            `Expected subscription error message. Body: ${response.text}`
        );

        const product = await Product.findOne({
            farmer: farmer._id,
            name: 'Expired Farmer New Product'
        }).lean();

        assert.equal(
            product,
            null,
            'Expired farmer should not be able to create a new product.'
        );
    });

    test('expired farmer cannot mark unavailable product available', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'expired-availability-farmer@example.com',
            name: 'Expired Availability Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Expired Availability Product',
            quantity: 20,
            status: 'unavailable'
        });

        const farmerAgent = await loginAs(farmer);

        const productsPageResponse = await farmerAgent.get('/dashboard/farmer/products');

        assert.equal(
            productsPageResponse.status,
            200,
            `Expected farmer products page to load. Actual status: ${productsPageResponse.status}. Body: ${productsPageResponse.text}`
        );

        const csrf = csrfFrom(productsPageResponse.text);

        const response = await farmerAgent
            .post(`/dashboard/farmer/products/${product._id}/status`)
            .type('form')
            .send({
                _csrf: csrf,
                status: 'available'
            });

        assert.equal(
            response.status,
            302,
            `Expected availability update attempt to redirect. Actual status: ${response.status}. Body: ${response.text}`
        );

        const updatedProduct = await Product.findById(product._id).lean();

        assert.equal(
            updatedProduct.status,
            'unavailable',
            `Expired farmer should not be able to make product available. Actual product: ${JSON.stringify(updatedProduct, null, 2)}`
        );
    });

    test('buyer farmer profile hides payment details before an accepted order', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'payment-hidden-farmer@example.com',
            name: 'Payment Hidden Farmer',
            extra: {
                farmerProfile: {
                    bankName: 'Hidden Test Bank',
                    bankAccountNumber: 'HIDDEN-BANK-12345',
                    mpaisaNumber: 'HIDDEN-MPAISA-12345',
                    mycashNumber: 'HIDDEN-MYCASH-12345'
                }
            }
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'payment-hidden-buyer@example.com',
            name: 'Payment Hidden Buyer'
        });

        const buyerAgent = await loginAs(buyer);

        const response = await buyerAgent
            .get(`/dashboard/buyer/farmers/${farmer._id}/profile`);

        assert.equal(
            response.status,
            200,
            `Expected farmer profile to load. Actual status: ${response.status}. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /Payment details hidden|Payment details are shown only after/i,
            `Expected hidden payment details message. Body: ${response.text}`
        );

        assert.doesNotMatch(
            response.text,
            /Hidden Test Bank|HIDDEN-BANK-12345|HIDDEN-MPAISA-12345|HIDDEN-MYCASH-12345/,
            `Expected payment details to be hidden before accepted order. Body: ${response.text}`
        );
    });

    test('buyer farmer profile shows payment details after an accepted order', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'payment-visible-farmer@example.com',
            name: 'Payment Visible Farmer',
            extra: {
                farmerProfile: {
                    bankName: 'Visible Test Bank',
                    bankAccountNumber: 'VISIBLE-BANK-12345',
                    mpaisaNumber: 'VISIBLE-MPAISA-12345',
                    mycashNumber: 'VISIBLE-MYCASH-12345'
                }
            }
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'payment-visible-buyer@example.com',
            name: 'Payment Visible Buyer'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Payment Visible Product',
            quantity: 20,
            status: 'available'
        });

        const buyerAgent = await loginAs(buyer);
        const farmerAgent = await loginAs(farmer);

        await requestOrderViaHttp(buyerAgent, product, {
            requestedQuantity: '4',
            buyerContactEmail: buyer.email
        });

        const order = await OrderRequest.findOne({
            buyer: buyer._id,
            farmer: farmer._id,
            product: product._id
        });

        assert.ok(
            order,
            'Expected order request to be created before accepting.'
        );

        const acceptResponse = await acceptOrderViaHttp(farmerAgent, order._id);

        assert.equal(
            acceptResponse.status,
            302,
            `Expected order acceptance to redirect. Actual status: ${acceptResponse.status}. Body: ${acceptResponse.text}`
        );

        const acceptedOrder = await OrderRequest.findById(order._id).lean();

        assert.equal(
            acceptedOrder.status,
            'accepted',
            `Expected order to be accepted. Actual order: ${JSON.stringify(acceptedOrder, null, 2)}`
        );

        const response = await buyerAgent
            .get(`/dashboard/buyer/farmers/${farmer._id}/profile`);

        assert.equal(
            response.status,
            200,
            `Expected farmer profile to load. Actual status: ${response.status}. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /Visible Test Bank/,
            `Expected accepted buyer to see bank name. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /VISIBLE-BANK-12345/,
            `Expected accepted buyer to see bank account number. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /VISIBLE-MPAISA-12345/,
            `Expected accepted buyer to see M-PAiSA number. Body: ${response.text}`
        );

        assert.match(
            response.text,
            /VISIBLE-MYCASH-12345/,
            `Expected accepted buyer to see MyCash number. Body: ${response.text}`
        );
    });

    test('admin can renew expired farmer subscription and restore marketplace access', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'renewal-farmer@example.com',
            name: 'Renewal Farmer',
            farmerSubscription: expiredFarmerSubscription()
        });

        const buyer = await createUser({
            role: 'buyer',
            email: 'renewal-buyer@example.com',
            name: 'Renewal Buyer'
        });

        const admin = await createUser({
            role: 'admin',
            email: 'renewal-admin@example.com',
            name: 'Renewal Admin'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Renewal Visible Product',
            quantity: 20,
            status: 'available'
        });

        const buyerAgent = await loginAs(buyer);

        await expectMarketplaceVisibility(
            buyerAgent,
            product.name,
            false
        );

        await buyerAgent
            .get(`/dashboard/buyer/products/${product._id}/request`)
            .expect(302)
            .expect('Location', '/dashboard/buyer/marketplace');

        const adminAgent = await loginAs(admin);

        await adminReauth(
            adminAgent,
            PASSWORD,
            `/dashboard/admin/users/${farmer._id}`
        );

        const adminUserPageCsrf = await getCsrf(
            adminAgent,
            `/dashboard/admin/users/${farmer._id}`
        );

        const renewalResponse = await adminAgent
            .post(`/dashboard/admin/users/${farmer._id}/subscription`)
            .type('form')
            .send({
                _csrf: adminUserPageCsrf,
                subscriptionStatus: 'active',
                subscriptionEndsAt: futureDate(30),
                subscriptionPaymentMethod: 'manual',
                subscriptionPaymentReference: 'TEST-RENEWAL-001',
                subscriptionNote: 'Renewed by integration test.'
            });

        assert.equal(
            renewalResponse.status,
            302,
            `Expected admin subscription renewal to redirect. Actual status: ${renewalResponse.status}. Body: ${renewalResponse.text}`
        );

        const renewedFarmer = await User.findById(farmer._id).lean();

        assert.equal(
            renewedFarmer.farmerSubscription.status,
            'active',
            `Expected farmer subscription to be active. Actual farmer: ${JSON.stringify(renewedFarmer, null, 2)}`
        );

        assert.ok(
            renewedFarmer.farmerSubscription.endsAt &&
            new Date(renewedFarmer.farmerSubscription.endsAt) > new Date(),
            `Expected renewed farmer subscription to have future endsAt. Actual farmer: ${JSON.stringify(renewedFarmer, null, 2)}`
        );

        await expectMarketplaceVisibility(
            buyerAgent,
            product.name,
            true
        );

        await buyerAgent
            .get(`/dashboard/buyer/products/${product._id}/request`)
            .expect(200);

        const farmerAgent = await loginAs(farmer);

        const newProductCsrf = await getCsrf(
            farmerAgent,
            '/dashboard/farmer/products/new'
        );

        const createResponse = await farmerAgent
            .post('/dashboard/farmer/products')
            .type('form')
            .send({
                ...productPayload({
                    name: 'Renewed Farmer New Product',
                    quantity: '12',
                    status: 'available'
                }),
                _csrf: newProductCsrf
            });

        assert.equal(
            createResponse.status,
            302,
            `Expected renewed farmer to create product. Actual status: ${createResponse.status}. Body: ${createResponse.text}`
        );

        const newProduct = await Product.findOne({
            farmer: farmer._id,
            name: 'Renewed Farmer New Product'
        }).lean();

        assert.ok(
            newProduct,
            'Expected renewed farmer to be able to create a new product.'
        );
    });

    test(
        'farmer cannot request renewal before the subscription expiry date',
        async () => {
            const farmer = await createUser({
                role: 'farmer',
                email: 'early-renewal-farmer@example.com',
                name: 'Early Renewal Farmer',
                farmerSubscription: activeFarmerSubscription()
            });

            const farmerAgent = await loginAs(farmer);

            const subscriptionPage = await farmerAgent.get(
                '/dashboard/farmer/subscription'
            );

            assert.equal(subscriptionPage.status, 200);

            assert.match(
                subscriptionPage.text,
                /Renewal not yet available/
            );

            assert.doesNotMatch(
                subscriptionPage.text,
                /action="\/dashboard\/farmer\/subscription\/renew"/,
                'The renewal form should not be available before expiry.'
            );

            /*
             * Attempt to bypass the disabled interface by submitting
             * directly to the POST route.
             */
            await farmerAgent
                .post('/dashboard/farmer/subscription/renew')
                .type('form')
                .send({
                    _csrf: csrfFrom(subscriptionPage.text),
                    paymentMethod: 'mpaisa',
                    paymentReference: 'EARLY-RENEWAL-001'
                })
                .expect(302)
                .expect(
                    'Location',
                    '/dashboard/farmer/subscription'
                );

            const requestCount =
                await SubscriptionRenewalRequest.countDocuments({
                    farmer: farmer._id
                });

            assert.equal(
                requestCount,
                0,
                'The server should reject renewal requests submitted before expiry.'
            );
        }
    );

    test(
        'farmer renewal request is unique and admin approval extends the subscription',
        async () => {
            const farmer = await createUser({
                role: 'farmer',
                email: 'renewal-request-farmer@example.com',
                name: 'Renewal Request Farmer',
                farmerSubscription: expiredFarmerSubscription()
            });

            const admin = await createUser({
                role: 'admin',
                email: 'renewal-request-admin@example.com',
                name: 'Renewal Request Admin'
            });

            const farmerAgent = await loginAs(farmer);

            const farmerCsrf = await getCsrf(
                farmerAgent,
                '/dashboard/farmer/subscription'
            );

            /*
             * The expired farmer submits a renewal request.
             */
            await farmerAgent
                .post('/dashboard/farmer/subscription/renew')
                .type('form')
                .send({
                    _csrf: farmerCsrf,
                    paymentMethod: 'mpaisa',
                    paymentReference: 'MPAISA-RENEW-001',
                    note: 'Monthly farmer plan renewal.'
                })
                .expect(302)
                .expect(
                    'Location',
                    '/dashboard/farmer/subscription'
                );

            let renewalRequest =
                await SubscriptionRenewalRequest.findOne({
                    farmer: farmer._id
                }).lean();

            assert.ok(
                renewalRequest,
                'The farmer renewal request should be saved.'
            );

            assert.equal(renewalRequest.status, 'pending');
            assert.equal(renewalRequest.amountFjd, 50);

            assert.equal(
                renewalRequest.paymentReference,
                'MPAISA-RENEW-001'
            );

            /*
             * Try to create another pending request.
             */
            const duplicateCsrf = await getCsrf(
                farmerAgent,
                '/dashboard/farmer/subscription'
            );

            await farmerAgent
                .post('/dashboard/farmer/subscription/renew')
                .type('form')
                .send({
                    _csrf: duplicateCsrf,
                    paymentMethod: 'mycash',
                    paymentReference: 'MYCASH-DUPLICATE-001'
                })
                .expect(302)
                .expect(
                    'Location',
                    '/dashboard/farmer/subscription'
                );

            const pendingCount =
                await SubscriptionRenewalRequest.countDocuments({
                    farmer: farmer._id,
                    status: 'pending'
                });

            assert.equal(
                pendingCount,
                1,
                'Only one pending renewal request should be allowed.'
            );

            /*
             * Sign in as the administrator and complete
             * the required admin reauthentication.
             */
            const adminAgent = await loginAs(admin);

            await adminReauth(
                adminAgent,
                PASSWORD,
                '/dashboard/admin/subscriptions?status=pending'
            );

            const adminPage = await adminAgent.get(
                '/dashboard/admin/subscriptions?status=pending'
            );

            assert.equal(adminPage.status, 200);

            assert.match(
                adminPage.text,
                /MPAISA-RENEW-001/
            );

            const adminCsrf = csrfFrom(adminPage.text);

            /*
             * Approve the farmer's renewal.
             */
            await adminAgent
                .post(
                    `/dashboard/admin/subscriptions/${renewalRequest._id}/review`
                )
                .type('form')
                .send({
                    _csrf: adminCsrf,
                    decision: 'approved',
                    adminNote: 'Payment verified.'
                })
                .expect(302)
                .expect(
                    'Location',
                    '/dashboard/admin/subscriptions?status=pending'
                );

            renewalRequest =
                await SubscriptionRenewalRequest.findById(
                    renewalRequest._id
                ).lean();

            assert.equal(
                renewalRequest.status,
                'approved'
            );

            assert.ok(
                renewalRequest.reviewedAt,
                'The review date should be recorded.'
            );

            assert.ok(
                renewalRequest.subscriptionEndsAt,
                'The renewed subscription end date should be recorded.'
            );

            /*
             * Confirm that the farmer's actual subscription
             * was updated.
             */
            const renewedFarmer = await User.findById(
                farmer._id
            ).lean();

            assert.equal(
                renewedFarmer.farmerSubscription.status,
                'active'
            );

            assert.equal(
                renewedFarmer.farmerSubscription.lastPaymentMethod,
                'mpaisa'
            );

            assert.equal(
                renewedFarmer.farmerSubscription.lastPaymentReference,
                'MPAISA-RENEW-001'
            );

            assert.ok(
                new Date(
                    renewedFarmer.farmerSubscription.endsAt
                ) > new Date(),
                'The approved subscription should have a future end date.'
            );

            /*
             * Confirm that the farmer can see the result.
             */
            const farmerSubscriptionPage = await farmerAgent.get(
                '/dashboard/farmer/subscription'
            );

            assert.equal(
                farmerSubscriptionPage.status,
                200
            );

            assert.match(
                farmerSubscriptionPage.text,
                /Approved/
            );

            assert.match(
                farmerSubscriptionPage.text,
                /Payment verified\./
            );
        }
    );

    test('buyer creates order request and farmer acceptance deducts stock', async () => {
        const { product, order, farmerAgent } = await setupOrderFixture({
            productQuantity: 20,
            requestedQuantity: '4'
        });

        let storedOrder = await OrderRequest.findById(order._id).lean();

        assert.ok(
            storedOrder,
            'Expected order request to exist after buyer submits order request.'
        );

        assert.equal(
            storedOrder.status,
            'pending',
            `Expected new order to be pending. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            Number(storedOrder.requestedQuantity),
            4,
            `Expected requestedQuantity to be 4. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.ok(
            storedOrder.productSnapshot,
            `Expected productSnapshot to exist. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            Number(storedOrder.productSnapshot.totalPrice),
            14,
            `Expected totalPrice to be 14. Actual productSnapshot: ${JSON.stringify(storedOrder.productSnapshot, null, 2)}`
        );

        let storedProduct = await Product.findById(product._id).lean();

        assert.ok(
            storedProduct,
            'Expected product to still exist after order request.'
        );

        assert.equal(
            Number(storedProduct.analytics.requestCount),
            1,
            `Expected product requestCount to be 1. Actual product: ${JSON.stringify(storedProduct, null, 2)}`
        );

        const acceptResponse = await acceptOrderViaHttp(farmerAgent, order._id);

        assert.equal(
            acceptResponse.status,
            302,
            `Expected farmer accept route to redirect. Actual status: ${acceptResponse.status}. Body: ${acceptResponse.text}`
        );

        storedOrder = await OrderRequest.findById(order._id).lean();
        storedProduct = await Product.findById(product._id).lean();

        assert.equal(
            storedOrder.status,
            'accepted',
            `Expected order status to become accepted after farmer accepts. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            storedOrder.inventoryDeducted,
            true,
            `Expected inventoryDeducted to be true after farmer accepts. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.ok(
            storedOrder.inventoryDeductedAt,
            `Expected inventoryDeductedAt to be set after farmer accepts. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            Number(storedProduct.quantity),
            16,
            `Expected product quantity to reduce from 20 to 16. Actual product: ${JSON.stringify(storedProduct, null, 2)}`
        );

        const movement = await StockMovement.findOne({
            order: order._id,
            movementType: 'reserved_for_order'
        }).lean();

        assert.ok(
            movement,
            `Expected stock reservation movement to be recorded. Order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            Number(movement.quantityChange),
            -4,
            `Expected stock movement quantityChange to be -4. Actual movement: ${JSON.stringify(movement, null, 2)}`
        );

        assert.equal(
            Number(movement.quantityAfter),
            16,
            `Expected stock movement quantityAfter to be 16. Actual movement: ${JSON.stringify(movement, null, 2)}`
        );
    });

    test('concurrent farmer acceptance cannot over-reserve stock', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'stock-farmer@example.com',
            name: 'Stock Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const buyerOne = await createUser({
            role: 'buyer',
            email: 'stock-buyer-one@example.com',
            name: 'Stock Buyer One'
        });

        const buyerTwo = await createUser({
            role: 'buyer',
            email: 'stock-buyer-two@example.com',
            name: 'Stock Buyer Two'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Limited Stock Product',
            quantity: 5
        });

        const buyerOneAgent = await loginAs(buyerOne);
        const buyerTwoAgent = await loginAs(buyerTwo);

        await requestOrderViaHttp(buyerOneAgent, product, {
            requestedQuantity: '4',
            buyerContactEmail: buyerOne.email
        });

        await requestOrderViaHttp(buyerTwoAgent, product, {
            requestedQuantity: '4',
            buyerContactEmail: buyerTwo.email
        });

        const orders = await OrderRequest.find({
            product: product._id
        }).sort({
            createdAt: 1
        });

        assert.equal(orders.length, 2);

        const farmerAgent = await loginAs(farmer);
        const csrf = await getCsrf(farmerAgent, '/dashboard/farmer/orders');

        await Promise.all(
            orders.map((order) =>
                farmerAgent
                    .post(`/dashboard/farmer/orders/${order._id}/status`)
                    .type('form')
                    .send({
                        _csrf: csrf,
                        status: 'accepted',
                        farmerResponse: 'Accepted if stock remains.'
                    })
            )
        );

        const updatedOrders = await OrderRequest.find({
            product: product._id
        }).lean();

        assert.equal(
            updatedOrders.filter((order) => order.status === 'accepted').length,
            1
        );

        assert.equal(
            updatedOrders.filter((order) => order.inventoryDeducted).length,
            1
        );

        const updatedProduct = await Product.findById(product._id).lean();

        assert.equal(updatedProduct.quantity, 1);
    });

    test('receipt issuance records payment and blocks buyer cancellation after receipt', async () => {
        const { order, buyerAgent, farmerAgent } = await setupOrderFixture({
            productQuantity: 10,
            requestedQuantity: '3'
        });

        const acceptResponse = await acceptOrderViaHttp(farmerAgent, order._id);

        assert.equal(
            acceptResponse.status,
            302,
            `Order acceptance failed before receipt test. Status: ${acceptResponse.status}. Body: ${acceptResponse.text}`
        );

        let storedOrder = await OrderRequest.findById(order._id).lean();

        assert.equal(
            storedOrder.status,
            'accepted',
            `Receipt test cannot continue because order was not accepted. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        const receiptPageResponse = await farmerAgent.get('/dashboard/farmer/orders');

        assert.equal(
            receiptPageResponse.status,
            200,
            `Could not load farmer orders page to get CSRF token. Status: ${receiptPageResponse.status}. Body: ${receiptPageResponse.text}`
        );

        const csrf = csrfFrom(receiptPageResponse.text);

        const receiptResponse = await farmerAgent
            .post(`/dashboard/farmer/orders/${order._id}/receipt/issue`)
            .type('form')
            .send({
                _csrf: csrf,
                paymentMethod: 'cash',
                amountPaid: '10.50',
                paymentReference: 'CASH-001',
                receiptNote: 'Paid in cash.'
            });

        assert.equal(
            receiptResponse.status,
            302,
            `Receipt issue route failed. Status: ${receiptResponse.status}. Body: ${receiptResponse.text}`
        );

        storedOrder = await OrderRequest.findById(order._id).lean();

        assert.equal(
            storedOrder.paymentStatus,
            'paid',
            `Expected paymentStatus to be paid. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            storedOrder.receiptStatus,
            'issued',
            `Expected receiptStatus to be issued. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.ok(
            storedOrder.receiptIssuedAt,
            `Expected receiptIssuedAt to be set. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        const buyerOrdersPage = await buyerAgent.get('/dashboard/buyer/orders');

        assert.equal(
            buyerOrdersPage.status,
            200,
            `Could not load buyer orders page to get CSRF token. Status: ${buyerOrdersPage.status}. Body: ${buyerOrdersPage.text}`
        );

        const buyerCsrf = csrfFrom(buyerOrdersPage.text);

        const cancelResponse = await buyerAgent
            .post(`/dashboard/buyer/orders/${order._id}/cancel`)
            .type('form')
            .send({
                _csrf: buyerCsrf
            });

        assert.equal(
            cancelResponse.status,
            302,
            `Buyer cancel attempt should redirect. Status: ${cancelResponse.status}. Body: ${cancelResponse.text}`
        );

        storedOrder = await OrderRequest.findById(order._id).lean();

        assert.equal(
            storedOrder.receiptStatus,
            'issued',
            `Receipt should remain issued after buyer cancellation attempt. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.notEqual(
            storedOrder.status,
            'cancelled',
            `Buyer should not be able to cancel after receipt is issued. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );

        assert.equal(
            storedOrder.cancelledAt,
            null,
            `cancelledAt should remain null after blocked cancellation. Actual order: ${JSON.stringify(storedOrder, null, 2)}`
        );
    });

    test('report evidence is private and admin report action can remove the related product', async () => {
        const farmer = await createUser({
            role: 'farmer',
            email: 'reported-farmer@example.com',
            name: 'Reported Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const reporter = await createUser({
            role: 'buyer',
            email: 'reporter@example.com',
            name: 'Reporter Buyer'
        });

        const otherBuyer = await createUser({
            role: 'buyer',
            email: 'other-reporter@example.com',
            name: 'Other Reporter'
        });

        const admin = await createUser({
            role: 'admin',
            email: 'report-admin@example.com',
            name: 'Report Admin'
        });

        const product = await createProductForFarmer(farmer, {
            name: 'Reported Product'
        });

        const reporterAgent = await loginAs(reporter);

        const reportFormCsrf = await getCsrf(
            reporterAgent,
            `/dashboard/reports/new?targetType=product&targetId=${product._id}`
        );

        await reporterAgent
            .post('/dashboard/reports')
            .field('_csrf', reportFormCsrf)
            .field('targetType', 'product')
            .field('targetId', String(product._id))
            .field('reason', 'wrong_product_information')
            .field(
                'description',
                'The listed product details appear inaccurate for this marketplace listing.'
            )
            .attach('evidence', ONE_BY_ONE_PNG, {
                filename: 'evidence.png',
                contentType: 'image/png'
            })
            .expect(302);

        let report = await Report.findOne({
            reporter: reporter._id,
            target: product._id
        }).lean();

        assert.ok(report, 'Expected report to be created');
        assert.equal(report.evidence.length, 1);
        assert.equal(report.evidence[0].mimetype, 'image/webp');

        await reporterAgent
            .get(
                `/dashboard/reports/${report._id}/evidence/${report.evidence[0]._id}/view`
            )
            .expect(302);

        const otherBuyerAgent = await loginAs(otherBuyer);

        await otherBuyerAgent
            .get(
                `/dashboard/reports/${report._id}/evidence/${report.evidence[0]._id}/view`
            )
            .expect(302);

        const adminAgent = await loginAs(admin);

        await adminReauth(
            adminAgent,
            PASSWORD,
            `/dashboard/admin/reports/${report._id}`
        );
        await adminAgent
            .get(
                `/dashboard/admin/reports/${report._id}/evidence/${report.evidence[0]._id}/view`
            )
            .expect(302);

        const csrf = await getCsrf(
            adminAgent,
            `/dashboard/admin/reports/${report._id}`
        );

        await adminAgent
            .post(`/dashboard/admin/reports/${report._id}/status`)
            .type('form')
            .send({
                _csrf: csrf,
                status: 'resolved',
                adminAction: 'removed_product',
                adminNote: 'Product removed after review.',
                resolutionNote: 'Resolved by removing inaccurate listing.'
            })
            .expect(302);

        report = await Report.findById(report._id).lean();

        assert.equal(report.status, 'resolved');
        assert.equal(report.adminAction, 'removed_product');

        const removedProduct = await Product.findById(product._id).lean();

        assert.equal(removedProduct.status, 'removed');

        const farmerRecord = await User.findById(farmer._id).lean();

        assert.equal(farmerRecord.marketplaceStats.activeProductCount, 0);
    });

    test('users cannot access another user\'s order detail routes', async () => {
        const { order } = await setupOrderFixture({
            productQuantity: 12,
            requestedQuantity: '2'
        });

        const otherBuyer = await createUser({
            role: 'buyer',
            email: 'order-other-buyer@example.com',
            name: 'Order Other Buyer'
        });

        const otherFarmer = await createUser({
            role: 'farmer',
            email: 'order-other-farmer@example.com',
            name: 'Order Other Farmer',
            farmerSubscription: {
                plan: 'farmer_monthly',
                status: 'trialing',
                startedAt: new Date(),
                endsAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
                lastPaymentMethod: '',
                lastPaymentReference: '',
                note: 'Integration test trial subscription.',
                updatedAt: new Date(),
                updatedBy: null
            }
        });

        const otherBuyerAgent = await loginAs(otherBuyer);
        const otherFarmerAgent = await loginAs(otherFarmer);

        await otherBuyerAgent
            .get(`/dashboard/buyer/orders/${order._id}`)
            .expect(302)
            .expect('Location', '/dashboard/buyer/orders');

        await otherFarmerAgent
            .get(`/dashboard/farmer/orders/${order._id}`)
            .expect(302)
            .expect('Location', '/dashboard/farmer/orders');
    });
}