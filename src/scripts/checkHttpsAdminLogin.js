require('dotenv').config();

if (process.env.NODE_ENV === 'production') {
    throw new Error('checkHttpsAdminLogin.js is a local-only diagnostic script and must not run in production.');
}

const https = require('node:https');
const querystring = require('node:querystring');

const config = require('../config/env');

const baseUrl = config.appUrl || 'https://localhost:3443';

function requestPage(pathname, options = {}) {
    return new Promise((resolve, reject) => {
        const url = new URL(pathname, baseUrl);

        const req = https.request(
            {
                hostname: url.hostname,
                port: url.port || 443,
                path: `${url.pathname}${url.search}`,
                method: options.method || 'GET',
                rejectUnauthorized: false,
                headers: options.headers || {}
            },
            (res) => {
                let body = '';

                res.on('data', (chunk) => {
                    body += chunk;
                });

                res.on('end', () => {
                    resolve({
                        status: res.statusCode,
                        headers: res.headers,
                        body
                    });
                });
            }
        );

        req.on('error', reject);

        if (options.body) {
            req.write(options.body);
        }

        req.end();
    });
}

function csrfFrom(html) {
    const match = String(html || '').match(/name="_csrf"\s+value="([^"]+)"/);

    if (!match) {
        throw new Error('Could not find CSRF token on login page.');
    }

    return match[1];
}

function cookieHeaderFrom(setCookie) {
    if (!Array.isArray(setCookie)) {
        return '';
    }

    return setCookie
        .map((cookie) => cookie.split(';')[0])
        .join('; ');
}

async function main() {
    if (!config.admin.email || !config.admin.password) {
        throw new Error('ADMIN_EMAIL and ADMIN_PASSWORD must be set in .env.');
    }

    console.log(`Testing HTTPS login at: ${baseUrl}`);

    const loginPage = await requestPage('/login');

    console.log('GET /login status:', loginPage.status);

    const csrf = csrfFrom(loginPage.body);
    const cookies = cookieHeaderFrom(loginPage.headers['set-cookie']);

    const body = querystring.stringify({
        _csrf: csrf,
        email: config.admin.email,
        password: config.admin.password
    });

    const loginResponse = await requestPage('/login', {
        method: 'POST',
        body,
        headers: {
            'Content-Type': 'application/x-www-form-urlencoded',
            'Content-Length': Buffer.byteLength(body),
            'Cookie': cookies,
            'User-Agent': 'AgroLinkHttpsLoginCheck/1.0'
        }
    });

    console.log('POST /login status:', loginResponse.status);
    console.log('Redirect location:', loginResponse.headers.location || '');
    console.log('Invalid login message:', /Invalid email or password/i.test(loginResponse.body));

    if (loginResponse.status === 302) {
        console.log('HTTPS login route PASSED.');
    } else {
        console.log('HTTPS login route FAILED.');
    }
}

main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
});