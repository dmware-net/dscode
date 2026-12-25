import { copyFile, cp, mkdir, readFile, access } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const profile = process.argv[2] ?? 'release';
if (!['release', 'debug'].includes(profile)) throw new Error('Specify release or debug');
const output = join(root, 'target', profile);
const binary = join(root, 'bin', `node-${process.arch === 'arm64' ? 'aarch64' : 'x86_64'}-pc-windows-msvc.exe`);
const hashes = join(root, 'bin', 'allowed-hashes.json');
const allowed = JSON.parse(await readFile(hashes, 'utf8'));
const digest = createHash('sha256').update(await readFile(binary)).digest('hex');
if (!allowed.includes(digest)) throw new Error('Bundled Node.js hash mismatch');
const host = join(root, 'extension-host');
await access(join(host, 'dist', 'main.js'));
await access(join(output, 'dscode.exe'));
await mkdir(join(output, 'extension-host'), { recursive: true });
await Promise.all([
  copyFile(binary, join(output, 'node.exe')),
  copyFile(hashes, join(output, 'allowed-hashes.json')),
  copyFile(join(host, 'package.json'), join(output, 'extension-host', 'package.json')),
  cp(join(host, 'dist'), join(output, 'extension-host', 'dist'), {recursive: true}),
]);
console.log(`Staged Windows runtime in ${output}`);
