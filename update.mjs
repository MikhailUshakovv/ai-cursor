#!/usr/bin/env node
/**
 * Cross-platform updater for AI Ёлка-курсор (works with OR without Git installed).
 * Zero external dependencies. Requires Node.js 22+.
 *
 * Usage:
 *   node update.mjs           # git pull if repo has .git, otherwise download main.zip from GitHub
 *   node update.mjs --check   # only check if a newer version is available on GitHub
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const REPO = 'MikhailUshakovv/ai-cursor';
const BRANCH = 'main';
const RAW_MANIFEST_URL = `https://raw.githubusercontent.com/${REPO}/${BRANCH}/manifest.json`;
const ZIP_URL = `https://github.com/${REPO}/archive/refs/heads/${BRANCH}.zip`;

const args = new Set(process.argv.slice(2));
const checkOnly = args.has('--check');
const forceZip = args.has('--force-zip');

function readLocalVersion() {
  try {
    const raw = fs.readFileSync(path.join(__dirname, 'manifest.json'), 'utf8');
    return JSON.parse(raw).version || '0.0.0';
  } catch (_) {
    return '0.0.0';
  }
}

function compareSemver(a, b) {
  const pa = String(a || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const da = pa[i] || 0;
    const db = pb[i] || 0;
    if (da > db) return 1;
    if (da < db) return -1;
  }
  return 0;
}

async function fetchRemoteVersion() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 8000);
  try {
    const res = await fetch(`${RAW_MANIFEST_URL}?t=${Date.now()}`, {
      signal: ctrl.signal,
      headers: { 'User-Agent': 'ai-cursor-updater' },
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    return data && data.version ? String(data.version) : null;
  } finally {
    clearTimeout(timer);
  }
}

function hasGit() {
  const res = spawnSync('git', ['--version'], { stdio: 'ignore' });
  return res.status === 0;
}

function updateViaGit() {
  console.log('[update] Обновляю через git pull…');
  execFileSync('git', ['pull', '--ff-only'], { cwd: __dirname, stdio: 'inherit' });
}

async function updateViaZip() {
  console.log(`[update] Git не используется — скачиваю архив ${REPO}@${BRANCH}…`);
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cursor-update-'));
  const zipPath = path.join(tmpBase, 'repo.zip');
  const extractDir = path.join(tmpBase, 'extracted');

  try {
    const res = await fetch(ZIP_URL, { headers: { 'User-Agent': 'ai-cursor-updater' } });
    if (!res.ok) throw new Error(`Не удалось скачать архив: HTTP ${res.status}`);
    const arrBuf = await res.arrayBuffer();
    fs.writeFileSync(zipPath, Buffer.from(arrBuf));
    fs.mkdirSync(extractDir, { recursive: true });

    if (process.platform === 'win32') {
      execFileSync(
        'powershell.exe',
        [
          '-NoProfile',
          '-Command',
          `Expand-Archive -Path "${zipPath}" -DestinationPath "${extractDir}" -Force`,
        ],
        { stdio: 'inherit' }
      );
    } else {
      execFileSync('unzip', ['-q', '-o', zipPath, '-d', extractDir], { stdio: 'inherit' });
    }

    const entries = fs.readdirSync(extractDir, { withFileTypes: true });
    const topDir = entries.find((e) => e.isDirectory());
    const srcRoot = topDir ? path.join(extractDir, topDir.name) : extractDir;

    const SKIP = new Set(['.git', 'dist', 'node_modules']);
    for (const entry of fs.readdirSync(srcRoot, { withFileTypes: true })) {
      if (SKIP.has(entry.name)) continue;
      const src = path.join(srcRoot, entry.name);
      const dst = path.join(__dirname, entry.name);
      fs.cpSync(src, dst, { recursive: true, force: true });
    }
    console.log('[update] Файлы обновлены из GitHub ZIP.');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

async function main() {
  const beforeVer = readLocalVersion();

  if (checkOnly) {
    try {
      const remoteVer = await fetchRemoteVersion();
      if (!remoteVer) {
        console.log(`[update] Локальная версия: v${beforeVer} (удалённую версию прочитать не удалось).`);
        return;
      }
      const cmp = compareSemver(remoteVer, beforeVer);
      if (cmp > 0) {
        console.log(`[update] Доступно обновление: v${beforeVer} -> v${remoteVer}`);
      } else {
        console.log(`[update] Установлена актуальная версия: v${beforeVer}`);
      }
    } catch (err) {
      console.error(`[update] Не удалось проверить обновления: ${err.message}`);
      process.exit(1);
    }
    return;
  }

  const canUseGit = !forceZip && fs.existsSync(path.join(__dirname, '.git')) && hasGit();
  if (canUseGit) {
    try {
      updateViaGit();
    } catch (err) {
      console.warn(`[update] git pull не сработал (${err.message}). Пробую обновить через ZIP…`);
      await updateViaZip();
    }
  } else {
    await updateViaZip();
  }

  const setupPath = path.join(__dirname, 'setup.mjs');
  if (fs.existsSync(setupPath)) {
    execFileSync(process.execPath, [setupPath, '--quiet'], { cwd: __dirname, stdio: 'inherit' });
  }

  const afterVer = readLocalVersion();
  console.log('');
  if (beforeVer !== afterVer) {
    console.log(`Обновлено: v${beforeVer} -> v${afterVer}`);
  } else {
    console.log(`Версия актуальна: v${afterVer}`);
  }
  console.log('Теперь нажми кнопку "Обновить" (↻) на карточке "AI Ёлка-курсор" в opera://extensions или chrome://extensions.');
}

main().catch((err) => {
  console.error(`[update] Ошибка: ${err.message}`);
  process.exit(1);
});
