import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp } from '../src/app.js';
import { ExperimentManager } from '../src/experiment-manager.js';

const projectRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../..'
);
const engineName = process.platform === 'win32'
  ? 'histogram_engine.exe'
  : 'histogram_engine';

test('REST API runs the C++ engine, streams progress, and exports its verified result', async (context) => {
  const resultsDirectory = await mkdtemp(path.join(os.tmpdir(), 'histogram-api-'));
  context.after(() => rm(resultsDirectory, { recursive: true, force: true }));
  const manager = new ExperimentManager({
    projectRoot,
    enginePath: path.join(projectRoot, 'build', engineName),
    resultsDirectory
  });
  const server = createServer(createApp(manager));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const address = server.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const startResponse = await fetch(`${baseUrl}/api/experiments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        items: 8192,
        bins: 64,
        distribution: 'single',
        seed: 3,
        variant: 'private_padded',
        threads: 2,
        warmups: 1,
        repeats: 7
      })
    });
    assert.equal(startResponse.status, 202);
    const started = await startResponse.json();

    const eventResponse = await fetch(
      `${baseUrl}/api/experiments/${started.id}/events`
    );
    const eventStream = await eventResponse.text();
    assert.match(eventStream, /event: progress/);
    assert.match(eventStream, /"phase":"measuring"/);
    assert.match(eventStream, /event: completed/);

    const resultResponse = await fetch(`${baseUrl}/api/experiments/${started.id}`);
    const result = await resultResponse.json();
    assert.equal(result.status, 'completed');
    assert.equal(result.result.verified, true);
    assert.equal(result.result.metrics.total_ms.samples.length, 7);
    assert.equal(result.result.private_memory_bytes, 1024);

    const csvResponse = await fetch(
      `${baseUrl}/api/experiments/${started.id}/export?format=csv`
    );
    assert.match(await csvResponse.text(), /total_ms_median/);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});
