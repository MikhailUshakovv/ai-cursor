#!/usr/bin/env node
/**
 * Packs a clean .zip archive of the browser extension (ready for Chrome Web Store upload).
 * Excludes MCP server, skills, setup scripts, and git metadata.
 */

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.resolve(__dirname, '..');

const manifest = JSON.parse(fs.readFileSync(path.join(rootDir, 'manifest.json'), 'utf8'));
const version = manifest.version || '0.0.0';
const distDir = path.join(rootDir, 'dist');
const stageDir = path.join(distDir, 'ext-stage');
const outZip = path.join(distDir, `ai-tree-cursor-extension-v${version}.zip`);

const EXTENSION_ENTRIES = [
  'manifest.json',
  'background.js',
  'ccs-agent.js',
  'content.js',
  'page-bridge.js',
  'popup.html',
  'popup.css',
  'popup.js',
  'assets',
];

fs.rmSync(stageDir, { recursive: true, force: true });
fs.rmSync(outZip, { force: true });
fs.mkdirSync(stageDir, { recursive: true });

for (const item of EXTENSION_ENTRIES) {
  const src = path.join(rootDir, item);
  const dst = path.join(stageDir, item);
  if (!fs.existsSync(src)) {
    console.error(`[pack] Missing required extension entry: ${item}`);
    process.exit(1);
  }
  fs.cpSync(src, dst, { recursive: true });
}

if (process.platform === 'win32') {
  execFileSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-Command',
      `Compress-Archive -Path "${path.join(stageDir, '*')}" -DestinationPath "${outZip}" -Force`,
    ],
    { stdio: 'inherit' }
  );
} else {
  execFileSync('zip', ['-r', '-q', outZip, '.'], { cwd: stageDir, stdio: 'inherit' });
}

fs.rmSync(stageDir, { recursive: true, force: true });
const stat = fs.statSync(outZip);
console.log(`[pack] Created ${outZip} (${Math.round(stat.size / 1024)} KB)`);
