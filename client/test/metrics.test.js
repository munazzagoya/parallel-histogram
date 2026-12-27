import test from 'node:test';
import assert from 'node:assert/strict';
import { buildAnalysis, parseIntegerList } from '../src/metrics.js';

function run({ variant, threads, bins = 16, time }) {
  return {
    status: 'completed',
    createdAt: '2026-01-01T00:00:00.000Z',
    config: {
      items: 1000,
      bins,
      distribution: 'uniform',
      seed: 1,
      warmups: 1,
      repeats: 7,
      variant,
      threads
    },
    result: {
      verified: true,
      threads_used_samples: Array(7).fill(threads),
      metrics: { total_ms: { median: time } }
    }
  };
}

test('thread and bin lists are validated, de-duplicated, and sorted', () => {
  assert.deepEqual(parseIntegerList('4, 1,4,2', 'threads', 16), [1, 2, 4]);
  assert.throws(() => parseIntegerList('1,zero', 'threads', 16), /whole numbers/);
  assert.throws(() => parseIntegerList('', 'bins', 1048576), /at least one/);
});

test('analysis uses only verified, matching runs and computes penalty and speedup', () => {
  const records = [
    run({ variant: 'serial', threads: 1, time: 10 }),
    run({ variant: 'atomic', threads: 2, time: 8 }),
    run({ variant: 'private_padded', threads: 2, time: 4 }),
    run({ variant: 'atomic', threads: 4, time: 2 }),
    run({ variant: 'private_padded', threads: 4, time: 4 })
  ];
  const analysis = buildAnalysis(records, {
    items: 1000,
    distribution: 'uniform',
    seed: 1,
    warmups: 1,
    repeats: 7,
    focusBins: [16],
    threads: [1, 2, 4]
  });

  assert.equal(analysis.compatibleCount, 5);
  assert.equal(analysis.heatmap.find((cell) => cell.threads === 2).penalty, 2);
  assert.equal(analysis.heatmap.find((cell) => cell.threads === 4).winner, 'atomic');
  assert.equal(analysis.rows.find((row) => row.variant === 'atomic' && row.threads === 2).speedup, 1.25);
});
