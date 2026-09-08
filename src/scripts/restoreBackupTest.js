require('dotenv').config();

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { backupConfig, assertRestoreTestConfig } = require('../config/backupConfig');
const {
    getBackupObject,
    listAllObjects,
    putBackupObject,
    copyBackupObjectToUpload
} = require('../services/backupStorageService');

function log(level, message, details = {}) {
    process.stdout.write(`${JSON.stringify({
        timestamp: new Date().toISOString(),
        service: backupConfig.appName,
        environment: process.env.NODE_ENV || 'restore-test',
        level,
        message,
        ...details
    })}\n`);
}

function parseArgs(argv) {
    const args = {};

    for (let i = 0; i < argv.length; i += 1) {
        const arg = argv[i];

        if (arg === '--manifest-key') {
            args.manifestKey = argv[i + 1];
            i += 1;
        }
    }

    return args;
}

function runCommand(command, args, options = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, {
            stdio: ['ignore', 'pipe', 'pipe'],
            shell: false,
            ...options
        });

        let stderr = '';

        child.stdout.on('data', (chunk) => {
            if (options.pipeStdout) {
                process.stdout.write(chunk);
            }
        });

        child.stderr.on('data', (chunk) => {
            stderr += chunk.toString();
        });

        child.on('error', reject);
        child.on('close', (code) => {
            if (code === 0) {
                resolve();
                return;
            }

            reject(new Error(`${command} failed with exit code ${code}: ${stderr.slice(-2000)}`));
        });
    });
}

function commandExists(name) {
    const command = process.platform === 'win32' ? 'where' : 'command';
    const args = process.platform === 'win32' ? [name] : ['-v', name];

    return new Promise((resolve) => {
        const child = spawn(command, args, {
            stdio: 'ignore',
            shell: process.platform !== 'win32'
        });

        child.on('close', (code) => resolve(code === 0));
        child.on('error', () => resolve(false));
    });
}

function getDatabaseNameFromMongoUri(uri) {
    const withoutQuery = String(uri || '').split('?', 1)[0];
    const lastSlash = withoutQuery.lastIndexOf('/');

    if (lastSlash < 0 || lastSlash === withoutQuery.length - 1) {
        return '';
    }

    return decodeURIComponent(withoutQuery.slice(lastSlash + 1));
}

function assertSafeRestoreUri() {
    if (backupConfig.restoreTestMongoUri === backupConfig.mongoUri) {
        throw new Error('RESTORE_TEST_MONGODB_URI must not equal MONGODB_URI.');
    }

    const restoreDatabaseName = getDatabaseNameFromMongoUri(backupConfig.restoreTestMongoUri);

    if (!restoreDatabaseName) {
        throw new Error('RESTORE_TEST_MONGODB_URI must include a database name.');
    }

    if (!/(test|restore|sandbox)/i.test(restoreDatabaseName)) {
        throw new Error(`Refusing restore into database "${restoreDatabaseName}". Use a database name containing test, restore, or sandbox.`);
    }
}

async function ensureDirectory(directory) {
    await fsp.mkdir(directory, { recursive: true });
}

async function streamToFile(body, destinationPath) {
    await ensureDirectory(path.dirname(destinationPath));

    if (body && typeof body.pipe === 'function') {
        await new Promise((resolve, reject) => {
            const output = fs.createWriteStream(destinationPath);
            body.pipe(output);
            body.on('error', reject);
            output.on('error', reject);
            output.on('finish', resolve);
        });
        return;
    }

    const bytes = await body.transformToByteArray();
    await fsp.writeFile(destinationPath, Buffer.from(bytes));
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

async function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);

        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

async function getLatestManifestKey() {
    const objects = await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${backupConfig.manifestPrefix}/manifests/`
    });

    const manifests = objects
        .filter((object) => object.Key.endsWith('.manifest.json'))
        .sort((a, b) => {
            const aTime = a.LastModified ? new Date(a.LastModified).getTime() : 0;
            const bTime = b.LastModified ? new Date(b.LastModified).getTime() : 0;
            return bTime - aTime;
        });

    if (!manifests.length) {
        throw new Error('No backup manifests found. Run npm run backup first.');
    }

    return manifests[0].Key;
}

function removeTrailingSlash(value = '') {
    return String(value || '').replace(/\/+$/g, '');
}

function restoreDestinationKeyForUploadObject({ snapshotPrefix, sourceKey, manifest }) {
    const normalizedSnapshotPrefix = removeTrailingSlash(snapshotPrefix);
    const prefixWithSlash = `${normalizedSnapshotPrefix}/`;

    if (!sourceKey.startsWith(prefixWithSlash)) {
        throw new Error(`Backup upload object ${sourceKey} is outside expected snapshot prefix ${normalizedSnapshotPrefix}.`);
    }

    const originalUploadKey = sourceKey.slice(prefixWithSlash.length);

    if (!originalUploadKey) {
        throw new Error(`Backup upload object ${sourceKey} does not contain an original upload key.`);
    }

    return {
        originalUploadKey,
        destinationKey: `${backupConfig.restoreTestUploadPrefix}/${manifest.backupName}/${originalUploadKey}`
    };
}

async function restoreUploadObjectsFromBackup(manifest) {
    if (!backupConfig.restoreTestUploadObjects) {
        return {
            enabled: false,
            restoredCount: 0,
            restoredBytes: 0,
            destinationPrefix: ''
        };
    }

    if (!manifest.uploadObjectCopy?.enabled) {
        throw new Error('This backup manifest does not contain copied upload objects. Run a backup with BACKUP_COPY_UPLOAD_OBJECTS=true first.');
    }

    const snapshotPrefix = removeTrailingSlash(manifest.uploadObjectCopy.prefix);

    if (!snapshotPrefix) {
        throw new Error('Backup manifest is missing uploadObjectCopy.prefix.');
    }

    const objects = await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${snapshotPrefix}/`
    });

    const expectedCount = manifest.uploadObjectCopy.copiedCount || 0;

    if (expectedCount && objects.length !== expectedCount) {
        throw new Error(`Upload restore object count mismatch. Manifest expected ${expectedCount}, but backup bucket listed ${objects.length}.`);
    }

    let restoredCount = 0;
    let restoredBytes = 0;

    for (let i = 0; i < objects.length; i += backupConfig.restoreUploadBatchLimit) {
        const batch = objects.slice(i, i + backupConfig.restoreUploadBatchLimit);

        for (const object of batch) {
            const { originalUploadKey, destinationKey } = restoreDestinationKeyForUploadObject({
                snapshotPrefix,
                sourceKey: object.Key,
                manifest
            });

            await copyBackupObjectToUpload({
                sourceKey: object.Key,
                destinationKey,
                metadata: {
                    backupName: manifest.backupName,
                    restoreTest: 'true',
                    originalUploadKey
                }
            });

            restoredCount += 1;
            restoredBytes += object.Size || 0;
        }

        log('info', 'Restored upload objects from backup snapshot.', {
            event: 'restore_test.upload_restore.progress',
            restoredCount,
            totalCount: objects.length
        });
    }

    const destinationPrefix = `${backupConfig.restoreTestUploadPrefix}/${manifest.backupName}`;

    return {
        enabled: true,
        restoredCount,
        restoredBytes,
        destinationBucket: backupConfig.uploadBucket,
        destinationPrefix
    };
}

