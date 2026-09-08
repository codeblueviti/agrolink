const { S3Client } = require('@aws-sdk/client-s3');

function normalizeEndpoint(value) {
    const trimmed = String(value || '').trim();

    if (!trimmed) {
        return '';
    }

    if (/^https?:\/\//i.test(trimmed)) {
        return trimmed;
    }

    return `https://${trimmed}`;
}

const endpoint = normalizeEndpoint(process.env.E2_ENDPOINT);

if (!endpoint) {
    throw new Error('Missing E2_ENDPOINT in environment variables.');
}

if (!process.env.E2_ACCESS_KEY_ID || !process.env.E2_SECRET_ACCESS_KEY) {
    throw new Error('Missing IDrive e2 access keys in environment variables.');
}

const e2Client = new S3Client({
    region: process.env.E2_REGION || 'us-east-1',
    endpoint,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
        accessKeyId: process.env.E2_ACCESS_KEY_ID,
        secretAccessKey: process.env.E2_SECRET_ACCESS_KEY
    }
});

module.exports = e2Client;