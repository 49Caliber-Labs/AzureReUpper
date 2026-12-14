#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  renderAppIconIco,
  renderAppIconPng,
  renderAppIconSvg,
  renderServiceWorkerJs,
  renderWebManifestJson,
} from '../dashboard/pwaAssets.js';
import { renderControlDeckHtml } from '../dashboard/uiTemplate.js';

const currentDir = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(currentDir, '..', '..');
const outDir = path.join(repoRoot, 'dist', 'client');

fs.mkdirSync(outDir, { recursive: true });

fs.writeFileSync(
  path.join(outDir, 'index.html'),
  renderControlDeckHtml({ standaloneClient: true }),
  'utf8',
);
fs.writeFileSync(
  path.join(outDir, 'manifest.webmanifest'),
  renderWebManifestJson(''),
  'utf8',
);
fs.writeFileSync(path.join(outDir, 'sw.js'), renderServiceWorkerJs(), 'utf8');
fs.writeFileSync(path.join(outDir, 'icon.svg'), renderAppIconSvg(), 'utf8');
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), renderAppIconPng(180));
fs.writeFileSync(path.join(outDir, 'icon-192.png'), renderAppIconPng(192));
fs.writeFileSync(path.join(outDir, 'icon-256.png'), renderAppIconPng(256));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), renderAppIconPng(512));
fs.writeFileSync(path.join(outDir, 'icon-1024.png'), renderAppIconPng(1024));
fs.writeFileSync(path.join(outDir, 'icon.ico'), renderAppIconIco());

console.log(`Built multi-platform client bundle in ${outDir}`);
