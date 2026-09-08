require('dotenv').config();

function booleanEnv(value, defaultValue = false) {
    if (value === undefined || value === null || value === '') return defaultValue;
    return ['1', 'true', 'yes', 'on'].includes(String(value).trim().toLowerCase());
}

function numberEnv(value, defaultValue) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

function normalizePrefix(value, fallback) {
    const normalized = String(value || fallback || '')
        .trim()
        .replace(/^\/+|\/+$/g, '');

    return normalized || fallback;
}
function getDatabaseNameFromMongoUri(uri) {
    const withoutQuery = String(uri || '').split('?', 1)[0];
    const lastSlash = withoutQuery.lastIndexOf('/');

    if (lastSlash < 0 || lastSlash === withoutQuery.length - 1) {
        return '';
    }

    return decodeURIComponent(withoutQuery.slice(lastSlash + 1));
}

function validateDatabaseName(value, sourceName) {
    const name = String(value || '').trim();

    if (!name) return '';

    if (/[\\/."$*<>:|?]/.test(name) || /\s/.test(name)) {
        throw new Error(`${sourceName} contains an invalid MongoDB database name: ${name}`);
    }

    return name;
}

const mongoUriDatabaseName = validateDatabaseName(
    getDatabaseNameFromMongoUri(process.env.MONGODB_URI),
    'MONGODB_URI database name'
);

const explicitMongoDatabaseName = validateDatabaseName(
    process.env.MONGODB_DB_NAME,
    'MONGODB_DB_NAME'
);

if (explicitMongoDatabaseName && mongoUriDatabaseName && explicitMongoDatabaseName !== mongoUriDatabaseName) {
    throw new Error(
        `MONGODB_DB_NAME (${explicitMongoDatabaseName}) must match the database name inside MONGODB_URI (${mongoUriDatabaseName}).`
    );
}


function normalizeObjectLockMode(value = '') {
    const normalized = String(value || '').trim().toUpperCase();

    if (!normalized) return '';

    if (!['GOVERNANCE', 'COMPLIANCE'].includes(normalized)) {
        throw new Error('BACKUP_OBJECT_LOCK_MODE must be GOVERNANCE, COMPLIANCE, or blank.');
    }

    return normalized;
}

const backupConfig = {
    appName: process.env.APP_NAME || 'AgroLink',
    mongoUri: process.env.MONGODB_URI || '',
    restoreTestMongoUri: process.env.RESTORE_TEST_MONGODB_URI || '',
    restoreTestDatabaseName: validateDatabaseName(
        getDatabaseNameFromMongoUri(process.env.RESTORE_TEST_MONGODB_URI),
        'RESTORE_TEST_MONGODB_URI database name'
    ),
    workDir: process.env.BACKUP_WORK_DIR || 'backups/work',
    retentionCount: Math.max(0, Math.floor(numberEnv(process.env.BACKUP_RETENTION_COUNT, 0))),
    retainLocalDays: Math.max(0, Math.floor(numberEnv(process.env.BACKUP_RETAIN_LOCAL_DAYS, 3))),
    backupBucket: process.env.E2_BUCKET_BACKUPS || '',
    uploadBucket: process.env.E2_BUCKET_UPLOADS || '',
    manifestPrefix: normalizePrefix(process.env.BACKUP_MANIFEST_PREFIX, 'agrolink-backups'),
    copyUploadObjects: booleanEnv(process.env.BACKUP_COPY_UPLOAD_OBJECTS, false),
    uploadInventoryEnabled: booleanEnv(process.env.BACKUP_UPLOAD_INVENTORY, true),
    uploadCopyBatchLimit: Math.max(1, Math.floor(numberEnv(process.env.BACKUP_UPLOAD_COPY_BATCH_LIMIT, 250))),
    objectLockMode: normalizeObjectLockMode(process.env.BACKUP_OBJECT_LOCK_MODE),
    objectLockDays: Math.max(0, Math.floor(numberEnv(process.env.BACKUP_OBJECT_LOCK_DAYS, 30))),
    requireObjectLock: booleanEnv(process.env.BACKUP_REQUIRE_OBJECT_LOCK, false),
    restoreTestManifestKey: process.env.RESTORE_TEST_BACKUP_MANIFEST_KEY || '',
    restoreTestUploadObjects: booleanEnv(process.env.RESTORE_TEST_UPLOAD_OBJECTS, false),
    restoreTestUploadPrefix: normalizePrefix(process.env.RESTORE_TEST_UPLOAD_PREFIX, 'restore-tests/uploads'),
    restoreUploadBatchLimit: Math.max(1, Math.floor(numberEnv(process.env.RESTORE_UPLOAD_BATCH_LIMIT, 250))),
    mongoDatabaseName: explicitMongoDatabaseName || mongoUriDatabaseName,
};

function assertBackupConfig() {
    const missing = [];

    if (!backupConfig.mongoUri) missing.push('MONGODB_URI');

    if (!backupConfig.mongoDatabaseName) {
        missing.push('MONGODB_DB_NAME or database name inside MONGODB_URI');
    }

    if (!process.env.E2_ENDPOINT) missing.push('E2_ENDPOINT');
    if (!process.env.E2_ACCESS_KEY_ID) missing.push('E2_ACCESS_KEY_ID');
    if (!process.env.E2_SECRET_ACCESS_KEY) missing.push('E2_SECRET_ACCESS_KEY');
    if (!backupConfig.backupBucket) missing.push('E2_BUCKET_BACKUPS');
    if (!backupConfig.uploadBucket) missing.push('E2_BUCKET_UPLOADS');

    if (backupConfig.requireObjectLock && !backupConfig.objectLockMode) {
        missing.push('BACKUP_OBJECT_LOCK_MODE');
    }

    if (missing.length) {
        throw new Error(`Missing backup configuration: ${missing.join(', ')}`);
    }
}

function assertRestoreTestConfig() {
    assertBackupConfig();

    if (!backupConfig.restoreTestMongoUri) {
        throw new Error('RESTORE_TEST_MONGODB_URI is required for restore testing.');
    }

    if (backupConfig.restoreTestMongoUri === backupConfig.mongoUri) {
        throw new Error('RESTORE_TEST_MONGODB_URI must not equal MONGODB_URI.');
    }
}

module.exports = {
    backupConfig,
    assertBackupConfig,
    assertRestoreTestConfig
};