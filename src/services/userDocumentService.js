const {
    ALLOWED_USER_DOCUMENT_MIME_TYPES
} = require('../config/productLimits');

const { detectImageType } = require('./imageTypeService');
const { scanBufferWithClamAv } = require('./uploadScannerService');
const { validatePdfBuffer } = require('./pdfSecurityService');
const { reencodeImageToWebp } = require('./imageProcessingService');
const {
    buildStorageKey,
    uploadBufferToStorage,
    deleteFromStorage
} = require('./storageService');

function detectPdf(buffer) {
    if (!buffer || buffer.length < 5) {
        return null;
    }

    if (buffer.toString('ascii', 0, 5) === '%PDF-') {
        return {
            mimetype: 'application/pdf',
            extension: 'pdf'
        };
    }

    return null;
}

function detectDocumentType(file) {
    const detectedImage = detectImageType(file.buffer);
    const detectedPdf = detectPdf(file.buffer);
    const detected = detectedImage || detectedPdf;

    if (
        !detected ||
        !ALLOWED_USER_DOCUMENT_MIME_TYPES.includes(detected.mimetype)
    ) {
        throw new Error('Documents must be PDF, JPG, PNG, or WebP files.');
    }

    return detected;
}

async function saveUserDocument(file, kind) {
    if (!file) {
        throw new Error('Verification document is required.');
    }

    const detected = detectDocumentType(file);

    await scanBufferWithClamAv(
        file.buffer,
        file.originalname || `${kind}-document`
    );

    let storedBuffer = file.buffer;
    let storedMimetype = detected.mimetype;
    let storedExtension = detected.extension;

    if (detected.mimetype === 'application/pdf') {
        await validatePdfBuffer(
            file.buffer,
            file.originalname || `${kind}-document.pdf`
        );
    } else {
        storedBuffer = await reencodeImageToWebp(file.buffer, {
            width: 2400,
            height: 2400,
            quality: 88,
            timeoutSeconds: 20
        });

        storedMimetype = 'image/webp';
        storedExtension = 'webp';
    }

    const key = buildStorageKey(
        'verification-documents',
        kind,
        file.originalname || `${kind}-document.${storedExtension}`,
        storedExtension
    );

    const uploaded = await uploadBufferToStorage({
        key,
        buffer: storedBuffer,
        mimetype: storedMimetype,
        metadata: {
            uploadType: 'verification-document',
            documentKind: kind
        }
    });

    return {
        key: uploaded.key,
        bucket: uploaded.bucket,
        mimetype: storedMimetype,
        size: storedBuffer.length,
        originalName: String(file.originalname || '').slice(0, 180),
        uploadedAt: new Date(),
        status: 'pending',
        reviewedAt: null,
        reviewedBy: null,
        rejectionReason: ''
    };
}

async function deleteUserDocument(document) {
    if (!document || !document.key) {
        return;
    }

    await deleteFromStorage(document.key);
}

module.exports = {
    saveUserDocument,
    deleteUserDocument
};