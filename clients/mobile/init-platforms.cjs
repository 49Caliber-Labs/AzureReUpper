const { execSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function main() {
  require('./sync-ui.cjs');

  if (!fs.existsSync(path.join(__dirname, 'android'))) {
    console.log('Adding Capacitor Android project...');
    execSync('npx cap add android', { stdio: 'inherit', cwd: __dirname });
  }

  if (!fs.existsSync(path.join(__dirname, 'ios'))) {
    console.log('Adding Capacitor iOS project...');
    execSync('npx cap add ios', { stdio: 'inherit', cwd: __dirname });
  }

  // Stamp branded AzureReUpper icons into iOS & Android native resource folders
  const pwaModPath = path.resolve(__dirname, '..', '..', 'dist', 'dashboard', 'pwaAssets.js');
  if (fs.existsSync(pwaModPath)) {
    const { renderAppIconPng } = await import(pathToFileURL(pwaModPath).href);

    const iosIcon = path.join(
      __dirname,
      'ios',
      'App',
      'App',
      'Assets.xcassets',
      'AppIcon.appiconset',
      'AppIcon-512@2x.png',
    );
    if (fs.existsSync(path.dirname(iosIcon))) {
      fs.writeFileSync(iosIcon, renderAppIconPng(1024));
    }

    const mipmaps = [
      ['mipmap-mdpi', 48, 108],
      ['mipmap-hdpi', 72, 162],
      ['mipmap-xhdpi', 96, 216],
      ['mipmap-xxhdpi', 144, 324],
      ['mipmap-xxxhdpi', 192, 432],
    ];
    for (const [folder, launcherPx, fgPx] of mipmaps) {
      const dir = path.join(__dirname, 'android', 'app', 'src', 'main', 'res', folder);
      if (fs.existsSync(dir)) {
        const iconBuf = renderAppIconPng(launcherPx);
        fs.writeFileSync(path.join(dir, 'ic_launcher.png'), iconBuf);
        fs.writeFileSync(path.join(dir, 'ic_launcher_round.png'), iconBuf);
        fs.writeFileSync(path.join(dir, 'ic_launcher_foreground.png'), renderAppIconPng(fgPx));
      }
    }
    console.log('Stamped branded AzureReUpper icons into Android & iOS projects.');
  }

  console.log('Syncing web bundle into Android & iOS native projects...');
  execSync('npx cap sync', { stdio: 'inherit', cwd: __dirname });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
