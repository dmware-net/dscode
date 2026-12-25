import { strict as assert } from 'node:assert';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { watch } from 'node:fs';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform !== 'win32') throw new Error('This smoke test requires Windows');
const exe = process.argv[2] ? resolve(process.argv[2]) : fileURLToPath(new URL('../target/release/dscode.exe', import.meta.url));
await access(exe);
const temp = join(tmpdir(), 'opencode');
await mkdir(temp, {recursive: true});
const root = await mkdtemp(join(temp, 'dscode-host-'));
const extensions = join(root, 'extensions');
const marker = join(root, 'result.json');

async function fixture(name, manifest, code) {
  const path = join(extensions, `dscodeprobe.${name}`);
  await mkdir(path, {recursive: true});
  await writeFile(join(path, 'package.json'), JSON.stringify({
    name, publisher: 'dscodeprobe', version: '1.0.0', engines: {vscode: '^1.90.0'}, main: 'index.js', ...manifest,
  }));
  await writeFile(join(path, 'index.js'), code);
}

let child;
let watcher;
let deadline;
try {
  await Promise.all([
    fixture('library', {activationEvents: ['onLanguage:python', 'onDebugResolve:python', 'workspaceContains:pyproject.toml'], contributes: {commands: [{command: 'dscodeprobe.answer', title: 'Probe Answer'}]}}, `
      const vscode = require('vscode');
      exports.activate = context => {
        context.subscriptions.push(vscode.commands.registerCommand('dscodeprobe.answer', n => n + 1));
        return {name: context.extension.id};
      };
    `),
    fixture('consumer', {activationEvents: ['onStartupFinished']}, `
      const vscode = require('vscode');
      const fs = require('node:fs');
      exports.activate = async context => {
        const dependency = vscode.extensions.getExtension('dscodeprobe.library');
        const lazy = !dependency.isActive;
        const result = await vscode.commands.executeCommand('dscodeprobe.answer', 41);
        const api = await dependency.activate();
        const collection = vscode.languages.createDiagnosticCollection('probe');
        context.subscriptions.push(collection);
        const uri = vscode.Uri.file(context.asAbsolutePath('index.js'));
        collection.set(uri, [new vscode.Diagnostic(new vscode.Range(0, 0, 0, 1), 'probe')]);
        const issues = vscode.languages.getDiagnostics(uri).length;
        collection.clear();
        const marker = ${JSON.stringify(marker)};
        fs.writeFileSync(marker + '.tmp', JSON.stringify({lazy, result, name: api.name, issues}));
        fs.renameSync(marker + '.tmp', marker);
      };
    `),
  ]);
  const done = new Promise((resolve, reject) => {
    watcher = watch(root, (_, name) => {
      if (name === 'result.json') resolve();
    });
    watcher.on('error', reject);
    deadline = setTimeout(() => reject(new Error('No result from the startup extension within 30 seconds')), 30000);
  });
  child = spawn(exe, [], {
    cwd: root, stdio: 'ignore',
    env: {...process.env, DSCODE_EXTENSIONS_DIR: extensions, WEBVIEW2_USER_DATA_FOLDER: join(root, 'profile')},
  });
  await Promise.race([done, once(child, 'exit').then(([code]) => {throw new Error(`DSCode exited early (${code})`);})]);
  const result = JSON.parse(await readFile(marker, 'utf8'));
  assert.deepEqual(result, {lazy: true, result: 42, name: 'dscodeprobe.library', issues: 1});
  console.log('Packaged extension host smoke test passed:', result);
} finally {
  clearTimeout(deadline);
  watcher?.close();
  if (child?.pid && child.exitCode === null) {
    spawnSync('taskkill.exe', ['/PID', String(child.pid), '/T', '/F'], {stdio: 'ignore'});
  }
  await rm(root, {recursive: true, force: true, maxRetries: 5});
}
