import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from './app.js';
import { ExperimentManager } from './experiment-manager.js';

const serverDirectory = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(serverDirectory, '../..');
const executableName = process.platform === 'win32'
  ? 'histogram_engine.exe'
  : 'histogram_engine';
const msysRoot = process.env.HISTOGRAM_MSYS2_ROOT || 'C:\\msys64';
const enginePath = path.join(projectRoot, 'build', executableName);
const uiDirectory = path.join(projectRoot, 'client-dist');
const resultsDirectory = path.resolve(
  process.env.HISTOGRAM_RESULTS_DIR || path.join(projectRoot, 'results')
);
const manager = new ExperimentManager({
  projectRoot,
  enginePath,
  resultsDirectory
});
const app = createApp(manager, { uiDirectory });
const port = Number(process.env.PORT || 3001);

const server = app.listen(port, () => {
  const maxThreads = os.cpus().length * 2;
  console.log(`Parallel Histogram API listening on http://localhost:${port}`);
  console.log(`Maximum accepted thread count: ${maxThreads}`);
  console.log(`MSYS2 runtime: ${msysRoot}`);
});

server.on('error', (error) => {
  console.error('Could not start the API server:', error);
  process.exitCode = 1;
});
