export const parallelVariants = [
  { id: 'mutex', label: 'Global mutex', color: '#e58b59' },
  { id: 'atomic', label: 'Global atomic', color: '#f0bd5a' },
  { id: 'private', label: 'Private bins', color: '#55b6a8' },
  { id: 'private_padded', label: 'Padded private', color: '#6f9ff2' },
  { id: 'adaptive', label: 'Adaptive', color: '#bd8bea' }
];

export function parseIntegerList(text, label, maximum) {
  const pieces = text.split(',').map((piece) => piece.trim()).filter(Boolean);
  if (pieces.length === 0) {
    throw new Error(`${label} needs at least one value.`);
  }
  const values = pieces.map((piece) => {
    const value = Number(piece);
    if (!Number.isSafeInteger(value) || value < 1 || value > maximum) {
      throw new Error(`${label} values must be whole numbers from 1 to ${maximum}.`);
    }
    return value;
  });
  return [...new Set(values)].sort((left, right) => left - right);
}

function measuredRecord(record, filters) {
  const { config, result } = record;
  return record.status === 'completed' &&
    result?.verified === true &&
    config.items === filters.items &&
    config.distribution === filters.distribution &&
    config.seed === filters.seed &&
    config.warmups === filters.warmups &&
    config.repeats === filters.repeats;
}

function latestRun(records, bins, variant, threads) {
  return records
    .filter((record) =>
      record.config.bins === bins &&
      record.config.variant === variant &&
      record.config.threads === threads
    )
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))[0];
}

function actualThreads(record) {
  const values = record.result.threads_used_samples;
  if (!Array.isArray(values) || values.length === 0) {
    return record.config.threads;
  }
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? (sorted[middle - 1] + sorted[middle]) / 2
    : sorted[middle];
}

export function buildAnalysis(records, filters) {
  const compatible = records.filter((record) => measuredRecord(record, filters));
  const baseline = latestRun(compatible, filters.focusBins[0], 'serial', 1);
  const baselineTime = baseline?.result.metrics.total_ms.median;
  const rows = [];
  const penaltyRows = [];
  const heatmap = [];
  const analysisBins = filters.bins ?? filters.focusBins;

  for (const bins of analysisBins) {
    for (const threads of filters.threads) {
      const atomic = latestRun(compatible, bins, 'atomic', threads);
      const padded = latestRun(compatible, bins, 'private_padded', threads);
      const atomicTime = atomic?.result.metrics.total_ms.median;
      const paddedTime = padded?.result.metrics.total_ms.median;
      const penalty = atomicTime > 0 && paddedTime > 0
        ? atomicTime / paddedTime
        : null;

      heatmap.push({
        bins,
        threads,
        penalty,
        winner: penalty === null
          ? null
          : penalty < 1
            ? 'atomic'
            : penalty > 1
              ? 'private'
              : 'tie'
      });

      if (bins === filters.focusBins[0] && penalty !== null) {
        penaltyRows.push({ threads, penalty });
      }

      if (bins !== filters.focusBins[0]) {
        continue;
      }
      const serial = latestRun(compatible, bins, 'serial', 1);
      const serialTime = serial?.result.metrics.total_ms.median;
      for (const variant of ['serial', ...parallelVariants.map((entry) => entry.id)]) {
        const runThreads = variant === 'serial' ? 1 : threads;
        if (variant === 'serial' && threads !== 1) {
          continue;
        }
        const record = latestRun(compatible, bins, variant, runThreads);
        if (!record) {
          continue;
        }
        const time = record.result.metrics.total_ms.median;
        const speedup = serialTime > 0 ? serialTime / time : null;
        const usedThreads = actualThreads(record);
        rows.push({
          bins,
          threads,
          variant,
          time,
          speedup,
          efficiency: speedup === null || usedThreads === 0
            ? null
            : speedup / usedThreads
        });
      }
    }
  }

  const measuredCells = heatmap.filter((cell) => cell.penalty !== null);
  const atomicWins = measuredCells.filter((cell) => cell.winner === 'atomic').length;
  const privateWins = measuredCells.filter((cell) => cell.winner === 'private').length;
  const findings = [];
  if (measuredCells.length === 0) {
    findings.push('Run matching atomic and padded-private cases to compare measured times.');
  } else {
    findings.push(
      `At matching thread/bin settings, atomics were faster in ${atomicWins} of ${measuredCells.length} measured comparisons; padded private bins were faster in ${privateWins}.`
    );
    const largestPenalty = measuredCells.reduce(
      (largest, cell) => cell.penalty > largest.penalty ? cell : largest
    );
    if (largestPenalty.penalty > 1) {
      findings.push(
        `The largest measured atomic slowdown was ${largestPenalty.penalty.toFixed(2)}× at ${largestPenalty.threads} threads and ${largestPenalty.bins.toLocaleString()} bins.`
      );
    } else {
      findings.push('No measured matching case showed atomics slower than padded privatization.');
    }
  }
  if (baseline && baselineTime > 0) {
    const fastest = rows
      .filter((row) => row.bins === filters.focusBins[0] && row.threads > 1 && row.speedup !== null)
      .sort((left, right) => right.speedup - left.speedup)[0];
    if (fastest) {
      findings.push(
        `The best measured speedup for ${filters.focusBins[0].toLocaleString()} bins was ${fastest.speedup.toFixed(2)}× with ${fastest.variant.replaceAll('_', ' ')} at ${fastest.threads} requested threads.`
      );
    }
  }

  return { rows, penaltyRows, heatmap, findings, compatibleCount: compatible.length };
}
