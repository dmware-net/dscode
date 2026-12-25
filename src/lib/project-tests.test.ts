import { expect, it } from 'vitest';
import { projectTests } from './project-tests';

it('offers each project test command once and respects package manager lockfiles', () => {
  expect(projectTests(['Cargo.toml', 'pnpm-lock.yaml', 'package.json', 'go.mod', 'pytest.ini', 'setup.py']))
    .toEqual(['pnpm test', 'cargo test', 'go test ./...', 'python -m pytest']);
  expect(projectTests(['package.json'])).toEqual(['npm test']);
  expect(projectTests(['package.json; echo unexpected', 'yarn.lock'])).toEqual([]);
});
