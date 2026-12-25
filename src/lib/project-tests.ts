export function projectTests(files: string[]) {
  const names = new Set(files);
  const commands: string[] = [];
  if (names.has('package.json')) {
    const manager = names.has('pnpm-lock.yaml') ? 'pnpm'
      : names.has('yarn.lock') ? 'yarn'
      : names.has('bun.lock') || names.has('bun.lockb') ? 'bun' : 'npm';
    commands.push(`${manager} test`);
  }
  if (names.has('Cargo.toml')) commands.push('cargo test');
  if (names.has('go.mod')) commands.push('go test ./...');
  if (['pyproject.toml', 'pytest.ini', 'setup.py', 'requirements.txt'].some(name => names.has(name))) {
    commands.push('python -m pytest');
  }
  return commands;
}
