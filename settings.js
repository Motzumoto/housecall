// Reads and changes Claude Code's own settings, CLAUDE.md and MCP servers. A copy is kept before every change.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { fits } from './lib.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HOME = process.env.HOUSECALL_CLAUDE_HOME || path.join(os.homedir(), '.claude'); // the override is for testing
const FILE = path.join(HOME, 'settings.json');
const MEMORY = path.join(HOME, 'CLAUDE.md');
const MCP = path.join(process.env.HOUSECALL_CLAUDE_HOME || os.homedir(), '.claude.json');
const schema = JSON.parse(fs.readFileSync(path.join(HERE, 'claude-settings-schema.json'), 'utf8'));
const bad = (message) => Object.assign(new Error(message), { code: 400 });
const read = () => (fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, 'utf8')) : {});

function save(file, text, backups) {
  if (fs.existsSync(file)) {
    fs.mkdirSync(backups, { recursive: true });
    const name = path.basename(file);
    fs.copyFileSync(file, path.join(backups, `${new Date().toISOString().replace(/[:.]/g, '-')}_${name}`));
    const old = fs.readdirSync(backups).filter((f) => f.endsWith('_' + name)).sort().slice(0, -30);
    for (const f of old) fs.rmSync(path.join(backups, f));
  }
  fs.writeFileSync(file + '.housecall', text);
  fs.renameSync(file + '.housecall', file);
}

export function getSettings() {
  const now = read();
  const known = Object.entries(schema).map(([key, s]) => ({ key, ...s, set: key in now, value: now[key] }));
  const extra = Object.keys(now).filter((k) => !(k in schema)).map((key) => ({ key, type: Array.isArray(now[key]) ? 'array' : typeof now[key], about: '', set: true, value: now[key] }));
  let servers = [];
  try { servers = Object.entries(JSON.parse(fs.readFileSync(MCP, 'utf8')).mcpServers || {}).map(([name, s]) => ({ name, about: s.url ? new URL(s.url).host : path.basename(s.command || '') })); } catch (e) { console.error('mcp list:', e.message); }
  return { settings: [...known, ...extra], raw: fs.existsSync(FILE) ? fs.readFileSync(FILE, 'utf8') : '{}', memory: fs.existsSync(MEMORY) ? fs.readFileSync(MEMORY, 'utf8') : '', servers };
}
export function setSetting(key, value, backups) {
  const now = read();
  if (typeof key !== 'string' || !(Object.hasOwn(schema, key) || Object.hasOwn(now, key))) throw bad('Claude Code has no setting by that name.');
  if (value === undefined || value === null) delete now[key];
  else if (Object.hasOwn(schema, key) && !fits(schema[key], value)) throw bad(`That value doesn't fit ${key}.`);
  else now[key] = value;
  save(FILE, JSON.stringify(now, null, 2) + '\n', backups);
}
export function setRaw(text, backups) {
  let v; try { v = JSON.parse(text); } catch (e) { throw bad(`Not saved. ${e.message}`); }
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad('Not saved. The file has to be one { } object.');
  save(FILE, text.trimEnd() + '\n', backups);
}
export const setMemory = (text, backups) => save(MEMORY, text, backups);

export function changeServer(claude, env, { name, config, remove }) {
  if (!/^[\w.-]{1,60}$/.test(name || '') || name.startsWith('-')) throw bad('Use letters, numbers, dots and dashes in the name.');
  if (!remove) { try { if (typeof JSON.parse(config) !== 'object') throw 0; } catch { throw bad('That config is not valid JSON.'); } }
  const args = remove ? ['mcp', 'remove', '-s', 'user', name] : ['mcp', 'add-json', '-s', 'user', name, config];
  return new Promise((yes, no) => execFile(claude, args, { env, cwd: os.homedir(), windowsHide: true, timeout: 40_000 }, (e, out, err) => (e ? no(bad((err || out || e.message).trim().slice(0, 300))) : yes())));
}
