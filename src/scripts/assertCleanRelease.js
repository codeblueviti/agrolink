const fs = require('fs');
const path = require('path');

const projectRoot = path.resolve(__dirname, '..', '..');

const forbiddenFiles = [
  '.env',
    'logs/local-health-monitor.log',
    'src/scripts/checkAdminLogin.js'
];

const forbiddenDirectories = [
    'logs',
    'certs',
    'public/uploads/products',
    'public/uploads/profiles',
    'storage/user-documents',
    'storage/report-evidence',
    'test-debug',
    'backup',
    'backups',
    'restore-test-output'
    
];
const forbiddenExtensions = [
  '.pfx',
  '.p12',
  '.pem',
  '.key',
  '.crt',
  '.cer',
  '.der'
];

const bad = [];

function exists(relativePath) {
  return fs.existsSync(path.join(projectRoot, relativePath));
}

function walk(directory) {
  if (!fs.existsSync(directory)) return [];

  const files = [];

  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolutePath = path.join(directory, entry.name);

    if (entry.isDirectory()) {
      files.push(...walk(absolutePath));
      continue;
    }

    if (entry.name === '.gitkeep') continue;

    files.push(absolutePath);
  }

  return files;
}

for (const file of forbiddenFiles) {
  if (exists(file)) bad.push(file);
}

for (const directory of forbiddenDirectories) {
  for (const file of walk(path.join(projectRoot, directory))) {
    bad.push(path.relative(projectRoot, file));
  }
}

for (const file of walk(projectRoot)) {
  const relativePath = path.relative(projectRoot, file);

  if (relativePath.startsWith('node_modules' + path.sep)) continue;
  if (relativePath.startsWith('.git' + path.sep)) continue;

  if (forbiddenExtensions.includes(path.extname(file).toLowerCase())) {
    bad.push(relativePath);
  }
}

if (bad.length) {
  console.error('Release package contains forbidden private/runtime files:');
  for (const item of [...new Set(bad)].sort()) {
    console.error(`- ${item}`);
  }
  process.exit(1);
}

console.log('Release package is clean.');