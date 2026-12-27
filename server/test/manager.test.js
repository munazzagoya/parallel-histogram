import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ExperimentManager } from '../src/experiment-manager.js';

class FakeChild extends EventEmitter {
  constructor() {
    super();
    this.stdout = new EventEmitter();
    this.stderr = new EventEmitter();
  }

  kill() {
    queueMicrotask(() => this.emit('close', null, 'SIGTERM'));
    return true;
  }
}

function config() {
  return {
    items: 4096,
    bins: 64,
    distribution: 'uniform',
    seed: 5,
    variant: 'atomic',
    threads: 2,
    warmups: 1,
    repeats: 7,
    estimatedMemoryBytes: 16_896
  };
}

async function waitForTerminal(manager, id) {
  const record = await manager.getExperiment(id);
  if (['completed', 'cancelled', 'failed'].includes(record.status)) {
    return record;
  }
  return new Promise((resolve, reject) => {
    const unsubscribe = manager.subscribe(id, async (event) => {
      if (['completed', 'cancelled', 'failed'].includes(event.type)) {
        unsubscribe();
        try {
          resolve(await manager.getExperiment(id));
        } catch (error) {
          reject(error);
        }
      }
    });
  });
}

test('manager serializes runs, streams progress, and persists the result', async (context) => {
  const resultsDirectory = await mkdtemp(path.join(os.tmpdir(), 'histogram-manager-'));
  context.after(() => rm(resultsDirectory, { recursive: true, force: true }));
  let spawnOptions;
  const manager = new ExperimentManager({
    projectRoot: process.cwd(),
    enginePath: 'unused-engine',
    resultsDirectory,
    baseEnvironment: { PATH: '' },
    spawnProcess: (_executable, args, options) => {
      spawnOptions = { args, options };
      const child = new FakeChild();
      setTimeout(() => {
        child.stderr.emit('data', 'PROGRESS {"phase":"measuring","completed":1,"total":7}\n');
        child.stdout.emit('data', JSON.stringify({
          verified: true,
          items: 4096,
          bins: 64,
          distribution: 'uniform',
          variant: 'atomic',
          threads_requested: 2,
          seed: 5,
          warmups: 1,
          repeats: 7
        }));
        child.emit('close', 0, null);
      }, 10);
      return child;
    }
  });

  const started = await manager.start(config());
  await assert.rejects(manager.start(config()), { status: 409 });
  const terminal = await waitForTerminal(manager, started.id);
  assert.equal(terminal.status, 'completed');
  assert.equal(terminal.events.some((event) => event.type === 'progress'), true);
  assert.equal(spawnOptions.args.includes('--progress'), true);
  assert.equal(spawnOptions.options.env.OMP_PROC_BIND, 'close');
  assert.equal(spawnOptions.options.env.OMP_PLACES, 'cores');
  const persisted = JSON.parse(
    await readFile(path.join(resultsDirectory, `${started.id}.json`), 'utf8')
  );
  assert.equal(persisted.status, 'completed');
});

test('manager hides completion and holds its run lock until persistence finishes', async (context) => {
  const resultsDirectory = await mkdtemp(path.join(os.tmpdir(), 'histogram-completion-'));
  context.after(() => rm(resultsDirectory, { recursive: true, force: true }));
  const manager = new ExperimentManager({
    projectRoot: process.cwd(),
    enginePath: 'unused-engine',
    resultsDirectory,
    spawnProcess: () => {
      const child = new FakeChild();
      setTimeout(() => {
        child.stdout.emit('data', JSON.stringify({
          verified: true,
          items: 4096,
          bins: 64,
          distribution: 'uniform',
          variant: 'atomic',
          threads_requested: 2,
          seed: 5,
          warmups: 1,
          repeats: 7
        }));
        child.emit('close', 0, null);
      }, 10);
      return child;
    }
  });
  const originalPersist = manager.persist.bind(manager);
  let releaseFinalPersist;
  let finalPersistStarted;
  const finalPersistStartedPromise = new Promise((resolve) => {
    finalPersistStarted = resolve;
  });
  const finalPersistGate = new Promise((resolve) => {
    releaseFinalPersist = resolve;
  });
  let deferredFinalPersist = false;
  manager.persist = async (record, includeFinalizing) => {
    if (record.status === 'completed' && !deferredFinalPersist) {
      deferredFinalPersist = true;
      finalPersistStarted();
      await finalPersistGate;
    }
    await originalPersist(record, includeFinalizing);
  };

  const first = await manager.start(config());
  await finalPersistStartedPromise;
  const pending = await manager.getExperiment(first.id);
  assert.equal(pending.status, 'running');
  assert.equal(pending.events.some((event) => event.type === 'completed'), false);
  await assert.rejects(manager.start(config()), { status: 409 });
  releaseFinalPersist();

  const terminal = await waitForTerminal(manager, first.id);
  assert.equal(terminal.status, 'completed');
  assert.equal(terminal.events.at(-1).type, 'completed');
  const second = await manager.start(config());
  assert.equal((await waitForTerminal(manager, second.id)).status, 'completed');
});

test('manager marks a killed engine as cancelled', async (context) => {
  const resultsDirectory = await mkdtemp(path.join(os.tmpdir(), 'histogram-cancel-'));
  context.after(() => rm(resultsDirectory, { recursive: true, force: true }));
  const manager = new ExperimentManager({
    projectRoot: process.cwd(),
    enginePath: 'unused-engine',
    resultsDirectory,
    spawnProcess: () => new FakeChild()
  });

  const started = await manager.start(config());
  await new Promise((resolve) => setImmediate(resolve));
  await manager.cancel(started.id);
  const terminal = await waitForTerminal(manager, started.id);
  assert.equal(terminal.status, 'cancelled');
});
