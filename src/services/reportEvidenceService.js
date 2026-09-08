const {
    ALLOWED_REPORT_EVIDENCE_MIME_TYPES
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

function detectEvidenceType(file) {
    const detected =
        detectImageType(file.buffer) ||
        detectPdf(file.buffer);

    if (
        !detected ||
        !ALLOWED_REPORT_EVIDENCE_MIME_TYPES.includes(detected.mimetype)
    ) {
        throw new Error('Evidence files must be PDF, JPG, PNG, or WebP files.');
    }

    return detected;
}

async function saveReportEvidence(file) {
    const detected = detectEvidenceType(file);

    await scanBufferWithClamAv(
        file.buffer,
        file.originalname || 'report-evidence'
    );

    let storedBuffer = file.buffer;
    let storedMimetype = detected.mimetype;
    let storedExtension = detected.extension;

    if (detected.mimetype === 'application/pdf') {
        await validatePdfBuffer(
            file.buffer,
            file.originalname || 'report-evidence.pdf'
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
        'report-evidence',
        'reports',
        file.originalname || `report-evidence.${storedExtension}`,
        storedExtension
    );

    const uploaded = await uploadBufferToStorage({
        key,
        buffer: storedBuffer,
        mimetype: storedMimetype,
        metadata: {
            uploadType: 'report-evidence'
        }
    });

    return {
        key: uploaded.key,
        bucket: uploaded.bucket,
        mimetype: storedMimetype,
        size: storedBuffer.length,
        originalName: String(file.originalname || '').slice(0, 180),
        uploadedAt: new Date()
    };
}

async function deleteReportEvidence(evidence = []) {
    const files = Array.isArray(evidence) ? evidence : [evidence];

    for (const item of files) {
        if (item?.key) {
            await deleteFromStorage(item.key);
        }
    }
}

module.exports = {
    saveReportEvidence,
    deleteReportEvidence
};