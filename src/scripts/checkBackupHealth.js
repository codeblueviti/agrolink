require('dotenv').config();

const { backupConfig, assertBackupConfig } = require('../config/backupConfig');
const {
    getBackupObject,
    listAllObjects
} = require('../services/backupStorageService');

function numberEnv(value, defaultValue) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : defaultValue;
}

function booleanEnv(value, defaultValue = false) {
    if (value === undefined || value === null || value === '') {
        return defaultValue;
    }

    return ['1', 'true', 'yes', 'on'].includes(
        String(value).trim().toLowerCase()
    );
}

const healthConfig = {
    maxBackupAgeHours: Math.max(
        1,
        numberEnv(process.env.BACKUP_HEALTH_MAX_BACKUP_AGE_HOURS, 30)
    ),
    maxRestoreTestAgeHours: Math.max(
        1,
        numberEnv(process.env.BACKUP_HEALTH_MAX_RESTORE_TEST_AGE_HOURS, 720)
    ),
    requireUploadObjectCopy: booleanEnv(
        process.env.BACKUP_HEALTH_REQUIRE_UPLOAD_OBJECT_COPY,
        true
    ),
    requireRestoreTest: booleanEnv(
        process.env.BACKUP_HEALTH_REQUIRE_RESTORE_TEST,
        false
    )
};

function log(level, message, details = {}) {
    process.stdout.write(
        `${JSON.stringify({
            timestamp: new Date().toISOString(),
            service: backupConfig.appName,
            environment: process.env.NODE_ENV || 'backup-health',
            level,
            message,
            ...details
        })}\n`
    );
}

function ageHours(dateValue) {
    const timestamp = new Date(dateValue).getTime();

    if (!Number.isFinite(timestamp)) {
        return Infinity;
    }

    return (Date.now() - timestamp) / (1000 * 60 * 60);
}

async function readObjectText(key) {
    const object = await getBackupObject(key);

    if (object.Body && typeof object.Body.transformToString === 'function') {
        return object.Body.transformToString();
    }

    const chunks = [];

    for await (const chunk of object.Body) {
        chunks.push(Buffer.from(chunk));
    }

    return Buffer.concat(chunks).toString('utf8');
}

async function readJsonObject(key) {
    return JSON.parse(await readObjectText(key));
}

async function listLatestManifestObjects(limit = 20) {
    const objects = await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${backupConfig.manifestPrefix}/manifests/`
    });

    return objects
        .filter((object) => object.Key.endsWith('.manifest.json'))
        .sort((a, b) => {
            const aTime = a.LastModified
                ? new Date(a.LastModified).getTime()
                : 0;
            const bTime = b.LastModified
                ? new Date(b.LastModified).getTime()
                : 0;

            return bTime - aTime;
        })
        .slice(0, limit);
}

async function listLatestRestoreTestObjects(limit = 20) {
    const objects = await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${backupConfig.manifestPrefix}/restore-tests/`
    });

    return objects
        .filter((object) => object.Key.endsWith('.restore-test.json'))
        .sort((a, b) => {
            const aTime = a.LastModified
                ? new Date(a.LastModified).getTime()
                : 0;
            const bTime = b.LastModified
                ? new Date(b.LastModified).getTime()
                : 0;

            return bTime - aTime;
        })
        .slice(0, limit);
}

