#!/usr/bin/env node
/**
 * One-command installer for AI Ёлка-курсор (CCS MCP + Antigravity skills).
 * Zero external dependencies. Requires Node.js 22+.
 *
 * Usage:
 *   node setup.mjs                   # configure local MCP + install skills
 *   node setup.mjs --port 9333       # custom WebSocket port
 *   node setup.mjs --npx             # configure MCP via npx (for published npm package)
 *   node setup.mjs --no-skills       # skip installing bundled skills
 *   node setup.mjs --quiet           # compact output (used by update.bat / update.sh)
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const args = process.argv.slice(2);
let port = 9333;
let useNpx = false;
let installSkills = true;
let quiet = false;

for (let i = 0; i < args.length; i++) {
  const a = args[i];
  if (a === '--port' && args[i + 1]) {
    port = Math.max(1024, Math.min(65535, Number(args[++i]) || 9333));
  } else if (a === '--npx') {
    useNpx = true;
  } else if (a === '--no-skills') {
    installSkills = false;
  } else if (a === '--quiet') {
    quiet = true;
  }
}

const major = Number(process.versions.node.split('.')[0]);
if (!Number.isFinite(major) || major < 22) {
  console.error(`[setup] Требуется Node.js 22+ (установлен ${process.versions.node}).`);
  console.error('        Скачать: https://nodejs.org/');
  process.exit(1);
}

const homeDir = os.homedir();
const configDir = path.join(homeDir, '.gemini', 'config');
const configPath = path.join(configDir, 'mcp_config.json');
const serverScript = path.join(__dirname, 'mcp-server', 'ccs-mcp.mjs').replace(/\\/g, '/');

if (!useNpx && !fs.existsSync(serverScript)) {
  console.error(`[setup] Не найден файл MCP-сервера: ${serverScript}`);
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
      console.error(`[setup] Ошибка чтения ${configPath}: ${err.message}`);
      console.error(`        Резервная копия сохранена в ${backupPath}`);
      process.exit(1);
    }
  }
  const backupPath = `${configPath}.bak`;
  fs.copyFileSync(configPath, backupPath);
}

if (!cfg || typeof cfg !== 'object') cfg = {};
if (!cfg.mcpServers || typeof cfg.mcpServers !== 'object') cfg.mcpServers = {};

const pkgPath = path.join(__dirname, 'package.json');
let pkgName = 'ai-tree-cursor';
try {
  const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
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
console.log(`[setup] MCP-сервер "ai-tree-cursor" прописан в ${configPath}`);

const installedSkills = [];
if (installSkills) {
  const srcSkillsDir = path.join(__dirname, 'skills');
  const dstSkillsDir = path.join(homeDir, '.agents', 'skills');
  if (fs.existsSync(srcSkillsDir)) {
    fs.mkdirSync(dstSkillsDir, { recursive: true });
    for (const entry of fs.readdirSync(srcSkillsDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const src = path.join(srcSkillsDir, entry.name);
      const dst = path.join(dstSkillsDir, entry.name);
      fs.cpSync(src, dst, { recursive: true, force: true });
      installedSkills.push(entry.name);
    }
  }
  if (installedSkills.length) {
    console.log(`[setup] Установлены скиллы (${installedSkills.join(', ')}) в ${dstSkillsDir}`);
  }
}

if (!quiet) {
  console.log('');
  console.log('Готово! Осталось 3 шага:');
  console.log('  1. Перезапусти Antigravity (или обнови MCP-серверы).');
  console.log('  2. В Opera / Chrome / Edge / Brave / Яндекс открой chrome://extensions (opera://extensions),');
  console.log('     включи "Режим разработчика" -> "Загрузить распакованное" -> выбери папку:');
  console.log(`     ${__dirname}`);
  console.log('  3. Открой попап расширения и убедись, что статус "CCS: подключён".');
  console.log('     (Для МЭШ разреши всплывающие окна на school.mos.ru, чтобы работала кнопка "Перейти".)');
}
