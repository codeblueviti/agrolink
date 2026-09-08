require('dotenv').config();

const { backupConfig, assertBackupConfig } = require('../config/backupConfig');
const { listAllObjects, getBackupObject } = require('../services/backupStorageService');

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

async function main() {
    assertBackupConfig();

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

    const rows = [];

    for (const object of manifests.slice(0, 50)) {
        try {
            const manifest = JSON.parse(await readObjectText(object.Key));
            rows.push({
                backupName: manifest.backupName,
                createdAtUtc: manifest.createdAtUtc,
                databaseBytes: manifest.database?.bytes || 0,
                uploadInventoryObjectCount: manifest.uploadInventory?.objectCount || 0,
                uploadObjectsCopied: manifest.uploadObjectCopy?.copiedCount || 0,
                manifestKey: object.Key
            });
        } catch (error) {
            rows.push({
                backupName: '(unreadable manifest)',
                createdAtUtc: object.LastModified ? new Date(object.LastModified).toISOString() : '',
                databaseBytes: 0,
                uploadInventoryObjectCount: 0,
                uploadObjectsCopied: 0,
                manifestKey: object.Key,
                error: error.message
            });
        }
    }

    console.table(rows);
}

main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
});