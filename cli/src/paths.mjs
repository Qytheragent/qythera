// Keeps every file the agent touches inside the project folder, symlinks and junctions included.
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Resolves `p` (relative to `root`, or absolute) to a real path inside `root`.
 * A file that doesn't exist yet resolves through its deepest existing folder.
 * @param {string} root
 * @param {string} p
 * @returns {Promise<string>}
 */
export async function resolveInRoot(root, p) {
  const realRoot = await fs.realpath(root);
  const target = path.resolve(realRoot, p);
  // Walk up to the deepest part that exists, take its real path, then re-append the missing tail.
  let existing = target;
  const tail = [];
  for (;;) {
    try { existing = await fs.realpath(existing); break; } catch (e) {
      if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e;
      const parent = path.dirname(existing);
      if (parent === existing) break;
      tail.unshift(path.basename(existing));
      existing = parent;
    }
  }
  const real = path.join(existing, ...tail);
  const win = process.platform === 'win32';
  const rel = path.relative(win ? realRoot.toLowerCase() : realRoot, win ? real.toLowerCase() : real);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error(`outside the project folder: ${p}`);
  return real;
}
