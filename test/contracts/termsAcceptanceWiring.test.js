const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

function read(relativePath) {
    return fs.readFileSync(
        path.join(process.cwd(), relativePath),
        'utf8'
    );
}

test('signup records versioned terms acceptance', () => {
    const userModel = read('src/models/User.js');
    const authController = read('src/controllers/authController.js');
    const authValidators = read('src/validators/authValidators.js');
    const signupView = read('src/views/auth/signup-form.ejs');
    const pageRoutes = read('src/routes/pageRoutes.js');

    assert.match(userModel, /termsAcceptance/);
    assert.match(userModel, /acceptedAt/);
    assert.match(userModel, /termsVersion/);
    assert.match(userModel, /privacyVersion/);
    assert.match(userModel, /acceptanceText/);
    assert.match(userModel, /ipAddress/);
    assert.match(userModel, /userAgent/);

    assert.match(authValidators, /termsAccepted/);
    

    assert.match(authController, /TERMS_VERSION/);
    assert.match(authController, /PRIVACY_VERSION/);
    assert.match(authController, /getClientIp\(req\)/);
    assert.match(authController, /method:\s*'signup-checkbox'/);

    assert.match(signupView, /name="termsAccepted"/);
    
    assert.match(signupView, /\/terms/);
    assert.match(signupView, /\/privacy/);

    assert.match(pageRoutes, /\/terms/);
    assert.match(pageRoutes, /\/privacy/);
});