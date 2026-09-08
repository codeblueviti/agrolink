require('dotenv').config();

const fs = require('fs');
const fsp = require('fs/promises');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const { backupConfig, assertBackupConfig } = require('../config/backupConfig');
const {
    putBackupObject,
    listAllObjects,
    copyUploadObjectToBackup,
    deleteBackupKeys
} = require('../services/backupStorageService');

function log(level, message, details = {}) {
    process.stdout.write(`${JSON.stringify({
        timestamp: new Date().toISOString(),
        service: backupConfig.appName,
        environment: process.env.NODE_ENV || 'backup',
        level,
        message,
        ...details
    })}\n`);
}

function fail(message, details = {}) {
    log('error', message, details);
    process.exitCode = 1;
}

function formatTimestamp(date = new Date()) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

function backupDatePrefix(date = new Date()) {
    const year = date.getUTCFullYear();
    const month = String(date.getUTCMonth() + 1).padStart(2, '0');
    const day = String(date.getUTCDate()).padStart(2, '0');

    return `${year}/${month}/${day}`;
}

async function ensureDirectory(directory) {
    await fsp.mkdir(directory, { recursive: true });
}

async function removeDirectory(directory) {
    await fsp.rm(directory, { recursive: true, force: true });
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

async function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = fs.createReadStream(filePath);

        stream.on('data', (chunk) => hash.update(chunk));
        stream.on('error', reject);
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

async function sha256String(value) {
    return crypto
        .createHash('sha256')
        .update(value)
        .digest('hex');
}

async function fileSize(filePath) {
    return (await fsp.stat(filePath)).size;
}

async function getGitCommit() {
    try {
        const { execFile } = require('child_process');
        return await new Promise((resolve) => {
            execFile('git', ['rev-parse', 'HEAD'], (error, stdout) => {
                if (error) {
                    resolve('');
                    return;
                }

                resolve(String(stdout || '').trim());
            });
        });
    } catch {
        return '';
    }
}

function manifestKeyForBackup(date, backupName) {
    return `${backupConfig.manifestPrefix}/manifests/${backupDatePrefix(date)}/${backupName}.manifest.json`;
}

function databaseKeyForBackup(date, backupName) {
    return `${backupConfig.manifestPrefix}/mongodb/${backupDatePrefix(date)}/${backupName}/mongodb.archive.gz`;
}

function inventoryKeyForBackup(date, backupName) {
    return `${backupConfig.manifestPrefix}/object-inventory/${backupDatePrefix(date)}/${backupName}.uploads.jsonl`;
}

function uploadSnapshotPrefixForBackup(date, backupName) {
    return `${backupConfig.manifestPrefix}/upload-snapshots/${backupDatePrefix(date)}/${backupName}`;
}

async function uploadFileToBackup({ localPath, key, contentType, metadata = {} }) {
    const contentLength = await fileSize(localPath);

    await putBackupObject({
        key,
        body: fs.createReadStream(localPath),
        contentType,
        metadata,
        contentLength
    });
}

function inventoryLineForObject(object) {
    return JSON.stringify({
        key: object.Key,
        size: object.Size || 0,
        lastModified: object.LastModified ? new Date(object.LastModified).toISOString() : null,
        etag: object.ETag || ''
    });
}

async function buildUploadInventory() {
    if (!backupConfig.uploadInventoryEnabled) {
        return {
            enabled: false,
            objectCount: 0,
            totalBytes: 0,
            body: '',
            sha256: '',
            key: ''
        };
    }

    const objects = await listAllObjects({
        bucket: backupConfig.uploadBucket,
        prefix: ''
    });

    let totalBytes = 0;
    const lines = objects.map((object) => {
        totalBytes += object.Size || 0;
        return inventoryLineForObject(object);
    });

    const body = `${lines.join('\n')}${lines.length ? '\n' : ''}`;

    return {
        enabled: true,
        objectCount: objects.length,
        totalBytes,
        body,
        sha256: await sha256String(body),
        objects
    };
}

async function copyUploadObjects({ objects, snapshotPrefix, backupName }) {
    if (!backupConfig.copyUploadObjects) {
        return {
            enabled: false,
            copiedCount: 0,
            copiedBytes: 0,
            prefix: ''
        };
    }

    let copiedCount = 0;
    let copiedBytes = 0;

    for (let i = 0; i < objects.length; i += backupConfig.uploadCopyBatchLimit) {
        const batch = objects.slice(i, i + backupConfig.uploadCopyBatchLimit);

        for (const object of batch) {
            const destinationKey = `${snapshotPrefix}/${object.Key}`;

            await copyUploadObjectToBackup({
                sourceKey: object.Key,
                destinationKey,
                metadata: {
                    backupName,
                    sourceBucket: backupConfig.uploadBucket,
                    sourceKey: object.Key
                }
            });

            copiedCount += 1;
            copiedBytes += object.Size || 0;
        }

        log('info', 'Copied upload objects to backup bucket.', {
            event: 'backup.upload_copy.progress',
            copiedCount,
            totalCount: objects.length
        });
    }

    return {
        enabled: true,
        copiedCount,
        copiedBytes,
        prefix: snapshotPrefix
    };
}

async function loadRemoteManifests() {
    const objects = await listAllObjects({
        bucket: backupConfig.backupBucket,
        prefix: `${backupConfig.manifestPrefix}/manifests/`
    });

    return objects
        .filter((object) => object.Key.endsWith('.manifest.json'))
        .sort((a, b) => {
            const aTime = a.LastModified ? new Date(a.LastModified).getTime() : 0;
            const bTime = b.LastModified ? new Date(b.LastModified).getTime() : 0;
            return bTime - aTime;
        });
}

async function applyRemoteRetention() {
    if (!backupConfig.retentionCount) {
        return;
    }

    const manifests = await loadRemoteManifests();
    const oldManifests = manifests.slice(backupConfig.retentionCount);

    if (!oldManifests.length) return;

    const keysToDelete = [];

    for (const oldManifest of oldManifests) {
        keysToDelete.push(oldManifest.Key);
    }

    try {
        await deleteBackupKeys(keysToDelete);
        log('info', 'Applied backup manifest retention.', {
            event: 'backup.retention.completed',
            removedManifestCount: keysToDelete.length
        });
    } catch (error) {
        log('warn', 'Backup retention could not delete some objects. Object Lock or provider retention may be protecting them.', {
            event: 'backup.retention.skipped',
            error: error.message
        });
    }
}

async function cleanupLocalWorkDir(root) {
    if (!backupConfig.retainLocalDays) {
        await removeDirectory(root);
        return;
    }

    const cutoff = Date.now() - backupConfig.retainLocalDays * 24 * 60 * 60 * 1000;
    const parent = path.dirname(root);

    if (!fs.existsSync(parent)) return;

    const entries = await fsp.readdir(parent, { withFileTypes: true });

    for (const entry of entries) {
        if (!entry.isDirectory()) continue;

        const absolute = path.join(parent, entry.name);
        const stat = await fsp.stat(absolute);

        if (stat.mtimeMs < cutoff) {
            await removeDirectory(absolute);
        }
    }
}

async function main() {
    assertBackupConfig();

    if (!(await commandExists('mongodump'))) {
        throw new Error('mongodump was not found in PATH. Install MongoDB Database Tools on the server running backups.');
    }

    const startedAt = new Date();
    const timestamp = formatTimestamp(startedAt);
    const backupName = `agrolink-${timestamp}`;
    const localBackupDir = path.resolve(backupConfig.workDir, backupName);
    const databaseArchivePath = path.join(localBackupDir, 'mongodb.archive.gz');
    const manifestPath = path.join(localBackupDir, 'manifest.json');
    const backupDate = startedAt;
    const databaseKey = databaseKeyForBackup(backupDate, backupName);
    const manifestKey = manifestKeyForBackup(backupDate, backupName);
    const inventoryKey = inventoryKeyForBackup(backupDate, backupName);
    const uploadSnapshotPrefix = uploadSnapshotPrefixForBackup(backupDate, backupName);

    await ensureDirectory(localBackupDir);

    log('info', 'Starting AgroLink cloud backup.', {
        event: 'backup.started',
        backupName,
        backupBucket: backupConfig.backupBucket,
        uploadBucket: backupConfig.uploadBucket
    });

    await runCommand('mongodump', [
        '--uri', backupConfig.mongoUri,
        '--db', backupConfig.mongoDatabaseName,
        `--archive=${databaseArchivePath}`,
        '--gzip',
        '--numParallelCollections=1'
    ]);

    const databaseSha256 = await sha256File(databaseArchivePath);
    const databaseBytes = await fileSize(databaseArchivePath);

    await uploadFileToBackup({
        localPath: databaseArchivePath,
        key: databaseKey,
        contentType: 'application/gzip',
        metadata: {
            backupName,
            backupType: 'mongodb',
            sha256: databaseSha256
        }
    });

    const inventory = await buildUploadInventory();
    let uploadedInventory = null;

    if (inventory.enabled) {
        const inventoryBody = Buffer.from(inventory.body, 'utf8');

        await putBackupObject({
            key: inventoryKey,
            body: inventoryBody,
            contentType: 'application/x-ndjson',
            contentLength: inventoryBody.length,
            metadata: {
                backupName,
                backupType: 'upload-inventory',
                sha256: inventory.sha256
            }
        });

        uploadedInventory = {
            key: inventoryKey,
            sha256: inventory.sha256,
            objectCount: inventory.objectCount,
            totalBytes: inventory.totalBytes
        };
    }

    const uploadCopies = await copyUploadObjects({
        objects: inventory.objects || [],
        snapshotPrefix: uploadSnapshotPrefix,
        backupName
    });

    const manifest = {
        schemaVersion: 1,
        app: backupConfig.appName,
        backupName,
        createdAtUtc: startedAt.toISOString(),
        completedAtUtc: new Date().toISOString(),
        gitCommit: await getGitCommit(),
        backupBucket: backupConfig.backupBucket,
        uploadBucket: backupConfig.uploadBucket,
        objectLock: {
            mode: backupConfig.objectLockMode || '',
            retentionDays: backupConfig.objectLockMode ? backupConfig.objectLockDays : 0
        },
        database: {
            type: 'mongodump-archive-gzip',
            name: backupConfig.mongoDatabaseName,
            key: databaseKey,
            bytes: databaseBytes,
            sha256: databaseSha256
        },
        uploadInventory: uploadedInventory,
        uploadObjectCopy: uploadCopies,
        restoreTest: {
            required: true,
            latestStatus: 'not_tested',
            latestReportKey: ''
        }
    };

    const manifestBody = JSON.stringify(manifest, null, 2);
    const manifestBodyBuffer = Buffer.from(manifestBody, 'utf8');

    await fsp.writeFile(manifestPath, manifestBody);

    await putBackupObject({
        key: manifestKey,
        body: manifestBodyBuffer,
        contentType: 'application/json',
        contentLength: manifestBodyBuffer.length,
        metadata: {
            backupName,
            backupType: 'manifest'
        }
    });

    await applyRemoteRetention();
    await cleanupLocalWorkDir(localBackupDir);

    log('info', 'AgroLink cloud backup completed.', {
        event: 'backup.completed',
        backupName,
        manifestKey,
        databaseKey,
        databaseBytes,
        uploadInventoryObjectCount: uploadedInventory?.objectCount || 0,
        uploadObjectsCopied: uploadCopies.copiedCount || 0
    });
}

main().catch((error) => {
    fail('AgroLink backup failed.', {
        event: 'backup.failed',
        error: error.message,
        stack: error.stack
    });
});