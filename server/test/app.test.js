import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/app.js';

async function withServer(app, callback) {
  const server = createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    await callback(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test('API validates starts and exports completed experiments', async () => {
  const id = '123e4567-e89b-42d3-a456-426614174000';
  const record = {
    id,
    status: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z',
    events: [
      { id: 1, type: 'progress', phase: 'measuring', completed: 1, total: 7 },
      { id: 2, type: 'completed', status: 'completed' }
    ],
    result: {
      items: 100,
      bins: 16,
      distribution: 'uniform',
      variant: 'atomic',
      selected_variant: 'atomic',
      threads_requested: 2,
      threads_used_samples: [2, 2],
      seed: 3,
      warmups: 1,
      repeats: 7,
      private_memory_bytes: 0,
      verified: true,
      metrics: {
        validation_ms: { min: 0.1, median: 0.2, max: 0.3, samples: [0.2] },
        selection_ms: { min: 0, median: 0, max: 0, samples: [0] },
        allocation_ms: { min: 0.1, median: 0.2, max: 0.3, samples: [0.2] },
        count_ms: { min: 1, median: 2, max: 3, samples: [2] },
        merge_ms: { min: 0, median: 0, max: 0, samples: [0] },
        total_ms: { min: 1, median: 2, max: 3, samples: [2] },
        throughput_mitems_per_second: {
          min: 0.05,
          median: 0.05,
          max: 0.05,
          samples: [0.05]
        }
      }
    }
  };
  const calls = [];
  const manager = {
    start: async (config) => {
      calls.push(config);
      return { id, status: 'queued', config };
    },
    listExperiments: async () => [record],
    getExperiment: async (requestId) => requestId === id ? record : null,
    cancel: async () => ({ id, status: 'cancelling' }),
    eventsFor: async () => record.events ?? [],
    subscribe: () => () => {}
  };

  await withServer(createApp(manager), async (baseUrl) => {
    const invalid = await fetch(`${baseUrl}/api/experiments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ repeats: 6 })
    });
    assert.equal(invalid.status, 400);
    await invalid.text();

    const started = await fetch(`${baseUrl}/api/experiments`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: 100, bins: 16, variant: 'atomic', threads: 2 })
    });
    assert.equal(started.status, 202);
    assert.equal((await started.json()).id, id);
    assert.equal(calls[0].repeats, 7);

    const listed = await fetch(`${baseUrl}/api/experiments`);
    assert.equal((await listed.json()).length, 1);

    const jsonExport = await fetch(`${baseUrl}/api/experiments/${id}/export?format=json`);
    assert.equal(jsonExport.status, 200);
    assert.equal((await jsonExport.json()).result.verified, true);

    const csvExport = await fetch(`${baseUrl}/api/experiments/${id}/export?format=csv`);
    assert.equal(csvExport.status, 200);
    assert.match(await csvExport.text(), /total_ms_median/);

    const events = await fetch(`${baseUrl}/api/experiments/${id}/events`);
    const eventStream = await events.text();
    assert.match(eventStream, /event: progress/);
    assert.match(eventStream, /event: completed/);

    record.status = 'running';
    const cancelled = await fetch(`${baseUrl}/api/experiments/${id}`, {
      method: 'DELETE'
    });
    assert.equal(cancelled.status, 202);
    assert.equal((await cancelled.json()).status, 'cancelling');
  });
});

test('production UI serves assets and client routes without catching API 404s', async () => {
  const uiDirectory = await mkdtemp(path.join(os.tmpdir(), 'histogram-ui-'));
  try {
    await writeFile(path.join(uiDirectory, 'index.html'), '<main>Histogram UI</main>');
    await writeFile(path.join(uiDirectory, 'app.js'), 'window.ready = true;');
    await withServer(createApp({}, { uiDirectory }), async (baseUrl) => {
      const home = await fetch(baseUrl);
      assert.equal(home.status, 200);
      assert.match(await home.text(), /Histogram UI/);

      const asset = await fetch(`${baseUrl}/app.js`);
      assert.equal(asset.status, 200);
      assert.match(await asset.text(), /window.ready/);

      const clientRoute = await fetch(`${baseUrl}/runs/latest`);
      assert.equal(clientRoute.status, 200);
      assert.match(await clientRoute.text(), /Histogram UI/);

      const missingApiRoute = await fetch(`${baseUrl}/api/not-found`);
      assert.equal(missingApiRoute.status, 404);
      assert.doesNotMatch(await missingApiRoute.text(), /Histogram UI/);
    });
  } finally {
    await rm(uiDirectory, { recursive: true, force: true });
  }
});
