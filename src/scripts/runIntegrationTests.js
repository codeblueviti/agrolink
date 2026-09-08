const { spawnSync } = require('node:child_process');
const path = require('node:path');

const startedAt = Date.now();

console.log('');
console.log('========================================');
console.log('Running AgroLink integration tests...');
console.log('========================================');
console.log('');

const env = {
    ...process.env,
    RUN_INTEGRATION_TESTS: process.env.RUN_INTEGRATION_TESTS || '1'
};

const testFile = path.join(
    'test',
    'integration',
    'marketplace-flows.test.js'
);

const result = spawnSync(
    process.execPath,
    [
        '--test',
        '--test-concurrency=1',
        '--test-force-exit',
        testFile
    ],
    {
        stdio: 'inherit',
        env,
        timeout: 180000
    }
);

const elapsedSeconds = ((Date.now() - startedAt) / 1000).toFixed(1);

console.log('');
console.log('========================================');

if (result.error) {
    if (result.error.code === 'ETIMEDOUT') {
        console.error(`Integration tests HUNG and were stopped after ${elapsedSeconds}s.`);
        console.error('The test process still had an open connection, timer, worker, or background process.');
    } else {
        console.error('Integration test runner failed to start.');
        console.error(result.error);
    }

    console.log('========================================');
    process.exit(1);
}

if (result.status === 0) {
    console.log(`Integration tests PASSED in ${elapsedSeconds}s.`);
    console.log('========================================');
    process.exit(0);
}

console.log(`Integration tests FAILED in ${elapsedSeconds}s.`);
console.log(`Exit code: ${result.status}`);
console.log('Check the first failing test above.');
console.log('========================================');

process.exit(result.status || 1);