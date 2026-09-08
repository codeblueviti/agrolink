const path = require('path');
const { randomUUID } = require('crypto');
const {
    PutObjectCommand,
    GetObjectCommand,
    DeleteObjectCommand
} = require('@aws-sdk/client-s3');
const { getSignedUrl } = require('@aws-sdk/s3-request-presigner');
const e2Client = require('../config/e2Client');

const uploadBucket = process.env.E2_BUCKET_UPLOADS;

function normalizeEndpointValue(value) {
    const trimmed = String(value || '').trim();

    if (!trimmed) {
        return '';
    }

    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed;
    }

    return `https://${trimmed}`;
}

function cleanFileName(originalName = 'file', forcedExtension = '') {
    const currentExt = path.extname(originalName).toLowerCase();
    const ext = forcedExtension
        ? `.${String(forcedExtension).replace(/^\./, '')}`
        : currentExt;

    const base = path
        .basename(originalName || 'file', currentExt)
        .replace(/[^a-zA-Z0-9-_]/g, '-')
        .replace(/-+/g, '-')
        .slice(0, 80);

    return `${base || 'file'}${ext}`;
}

function buildStorageKey(folder, ownerId, originalName, forcedExtension = '') {
    const date = new Date().toISOString().slice(0, 10);
    const safeName = cleanFileName(originalName, forcedExtension);
    const safeFolder = String(folder || 'uploads').replace(/^\/+|\/+$/g, '');
    const safeOwnerId = String(ownerId || 'system').replace(/[^a-zA-Z0-9-_]/g, '-');

    return `${safeFolder}/${safeOwnerId}/${date}/${randomUUID()}-${safeName}`;
}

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

async function uploadBufferToStorage({ key, buffer, mimetype, metadata = {} }) {
    if (!uploadBucket) {
        throw new Error('Missing E2_BUCKET_UPLOADS in environment variables.');
    }

    if (!key) {
        throw new Error('Missing storage key.');
    }

    if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
        throw new Error('Upload file is empty.');
    }

    await e2Client.send(
        new PutObjectCommand({
            Bucket: uploadBucket,
            Key: key,
            Body: buffer,
            ContentType: mimetype || 'application/octet-stream',
            Metadata: normalizeMetadata(metadata)
        })
    );

    return {
        bucket: uploadBucket,
        key
    };
}

async function getObjectFromStorage(key) {
    if (!uploadBucket) {
        throw new Error('Missing E2_BUCKET_UPLOADS in environment variables.');
    }

    if (!key) {
        throw new Error('Missing storage key.');
    }

    return e2Client.send(
        new GetObjectCommand({
            Bucket: uploadBucket,
            Key: key
        })
    );
}

async function getSignedReadUrl(key, expiresInSeconds = 300, options = {}) {
    if (!uploadBucket) {
        throw new Error('Missing E2_BUCKET_UPLOADS in environment variables.');
    }

    if (!key) {
        return '';
    }

    const command = new GetObjectCommand({
        Bucket: uploadBucket,
        Key: key,
        ResponseContentType: options.contentType || undefined,
        ResponseContentDisposition: options.contentDisposition || undefined
    });

    return getSignedUrl(e2Client, command, {
        expiresIn: expiresInSeconds
    });
}

async function deleteFromStorage(key) {
    if (!key) {
        return;
    }

    await e2Client.send(
        new DeleteObjectCommand({
            Bucket: uploadBucket,
            Key: key
        })
    );
}

module.exports = {
    normalizeEndpointValue,
    buildStorageKey,
    uploadBufferToStorage,
    getObjectFromStorage,
    getSignedReadUrl,
    deleteFromStorage
};