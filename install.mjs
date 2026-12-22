#!/usr/bin/env node
/**
 * Unified installer & updater for AI Ёлка-курсор (CCS MCP + Antigravity skills).
 * Zero external dependencies. Requires Node.js 22+.
 *
 * Usage:
 *   node install.mjs                 # configure local MCP + install skills
 *   node install.mjs --update        # update code from GitHub (git pull or ZIP) + re-apply setup
 *   node install.mjs --uninstall     # remove MCP entry from mcp_config.json and bundled skills
 *   node install.mjs --check         # check if a newer version exists on GitHub
 *   node install.mjs --port 9333     # custom WebSocket port
 *   node install.mjs --npx           # configure MCP via npx (for published npm package)
 *   node install.mjs --no-skills     # skip installing bundled skills
 *   node install.mjs --keep-skills   # keep skills when running --uninstall
 *   node install.mjs --quiet         # compact output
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

const argv = process.argv.slice(2);
let port = 9333;
let useNpx = false;
let installSkills = true;
let doUpdate = false;
let doUninstall = false;
let keepSkills = false;
let checkOnly = false;
let forceZip = false;
let quiet = false;

for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  if (a === '--port' && argv[i + 1]) {
    port = Math.max(1024, Math.min(65535, Number(argv[++i]) || 9333));
  } else if (a === '--npx') {
    useNpx = true;
  } else if (a === '--no-skills') {
    installSkills = false;
  } else if (a === '--update') {
    doUpdate = true;
  } else if (a === '--uninstall') {
    doUninstall = true;
  } else if (a === '--keep-skills') {
    keepSkills = true;
  } else if (a === '--check') {
    checkOnly = true;
  } else if (a === '--force-zip') {
    forceZip = true;
  } else if (a === '--quiet') {
    quiet = true;
  }
}

const major = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(major) || major < 22) {
  console.error(`[install] Требуется Node.js 22+ (установлен ${process.versions.node}).`);
  console.error('          Windows: winget install --id OpenJS.NodeJS.LTS -e --source winget');
  console.error('          Или скачать: https://nodejs.org/');
  process.exit(1);
}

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
      headers: { 'User-Agent': 'ai-cursor-installer' },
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
  console.log(`[update] Скачиваю актуальную версию ${REPO}@${BRANCH}…`);
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'ai-cursor-update-'));
  const zipPath = path.join(tmpBase, 'repo.zip');
  const extractDir = path.join(tmpBase, 'extracted');

  try {
    const res = await fetch(ZIP_URL, { headers: { 'User-Agent': 'ai-cursor-installer' } });
    if (!res.ok) throw new Error(`Не удалось скачать архив: HTTP ${res.status}`);
    fs.writeFileSync(zipPath, Buffer.from(await res.arrayBuffer()));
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
      fs.cpSync(path.join(srcRoot, entry.name), path.join(__dirname, entry.name), {
        recursive: true,
        force: true,
      });
    }
    console.log('[update] Файлы обновлены из GitHub ZIP.');
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
}

function configureMcpAndSkills() {
  const homeDir = os.homedir();
  const configDir = path.join(homeDir, '.gemini', 'config');
  const configPath = path.join(configDir, 'mcp_config.json');
  const serverScript = path.join(__dirname, 'mcp-server', 'ccs-mcp.mjs').replace(/\\/g, '/');

  if (!useNpx && !fs.existsSync(serverScript)) {
    console.error(`[install] Не найден файл MCP-сервера: ${serverScript}`);
    process.exit(1);
  }

  fs.mkdirSync(configDir, { recursive: true });

  let cfg = { mcpServers: {} };
  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8').trim();
    if (raw) {
      try {
        cfg = JSON.parse(raw);
      } catch (err) {
        const backupPath = `${configPath}.broken-${Date.now()}.bak`;
        fs.copyFileSync(configPath, backupPath);
        console.error(`[install] Ошибка чтения ${configPath}: ${err.message}`);
        console.error(`          Резервная копия сохранена в ${backupPath}`);
        process.exit(1);
      }
    }
    fs.copyFileSync(configPath, `${configPath}.bak`);
  }

  if (!cfg || typeof cfg !== 'object') cfg = {};
  if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};

  let pkgName = 'ai-tree-cursor';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf8'));
    if (pkg && pkg.name) pkgName = pkg.name;
  } catch (_) {}

  cfg.mcpServers['ai-tree-cursor'] = useNpx
    ? {
        command: process.platform === 'win32' ? 'npx.cmd' : 'npx',
        args: ['-y', `${pkgName}@latest`, '--port', String(port)],
        disabled: false,
      }
    : {
        command: 'node',
        args: [serverScript, '--port', String(port)],
        disabled: false,
      };

  fs.writeFileSync(configPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
  console.log(`[install] MCP-сервер "ai-tree-cursor" прописан в ${configPath}`);

  if (installSkills) {
    const srcSkillsDir = path.join(__dirname, 'skills');
    const dstSkillsDir = path.join(homeDir, '.agents', 'skills');
    const installed = [];
    if (fs.existsSync(srcSkillsDir)) {
      fs.mkdirSync(dstSkillsDir, { recursive: true });
      for (const entry of fs.readdirSync(srcSkillsDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        fs.cpSync(path.join(srcSkillsDir, entry.name), path.join(dstSkillsDir, entry.name), {
          recursive: true,
          force: true,
        });
        installed.push(entry.name);
      }
    }
    if (installed.length) {
      console.log(`[install] Установлены скиллы (${installed.join(', ')}) в ${dstSkillsDir}`);
    }
  }
}

function uninstallMcpAndSkills() {
  const homeDir = os.homedir();
  const configPath = path.join(homeDir, '.gemini', 'config', 'mcp_config.json');

  if (fs.existsSync(configPath)) {
    const raw = fs.readFileSync(configPath, 'utf8').trim();
    if (raw) {
      try {
        const cfg = JSON.parse(raw);
        if (cfg && cfg.mcpServers && Object.prototype.hasOwnProperty.call(cfg.mcpServers, 'ai-tree-cursor')) {
          fs.copyFileSync(configPath, `${configPath}.bak`);
          delete cfg.mcpServers['ai-tree-cursor'];
          fs.writeFileSync(configPath, `${JSON.stringify(cfg, null, 2)}\n`, 'utf8');
          console.log(`[uninstall] Запись "ai-tree-cursor" удалена из ${configPath}`);
        } else {
          console.log('[uninstall] Запись "ai-tree-cursor" в mcp_config.json не найдена (уже удалена).');
        }
      } catch (err) {
        console.error(`[uninstall] Не удалось разобрать ${configPath}: ${err.message}`);
      }
    }
  } else {
    console.log('[uninstall] Файл mcp_config.json не найден.');
  }

  if (!keepSkills) {
    const dstSkillsDir = path.join(homeDir, '.agents', 'skills');
    const bundledSkills = ['mesh-homework', 'token-efficiency'];
    const removed = [];
    for (const name of bundledSkills) {
      const target = path.join(dstSkillsDir, name);
      if (fs.existsSync(target)) {
        fs.rmSync(target, { recursive: true, force: true });
        removed.push(name);
      }
    }
    if (removed.length) {
      console.log(`[uninstall] Удалены скиллы (${removed.join(', ')}) из ${dstSkillsDir}`);
    }
  }

  if (!quiet) {
    console.log('');
    console.log('Осталось удалить расширение в браузере:');
    console.log('  1. Открой opera://extensions (или chrome://extensions).');
    console.log('  2. Нажми "Удалить" на карточке "AI Ёлка-курсор".');
    console.log('  3. Перезапусти Antigravity.');
  }
}

async function main() {
  const beforeVer = readLocalVersion();

  if (doUninstall) {
    uninstallMcpAndSkills();
    return;
  }

  if (checkOnly) {
    const remoteVer = await fetchRemoteVersion();
    if (!remoteVer) {
      console.log(`[install] Локальная версия: v${beforeVer} (удалённую прочитать не удалось).`);
      return;
    }
    if (compareSemver(remoteVer, beforeVer) > 0) {
      console.log(`[install] Доступно обновление: v${beforeVer} -> v${remoteVer}`);
    } else {
      console.log(`[install] Установлена актуальная версия: v${beforeVer}`);
    }
    return;
  }

  if (doUpdate) {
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
  }

  configureMcpAndSkills();

  const afterVer = readLocalVersion();
  if (!quiet) {
    console.log('');
    if (doUpdate && beforeVer !== afterVer) {
      console.log(`Обновлено: v${beforeVer} -> v${afterVer}`);
    } else {
      console.log(`Готово! Версия: v${afterVer}`);
    }
    console.log('');
    console.log('Осталось в браузере (Opera / Chrome / Edge / Brave / Яндекс):');
    console.log('  1. Открой opera://extensions (или chrome://extensions).');
    console.log('  2. Если ставишь впервые: включи "Режим разработчика" -> "Загрузить распакованное" -> выбери папку:');
    console.log(`     ${__dirname}`);
    console.log('     Если обновлял: просто нажми кнопку "Обновить" (↻) на карточке "AI Ёлка-курсор".');
    console.log('  3. Перезапусти Antigravity и проверь в попапе статус "CCS: подключён".');
    console.log('     (Для МЭШ разреши всплывающие окна на school.mos.ru.)');
  }
}

main().catch((err) => {
  console.error(`[install] Ошибка: ${err.message}`);
  process.exit(1);
});
