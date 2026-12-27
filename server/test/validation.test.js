import test from 'node:test';
import assert from 'node:assert/strict';
import { validateExperimentRequest } from '../src/validation.js';

test('validation applies safe defaults and estimates memory', () => {
  const config = validateExperimentRequest(
    { items: 10_000, bins: 64 },
    { logicalCores: 4, availableMemoryBytes: 1024 * 1024 * 1024 }
  );
  assert.equal(config.variant, 'private_padded');
  assert.equal(config.repeats, 7);
  assert.equal(config.estimatedMemoryBytes, 10_000 * 4 + 64 * 8 * 3);
});

test('validation rejects unknown methods, excessive threads, and short runs', () => {
  const environment = {
    logicalCores: 4,
    availableMemoryBytes: 1024 * 1024 * 1024
  };
  assert.throws(
    () => validateExperimentRequest({ variant: 'shell' }, environment),
    /variant must be one of/
  );
  assert.throws(
    () => validateExperimentRequest({ threads: 9 }, environment),
    /threads must be an integer/
  );
  assert.throws(
    () => validateExperimentRequest({ repeats: 6 }, environment),
    /repeats must be an integer/
  );
  assert.throws(
    () => validateExperimentRequest({ variant: 'serial', threads: 2 }, environment),
    /serial variant uses exactly one thread/
  );
});
