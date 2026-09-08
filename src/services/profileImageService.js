const { detectImageType } = require('./imageTypeService');
const { reencodeImageToWebp } = require('./imageProcessingService');
const {
    buildStorageKey,
    uploadBufferToStorage,
    deleteFromStorage
} = require('./storageService');
const { logger } = require('./loggerService');

const { scanBufferWithClamAv } = require('./uploadScannerService');

async function saveProfileImage(file, userId) {
    if (!file) {
        return null;
    }
    await scanBufferWithClamAv(
        file.buffer,
        file.originalname || 'profile-image'
    );
    const detected = detectImageType(file.buffer);

    if (!detected || detected.mimetype !== file.mimetype) {
        throw new Error('Profile image content must be a valid JPG, PNG, or WebP file.');
    }

    const storedBuffer = await reencodeImageToWebp(file.buffer, {
        width: 1200,
        height: 1200,
        quality: 82
    });

    const key = buildStorageKey(
        'profiles',
        userId,
        file.originalname || 'profile-image.webp',
        'webp'
    );

    const uploaded = await uploadBufferToStorage({
        key,
        buffer: storedBuffer,
        mimetype: 'image/webp',
        metadata: {
            uploadedBy: String(userId),
            uploadType: 'profile-image'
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

async function deleteProfileImage(image) {
    if (!image || !image.key) {
        return;
    }

    try {
        await deleteFromStorage(image.key);
    } catch (error) {
        logger.warn('Could not delete profile image from object storage.', {
            event: 'profile_image.delete.failed',
            error
        });
    }
}

module.exports = {
    saveProfileImage,
    deleteProfileImage
};