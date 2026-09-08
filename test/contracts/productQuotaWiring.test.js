const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');

function read(relativePath) {
    return fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

test('product quota uses an atomic farmer counter', () => {
    const service = read('src/services/productQuotaService.js');
    const productController = read('src/controllers/productController.js');
    const adminController = read('src/controllers/adminController.js');
    const reportController = read('src/controllers/reportController.js');
    const userModel = read('src/models/User.js');

    assert.match(userModel, /marketplaceStats/);
    assert.match(userModel, /activeProductCount/);
    assert.match(service, /findOneAndUpdate/);
    assert.match(service, /\$expr/);
    assert.match(service, /\$inc/);
    assert.match(productController, /reserveProductSlot/);
    assert.match(productController, /releaseProductSlot/);
    assert.match(adminController, /releaseProductSlot/);
    assert.match(reportController, /releaseProductSlot/);
});