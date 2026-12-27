import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const msysRoot = process.env.HISTOGRAM_MSYS2_ROOT || 'C:\\msys64';
const toolDirectories = [
  path.join(msysRoot, 'ucrt64', 'bin'),
  path.join(msysRoot, 'usr', 'bin')
];
const environment = { ...process.env };
environment.PATH = [...toolDirectories, process.env.PATH || ''].join(path.delimiter);

for (const args of [
  ['-S', projectRoot, '-B', path.join(projectRoot, 'build'), '-G', 'Ninja', '-DCMAKE_BUILD_TYPE=Release'],
  ['--build', path.join(projectRoot, 'build')]
]) {
  const result = spawnSync('cmake', args, {
    cwd: projectRoot,
    env: environment,
    stdio: 'inherit',
    windowsHide: true
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exitCode = result.status ?? 1;
    break;
  }
}
