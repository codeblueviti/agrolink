const path = require('path');
const {
    PutObjectCommand,
    GetObjectCommand,
    ListObjectsV2Command,
    DeleteObjectsCommand,
    CopyObjectCommand
} = require('@aws-sdk/client-s3');
const e2Client = require('../config/e2Client');
const { backupConfig } = require('../config/backupConfig');

function normalizeMetadata(metadata = {}) {
    return Object.fromEntries(
        Object.entries(metadata)
            .filter(([, value]) => value !== undefined && value !== null)
            .map(([key, value]) => [
                key,
                String(value).slice(0, 200)
            ])
    );
}

function objectLockOptions() {
    if (!backupConfig.objectLockMode) {
        return {};
    }

    if (!backupConfig.objectLockDays) {
        throw new Error('BACKUP_OBJECT_LOCK_DAYS must be greater than 0 when BACKUP_OBJECT_LOCK_MODE is set.');
    }

    const retainUntil = new Date(
        Date.now() + backupConfig.objectLockDays * 24 * 60 * 60 * 1000
    );

    return {
        ObjectLockMode: backupConfig.objectLockMode,
        ObjectLockRetainUntilDate: retainUntil
    };
}

function contentTypeForKey(key) {
    const ext = path.extname(key).toLowerCase();

    if (ext === '.json') return 'application/json';
    if (ext === '.jsonl') return 'application/x-ndjson';
    if (ext === '.gz') return 'application/gzip';
    if (ext === '.txt') return 'text/plain; charset=utf-8';

    return 'application/octet-stream';
}

async function putBackupObject({ key, body, contentType, metadata = {}, contentLength }) {
    if (!backupConfig.backupBucket) {
        throw new Error('Missing E2_BUCKET_BACKUPS in environment variables.');
    }

    const commandInput = {
        Bucket: backupConfig.backupBucket,
        Key: key,
        Body: body,
        ContentType: contentType || contentTypeForKey(key),
        Metadata: normalizeMetadata(metadata),
        ...objectLockOptions()
    };

    if (contentLength !== undefined && contentLength !== null) {
        const normalizedContentLength = Number(contentLength);

        if (!Number.isFinite(normalizedContentLength) || normalizedContentLength < 0) {
            throw new Error(`Invalid ContentLength for backup object ${key}.`);
        }

        commandInput.ContentLength = normalizedContentLength;
    }

    await e2Client.send(new PutObjectCommand(commandInput));

    return {
        bucket: backupConfig.backupBucket,
        key
    };
}

async function getBackupObject(key) {
    if (!backupConfig.backupBucket) {
        throw new Error('Missing E2_BUCKET_BACKUPS in environment variables.');
    }

    return e2Client.send(
        new GetObjectCommand({
            Bucket: backupConfig.backupBucket,
            Key: key
        })
    );
}

async function listObjects({ bucket, prefix, continuationToken }) {
    const result = await e2Client.send(
        new ListObjectsV2Command({
            Bucket: bucket,
            Prefix: prefix,
            ContinuationToken: continuationToken
        })
    );

    return {
        objects: result.Contents || [],
        nextContinuationToken: result.NextContinuationToken || '',
        isTruncated: Boolean(result.IsTruncated)
    };
}

async function listAllObjects({ bucket, prefix = '' }) {
    const objects = [];
    let continuationToken = '';

    do {
        const page = await listObjects({
            bucket,
            prefix,
            continuationToken: continuationToken || undefined
        });

        objects.push(...page.objects);
        continuationToken = page.nextContinuationToken;

        if (!page.isTruncated) break;
    } while (continuationToken);

    return objects;
}

function encodeCopySource(bucket, key) {
    return `${bucket}/${encodeURIComponent(key).replace(/%2F/g, '/')}`;
}

async function copyUploadObjectToBackup({ sourceKey, destinationKey, metadata = {} }) {
    await e2Client.send(
        new CopyObjectCommand({
            Bucket: backupConfig.backupBucket,
            Key: destinationKey,
            CopySource: encodeCopySource(backupConfig.uploadBucket, sourceKey),
            MetadataDirective: Object.keys(metadata).length ? 'REPLACE' : 'COPY',
            Metadata: Object.keys(metadata).length ? normalizeMetadata(metadata) : undefined,
            ...objectLockOptions()
        })
    );

    return {
        bucket: backupConfig.backupBucket,
        key: destinationKey
    };
}
async function copyBackupObjectToUpload({ sourceKey, destinationKey, metadata = {} }) {
    if (!backupConfig.backupBucket) {
        throw new Error('Missing E2_BUCKET_BACKUPS in environment variables.');
    }

    if (!backupConfig.uploadBucket) {
        throw new Error('Missing E2_BUCKET_UPLOADS in environment variables.');
    }

    if (!sourceKey) {
        throw new Error('Missing backup source key for upload restore.');
    }

    if (!destinationKey) {
        throw new Error('Missing upload destination key for upload restore.');
    }

    await e2Client.send(
        new CopyObjectCommand({
            Bucket: backupConfig.uploadBucket,
            Key: destinationKey,
            CopySource: encodeCopySource(backupConfig.backupBucket, sourceKey),
            MetadataDirective: Object.keys(metadata).length ? 'REPLACE' : 'COPY',
            Metadata: Object.keys(metadata).length ? normalizeMetadata(metadata) : undefined
        })
    );

    return {
        bucket: backupConfig.uploadBucket,
        key: destinationKey
    };
}


async function deleteBackupKeys(keys = []) {
    if (!keys.length) return;

    for (let i = 0; i < keys.length; i += 1000) {
        const chunk = keys.slice(i, i + 1000);

        await e2Client.send(
            new DeleteObjectsCommand({
                Bucket: backupConfig.backupBucket,
                Delete: {
                    Objects: chunk.map((Key) => ({ Key })),
                    Quiet: true
                }
            })
        );
    }
}

module.exports = {
    putBackupObject,
    getBackupObject,
    listAllObjects,
    copyUploadObjectToBackup,
    copyBackupObjectToUpload,
    deleteBackupKeys
};