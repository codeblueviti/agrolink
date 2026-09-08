const { detectImageType } = require('./imageTypeService');
const { reencodeImageToWebp } = require('./imageProcessingService');
const {
    buildStorageKey,
    uploadBufferToStorage,
    deleteFromStorage
} = require('./storageService');

const { scanBufferWithClamAv } = require('./uploadScannerService');

async function saveProductImage(file, farmerId) {
    if (!file) {
        return null;
    }

    await scanBufferWithClamAv(
        file.buffer,
        file.originalname || 'product-image'
    );

    const detected = detectImageType(file.buffer);

    if (!detected || detected.mimetype !== file.mimetype) {
        throw new Error('Product image content must be a valid JPG, PNG, or WebP file.');
    }

    const storedBuffer = await reencodeImageToWebp(file.buffer, {
        width: 1600,
        height: 1600,
        quality: 82
    });

    const key = buildStorageKey(
        'products',
        farmerId,
        file.originalname || 'product-image.webp',
        'webp'
    );

    const uploaded = await uploadBufferToStorage({
        key,
        buffer: storedBuffer,
        mimetype: 'image/webp',
        metadata: {
            uploadedBy: String(farmerId),
            uploadType: 'product-image'
        }
    });

    return {
        key: uploaded.key,
        bucket: uploaded.bucket,
        mimetype: 'image/webp',
        size: storedBuffer.length,
        originalName: String(file.originalname || '').slice(0, 180),
        uploadedAt: new Date()
    };
}

async function deleteProductImage(image) {
    if (!image || !image.key) {
        return;
    }

    await deleteFromStorage(image.key);
}

module.exports = {
    saveProductImage,
    deleteProductImage
};