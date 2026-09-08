const {
    TERMS_VERSION,
    PRIVACY_VERSION
} = require('../config/legal');

function home(req, res) {
    res.render('pages/home', {
        title: 'Connect farmers and buyers directly'
    });
}

function contact(req, res) {
    res.render('pages/contact', {
        title: 'Contact us'
    });
}

function terms(req, res) {
    res.render('pages/terms', {
        title: 'Terms and Conditions',
        termsVersion: TERMS_VERSION
    });
}

function privacy(req, res) {
    res.render('pages/privacy', {
        title: 'Privacy Policy',
        privacyVersion: PRIVACY_VERSION
    });
}

module.exports = {
    home,
    contact,
    terms,
    privacy
};