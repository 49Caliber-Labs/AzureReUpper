const fs = require('node:fs');
const path = require('node:path');

const srcDir = path.resolve(__dirname, '..', '..', 'dist', 'client');
const destDir = path.resolve(__dirname, 'www');

if (!fs.existsSync(path.join(srcDir, 'index.html'))) {
  console.error(
    `Missing ${srcDir}/index.html. Run "npm run build" in the repository root first.`,
  );
  process.exit(1);
}

fs.rmSync(destDir, { recursive: true, force: true });
fs.mkdirSync(destDir, { recursive: true });
fs.cpSync(srcDir, destDir, { recursive: true });
console.log(`Synced standalone mobile web assets from ${srcDir} -> ${destDir}`);
