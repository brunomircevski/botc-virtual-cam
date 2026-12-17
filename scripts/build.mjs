#!/usr/bin/env node
// Builds unpacked Chrome and Firefox extensions into dist/chrome and dist/firefox,
// and creates downloadable single-file release archives (.zip for Chrome, .xpi for Firefox).

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const srcDir = path.join(root, 'src');
const distDir = path.join(root, 'dist');

const SHARED_FILES = [
  'background.js',
  'bridge.js',
  'extract.js',
  'inject.js',
  'options.html',
  'options.js',
];

const ICON_FILES = [
  'icons/icon16.png',
  'icons/icon32.png',
  'icons/icon48.png',
  'icons/icon128.png',
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function buildTarget(target, baseManifest) {
  const targetManifest = readJson(path.join(srcDir, 'manifests', `${target}.json`));
  const merged = { ...baseManifest, ...targetManifest };

  const outDir = path.join(distDir, target);
  fs.rmSync(outDir, { recursive: true, force: true });
  fs.mkdirSync(path.join(outDir, 'icons'), { recursive: true });

  for (const rel of [...SHARED_FILES, ...ICON_FILES]) {
    fs.copyFileSync(path.join(srcDir, rel), path.join(outDir, rel));
  }

  fs.writeFileSync(
    path.join(outDir, 'manifest.json'),
    JSON.stringify(merged, null, 2) + '\n',
    'utf8'
  );

  const ext = target === 'firefox' ? 'xpi' : 'zip';
  const archiveName = `botc-virtual-cam-${target}-v${merged.version}.${ext}`;
  const archivePath = path.join(distDir, archiveName);
  fs.rmSync(archivePath, { force: true });

  execFileSync('zip', ['-r', '-q', '-X', archivePath, '.'], { cwd: outDir });
  console.log(`Built ${target}: dist/${target}/ and dist/${archiveName}`);
}

fs.mkdirSync(distDir, { recursive: true });
for (const entry of fs.readdirSync(distDir)) {
  if (/^botc-virtual-cam-(chrome|firefox)-v.*\.(zip|xpi)$/.test(entry)) {
    fs.rmSync(path.join(distDir, entry), { force: true });
  }
}
const baseManifest = readJson(path.join(srcDir, 'manifests', 'base.json'));

buildTarget('chrome', baseManifest);
buildTarget('firefox', baseManifest);
