const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const projectRoot = path.resolve(__dirname, '..', '..');

function read(relativePath) {
    return fs.readFileSync(path.join(projectRoot, relativePath), 'utf8');
}

test('public auth messages avoid account-state disclosure', () => {
    const source = read('src/controllers/authController.js');

    assert.match(source, /genericLoginError/);
    assert.match(source, /genericSignupConflictMessage/);
    assert.doesNotMatch(source, /This account is temporarily locked/);
    assert.doesNotMatch(source, /This account has been suspended/);
    assert.doesNotMatch(source, /An account already exists with this email address/);
    assert.doesNotMatch(source, /An account already exists with this phone number/);
});