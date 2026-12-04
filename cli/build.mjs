// Compiles src/main.mjs into one executable per OS/arch in ../release/ with Bun.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const TARGETS = [
  ['bun-windows-x64', 'qythera-agent-windows-x64.exe'],
  ['bun-linux-x64', 'qythera-agent-linux-x64'],
  ['bun-linux-arm64', 'qythera-agent-linux-arm64'],
  ['bun-darwin-arm64', 'qythera-agent-macos-arm64'],
  ['bun-darwin-x64', 'qythera-agent-macos-x64'],
];
const only = process.argv[2];
for (const [target, name] of TARGETS) {
  if (only && !name.includes(only)) continue;
  const out = path.join(here, '..', 'release', name);
  console.log(`${target} -> release/${name}`);
  const r = spawnSync('npx', ['bun', 'build', 'src/main.mjs', '--compile', '--minify', `--target=${target}`, '--outfile', out], { cwd: here, stdio: 'inherit', shell: true });
  if (r.status !== 0) process.exit(r.status ?? 1);
}