async function main() {
    assertRestoreTestConfig();
    assertSafeRestoreUri();

    if (!(await commandExists('mongorestore'))) {
        throw new Error('mongorestore was not found in PATH. Install MongoDB Database Tools on the restore-test machine.');
    }

    const args = parseArgs(process.argv.slice(2));
    const manifestKey = args.manifestKey || backupConfig.restoreTestManifestKey || await getLatestManifestKey();
    const workDir = path.resolve(backupConfig.workDir, 'restore-tests', Date.now().toString());
    const databaseArchivePath = path.join(workDir, 'mongodb.archive.gz');
    const manifestPath = path.join(workDir, 'manifest.json');

    log('info', 'Starting AgroLink restore test.', {
        event: 'restore_test.started',
        manifestKey
    });

    const manifestText = await readObjectText(manifestKey);
    const manifest = JSON.parse(manifestText);

    await ensureDirectory(workDir);
    await fsp.writeFile(manifestPath, JSON.stringify(manifest, null, 2));

    const dbObject = await getBackupObject(manifest.database.key);
    await streamToFile(dbObject.Body, databaseArchivePath);

    const actualSha256 = await sha256File(databaseArchivePath);

    if (actualSha256 !== manifest.database.sha256) {
        throw new Error('Downloaded MongoDB backup checksum does not match manifest.');
    }

    const sourceDatabaseName = manifest.database?.name || backupConfig.mongoDatabaseName;
    const restoreDatabaseName = backupConfig.restoreTestDatabaseName;

    if (!sourceDatabaseName) {
        throw new Error('Backup manifest does not include a source database name.');
    }

    await runCommand('mongorestore', [
        '--uri', backupConfig.restoreTestMongoUri,
        `--archive=${databaseArchivePath}`,
        '--gzip',
        `--nsInclude=${sourceDatabaseName}.*`,
        `--nsFrom=${sourceDatabaseName}.*`,
        `--nsTo=${restoreDatabaseName}.*`,
        '--drop'
    ]);
    const restoredUploadObjects = await restoreUploadObjectsFromBackup(manifest);
    const report = {
        app: backupConfig.appName,
        backupName: manifest.backupName,
        manifestKey,
        testedAtUtc: new Date().toISOString(),
        status: 'passed',
        restoredDatabaseName: getDatabaseNameFromMongoUri(backupConfig.restoreTestMongoUri),
        databaseSha256: actualSha256,
        uploadInventoryObjectCount: manifest.uploadInventory?.objectCount || 0,
        uploadObjectCopyEnabled: Boolean(manifest.uploadObjectCopy?.enabled),
        restoredUploadObjects
    };

    const reportKey = `${backupConfig.manifestPrefix}/restore-tests/${manifest.backupName}/${report.testedAtUtc.replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z')}.restore-test.json`;

    const reportBody = JSON.stringify(report, null, 2);
    const reportBodyBuffer = Buffer.from(reportBody, 'utf8');

    await putBackupObject({
        key: reportKey,
        body: reportBodyBuffer,
        contentType: 'application/json',
        contentLength: reportBodyBuffer.length,
        metadata: {
            backupName: manifest.backupName,
            backupType: 'restore-test-report',
            status: report.status
        }
    });

    log('info', 'AgroLink restore test completed.', {
        event: 'restore_test.completed',
        backupName: manifest.backupName,
        reportKey,
        restoredDatabaseName: report.restoredDatabaseName,
        restoredUploadObjects: restoredUploadObjects.restoredCount || 0,
        restoredUploadDestinationPrefix: restoredUploadObjects.destinationPrefix || ''
    });
}

main().catch((error) => {
    log('error', 'AgroLink restore test failed.', {
        event: 'restore_test.failed',
        error: error.message,
        stack: error.stack
    });
    process.exitCode = 1;
});