async function checkBucketReachability() {
    /*
     * This uses a prefix that should normally return zero objects.
     * It confirms the app can reach/list both buckets without listing the whole upload bucket.
     */
    await listAllObjects({
        bucket: backupConfig.uploadBucket,
        prefix: '__agrolink-health-check__/nonexistent/'
    });

    await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${backupConfig.manifestPrefix}/manifests/`
    });
}

function evaluateLatestManifest(manifest, manifestKey) {
    const issues = [];
    const warnings = [];
    const completedAt =
        manifest.completedAtUtc ||
        manifest.createdAtUtc;

    const backupAge = ageHours(completedAt);

    if (!manifest.database?.key) {
        issues.push('Latest backup manifest does not contain a database backup key.');
    }

    if (!manifest.database?.sha256) {
        issues.push('Latest backup manifest does not contain a database checksum.');
    }

    if (backupAge > healthConfig.maxBackupAgeHours) {
        issues.push(
            `Latest backup is too old: ${backupAge.toFixed(
                1
            )} hours old. Maximum allowed is ${healthConfig.maxBackupAgeHours} hours.`
        );
    }

    if (!manifest.uploadInventory?.key) {
        warnings.push('Latest backup has no upload inventory.');
    }

    if (
        healthConfig.requireUploadObjectCopy &&
        !manifest.uploadObjectCopy?.enabled
    ) {
        issues.push(
            'Latest backup did not copy uploaded files. Set BACKUP_COPY_UPLOAD_OBJECTS=true for production backups.'
        );
    }

    return {
        manifestKey,
        backupName: manifest.backupName || '',
        completedAt,
        backupAgeHours: Number(backupAge.toFixed(2)),
        databaseKey: manifest.database?.key || '',
        databaseBytes: manifest.database?.bytes || 0,
        uploadInventoryObjectCount:
            manifest.uploadInventory?.objectCount || 0,
        uploadObjectCopyEnabled:
            Boolean(manifest.uploadObjectCopy?.enabled),
        uploadObjectsCopied:
            manifest.uploadObjectCopy?.copiedCount || 0,
        issues,
        warnings
    };
}

function evaluateRestoreReport(report, reportKey) {
    const issues = [];
    const testedAt = report.testedAtUtc;
    const restoreAge = ageHours(testedAt);

    if (report.status !== 'passed') {
        issues.push('Latest restore test did not pass.');
    }

    if (restoreAge > healthConfig.maxRestoreTestAgeHours) {
        issues.push(
            `Latest restore test is too old: ${restoreAge.toFixed(
                1
            )} hours old. Maximum allowed is ${healthConfig.maxRestoreTestAgeHours} hours.`
        );
    }

    return {
        reportKey,
        backupName: report.backupName || '',
        testedAtUtc: testedAt || '',
        restoreAgeHours: Number(restoreAge.toFixed(2)),
        status: report.status || '',
        restoredDatabaseName: report.restoredDatabaseName || '',
        uploadObjectCopyEnabled:
            Boolean(report.uploadObjectCopyEnabled),
        restoredUploadObjects:
            report.restoredUploadObjects?.restoredCount || 0,
        issues
    };
}

async function main() {
    assertBackupConfig();

    const issues = [];
    const warnings = [];

    await checkBucketReachability();

    const manifestObjects = await listLatestManifestObjects();

    if (!manifestObjects.length) {
        issues.push('No backup manifests found. Run npm run backup first.');

        log('error', 'AgroLink backup health check failed.', {
            event: 'backup_health.failed',
            issues,
            warnings
        });

        process.exitCode = 1;
        return;
    }

    const latestManifestObject = manifestObjects[0];
    const latestManifest = await readJsonObject(latestManifestObject.Key);
    const manifestHealth = evaluateLatestManifest(
        latestManifest,
        latestManifestObject.Key
    );

    issues.push(...manifestHealth.issues);
    warnings.push(...manifestHealth.warnings);

    const restoreObjects = await listLatestRestoreTestObjects();
    let restoreHealth = null;

    if (restoreObjects.length) {
        const latestRestoreObject = restoreObjects[0];
        const latestRestoreReport = await readJsonObject(
            latestRestoreObject.Key
        );

        restoreHealth = evaluateRestoreReport(
            latestRestoreReport,
            latestRestoreObject.Key
        );

        issues.push(...restoreHealth.issues);
    } else if (healthConfig.requireRestoreTest) {
        issues.push(
            'No restore-test reports found. Run npm run restore:test.'
        );
    } else {
        warnings.push(
            'No restore-test reports found yet. This is allowed because BACKUP_HEALTH_REQUIRE_RESTORE_TEST=false.'
        );
    }

    const payload = {
        event:
            issues.length > 0
                ? 'backup_health.failed'
                : 'backup_health.passed',
        backupBucket: backupConfig.backupBucket,
        uploadBucket: backupConfig.uploadBucket,
        manifestPrefix: backupConfig.manifestPrefix,
        latestBackup: manifestHealth,
        latestRestoreTest: restoreHealth,
        manifestCountChecked: manifestObjects.length,
        restoreReportCountChecked: restoreObjects.length,
        issues,
        warnings
    };

    if (issues.length > 0) {
        log('error', 'AgroLink backup health check failed.', payload);
        process.exitCode = 1;
        return;
    }

    if (warnings.length > 0) {
        log('warn', 'AgroLink backup health check passed with warnings.', payload);
        return;
    }

    log('info', 'AgroLink backup health check passed.', payload);
}

main().catch((error) => {
    log('error', 'AgroLink backup health check crashed.', {
        event: 'backup_health.crashed',
        error: error.message,
        stack: error.stack
    });

    process.exitCode = 1;
});