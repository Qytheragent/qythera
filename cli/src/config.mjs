// Local settings and model keys. Keys stay on this computer; an env var always wins over the file.
// shortcut: a 0600 file, not the OS keychain; move to the keychain once a module for it works in the single-file build.
import fs from 'node:fs/promises';
import path from 'node:path';
import { PROVIDERS } from './providers/index.mjs';

/** @typedef {{ provider?: string, model?: string, fallback?: { provider: string, model: string }, auto?: boolean, keys?: Record<string, string>, custom?: { baseURL: string, key?: string } }} Config */

export function configDir(env = process.env, platform = process.platform) {
  return platform === 'win32' ? path.win32.join(env.LOCALAPPDATA, 'Qythera') : path.posix.join(env.HOME, '.qythera');
}

/** @returns {Promise<Config>} */
export async function loadConfig(dir) {
  try { return JSON.parse(await fs.readFile(path.join(dir, 'config.json'), 'utf8')); } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
}

/** @param {Config} cfg */
export async function saveConfig(dir, cfg) {
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, 'config.json');
  await fs.writeFile(file, JSON.stringify(cfg, null, 2) + '\n', { mode: 0o600 });
  await fs.chmod(file, 0o600); // writeFile's mode only applies when it creates the file
}

/** @param {string} providerId @param {Config} cfg */
export function getKey(providerId, cfg, env = process.env) {
  const name = PROVIDERS[providerId]?.keyEnv;
  return (name && env[name]) || cfg.keys?.[providerId] || undefined;
}
