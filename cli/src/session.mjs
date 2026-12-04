// One JSONL log per session in <configDir>/sessions/. Anything that looks like a key is removed first.
import fs from 'node:fs/promises';
import path from 'node:path';

const SECRET = new Set(['keys', 'key', 'apiKey', 'authorization']);
const scrub = v => Array.isArray(v) ? v.map(scrub)
  : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([k]) => !SECRET.has(k)).map(([k, x]) => [k, scrub(x)]))
  : v;

/** @param {string} dir the config folder */
export function openSession(dir) {
  const folder = path.join(dir, 'sessions');
  const file = path.join(folder, `${new Date().toISOString().replace(/[:.]/g, '-')}-${process.pid}.jsonl`);
  return {
    file,
    async append(entry) {
      await fs.mkdir(folder, { recursive: true, mode: 0o700 });
      await fs.appendFile(file, JSON.stringify(scrub(entry)) + '\n', { mode: 0o600 });
    },
  };
}
