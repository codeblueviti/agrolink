const express = require('express');
const { requireAuth } = require('../middleware/auth');
const { getObjectFromStorage } = require('../services/storageService');

const router = express.Router();

function decodeStorageKey(encodedKey = '') {
    try {
        return Buffer
            .from(String(encodedKey || ''), 'base64url')
            .toString('utf8');
    } catch {
        return '';
    }
}

function isAllowedImageKey(key) {
    return (
        key.startsWith('products/') ||
        key.startsWith('profiles/')
    );
}

router.get('/media/images/:encodedKey', requireAuth, async (req, res, next) => {
    try {
        const key = decodeStorageKey(req.params.encodedKey);

        if (!key || !isAllowedImageKey(key)) {
            return res.status(404).render('errors/404', {
                title: 'Image not found'
            });
        }

        const object = await getObjectFromStorage(key);

        res.setHeader('Content-Type', object.ContentType || 'image/webp');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.setHeader('Cache-Control', 'private, max-age=300');

        if (object.Body && typeof object.Body.pipe === 'function') {
            return object.Body.pipe(res);
        }

        const bytes = await object.Body.transformToByteArray();
        return res.end(Buffer.from(bytes));
    } catch (error) {
        if (
            error?.name === 'NoSuchKey' ||
            error?.$metadata?.httpStatusCode === 404
        ) {
            return res.status(404).render('errors/404', {
                title: 'Image not found'
            });
        }

        return next(error);
    }
});

module.exports = router;