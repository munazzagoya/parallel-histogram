import os from 'node:os';

export const distributions = ['uniform', 'normal', 'zipf', 'single'];
export const variants = [
  'serial',
  'mutex',
  'atomic',
  'private',
  'private_padded',
  'adaptive'
];

const defaults = {
  items: 1_000_000,
  bins: 256,
  distribution: 'uniform',
  seed: 12345,
  variant: 'private_padded',
  threads: 1,
  warmups: 1,
  repeats: 7
};

export class ValidationError extends TypeError {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function integerField(body, key, fallback, minimum, maximum) {
  const value = Object.hasOwn(body, key) ? body[key] : fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new ValidationError(`${key} must be an integer from ${minimum} to ${maximum}`);
  }
  return value;
}

export function validateExperimentRequest(
  body,
  { logicalCores = os.cpus().length, availableMemoryBytes = os.freemem() } = {}
) {
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    throw new ValidationError('request body must be a JSON object');
  }

  const allowedFields = new Set(Object.keys(defaults));
  const unknownFields = Object.keys(body).filter((key) => !allowedFields.has(key));
  if (unknownFields.length > 0) {
    throw new ValidationError(`unknown request fields: ${unknownFields.join(', ')}`);
  }

  const items = integerField(body, 'items', defaults.items, 1, 100_000_000);
  const bins = integerField(body, 'bins', defaults.bins, 1, 1_048_576);
  const seed = integerField(body, 'seed', defaults.seed, 0, Number.MAX_SAFE_INTEGER);
  const maxThreads = Math.max(1, logicalCores * 2);
  const threads = integerField(body, 'threads', defaults.threads, 1, maxThreads);
  const warmups = integerField(body, 'warmups', defaults.warmups, 1, 100);
  const repeats = integerField(body, 'repeats', defaults.repeats, 7, 100);
  const distribution = Object.hasOwn(body, 'distribution')
    ? body.distribution
    : defaults.distribution;
  const variant = Object.hasOwn(body, 'variant') ? body.variant : defaults.variant;

  if (!distributions.includes(distribution)) {
    throw new ValidationError(`distribution must be one of: ${distributions.join(', ')}`);
  }
  if (!variants.includes(variant)) {
    throw new ValidationError(`variant must be one of: ${variants.join(', ')}`);
  }
  if (variant === 'serial' && threads !== 1) {
    throw new ValidationError('serial variant uses exactly one thread');
  }

  const estimatedMemoryBytes = items * 4 + bins * 8 * (threads + 2);
  const memoryBudgetBytes = Math.floor(availableMemoryBytes * 0.8);
  if (estimatedMemoryBytes > memoryBudgetBytes) {
    throw new ValidationError('estimated histogram memory exceeds 80% of currently available RAM');
  }

  return {
    items,
    bins,
    distribution,
    seed,
    variant,
    threads,
    warmups,
    repeats,
    estimatedMemoryBytes
  };
}
