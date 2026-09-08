const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');

function read(relativePath) {
    return fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

test('admin write routes use explicit validators', () => {
    const routes = read('src/routes/adminRoutes.js');
    const controller = read('src/controllers/adminController.js');

    assert.match(routes, /adminValidators/);
    assert.match(routes, /documentStatusRules/);
    assert.match(routes, /accountStatusRules/);
    assert.match(controller, /validationResult/);
});