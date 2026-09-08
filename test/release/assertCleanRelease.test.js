const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const projectRoot = path.resolve(__dirname, '..', '..');

function writeFile(filePath, content = 'test') {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content);
}

test('release checker fails when runtime or private files are present', () => {
    const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'agrolink-release-check-'));

    const copiedScript = path.join(tempRoot, 'src', 'scripts', 'assertCleanRelease.js');
    fs.mkdirSync(path.dirname(copiedScript), { recursive: true });

    fs.copyFileSync(
        path.join(projectRoot, 'src', 'scripts', 'assertCleanRelease.js'),
        copiedScript
    );

    writeFile(path.join(tempRoot, 'logs', 'local-health-monitor.log'));
    writeFile(path.join(tempRoot, 'storage', 'user-documents', 'tin.pdf'));

    assert.throws(() => {
        execFileSync(process.execPath, [copiedScript], {
            cwd: tempRoot,
            stdio: 'pipe'
        });
    });

    fs.rmSync(tempRoot, { recursive: true, force: true });
});