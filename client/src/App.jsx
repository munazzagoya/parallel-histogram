import { useEffect, useMemo, useRef, useState } from 'react';
import {
  buildAnalysis,
  parallelVariants,
  parseIntegerList
} from './metrics.js';

const initialForm = {
  items: '1000000',
  bins: '16,256,4096',
  threads: '1,2,4,8',
  distribution: 'uniform',
  seed: '12345',
  warmups: '1',
  repeats: '7'
};

const serialSeries = { id: 'serial', label: 'Sequential', color: '#91a4b9' };

async function requestJson(url, options) {
  const response = await fetch(url, options);
  let payload = {};
  try {
    payload = await response.json();
  } catch {
    throw new Error(`The server returned an unreadable response (${response.status}).`);
  }
  if (!response.ok) {
    throw new Error(payload.error || `Request failed (${response.status}).`);
  }
  return payload;
}

function watchExperiment(id, onProgress) {
  return new Promise((resolve, reject) => {
    const source = new EventSource(`/api/experiments/${id}/events`);
    let finished = false;
    const finish = async (event) => {
      if (finished) {
        return;
      }
      finished = true;
      source.close();
      try {
        const details = JSON.parse(event.data);
        const experiment = await requestJson(`/api/experiments/${id}`);
        resolve({ ...experiment, terminalEvent: details });
      } catch (error) {
        reject(error);
      }
    };

    source.addEventListener('progress', (event) => {
      try {
        onProgress(JSON.parse(event.data));
      } catch (error) {
        source.close();
        reject(error);
      }
    });
    for (const status of ['completed', 'cancelled', 'failed']) {
      source.addEventListener(status, finish);
    }
    source.onerror = () => {
      if (!finished) {
        finished = true;
        source.close();
        reject(new Error('Lost the live progress connection. Check the saved run list.'));
      }
    };
  });
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes)) {
    return '—';
  }
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return `${value.toFixed(unit === 0 ? 0 : 1)} ${units[unit]}`;
}

function formatValue(value, digits = 2) {
  if (!Number.isFinite(value)) {
    return '—';
  }
  return value.toLocaleString(undefined, { maximumFractionDigits: digits });
}

function MetricChart({ title, subtitle, rows, series, valueKey, unit, referenceLine }) {
  const width = 620;
  const height = 250;
  const left = 55;
  const right = 18;
  const top = 18;
  const bottom = 38;
  const plotWidth = width - left - right;
  const plotHeight = height - top - bottom;
  const validRows = rows.filter((row) => Number.isFinite(row[valueKey]));
  if (validRows.length === 0) {
    return (
      <article className="chart-card">
        <div className="chart-heading">
          <div>
            <h3>{title}</h3>
            <p>{subtitle}</p>
          </div>
        </div>
        <div className="chart-empty">Matching completed runs will appear here.</div>
      </article>
    );
  }

  const xValues = [...new Set(validRows.map((row) => row.threads))].sort((a, b) => a - b);
  const yValues = validRows.map((row) => row[valueKey]);
  const yMax = Math.max(...yValues, referenceLine ?? 0, 0.0001) * 1.12;
  const xMin = Math.min(...xValues);
  const xMax = Math.max(...xValues);
  const x = (value) => left + (
    xMax === xMin
      ? plotWidth / 2
      : ((value - xMin) / (xMax - xMin)) * plotWidth
  );
  const y = (value) => top + plotHeight - (value / yMax) * plotHeight;
  const colors = new Map(series.map((entry) => [entry.id, entry.color]));

  return (
    <article className="chart-card">
      <div className="chart-heading">
        <div>
          <h3>{title}</h3>
          <p>{subtitle}</p>
        </div>
        <span className="chart-unit">{unit}</span>
      </div>
      <svg
        className="chart"
        viewBox={`0 0 ${width} ${height}`}
        role="img"
        aria-label={`${title} versus requested threads`}
      >
        {Array.from({ length: 5 }, (_, index) => {
          const value = (yMax * index) / 4;
          const coordinate = y(value);
          return (
            <g key={index}>
              <line className="chart-gridline" x1={left} x2={width - right} y1={coordinate} y2={coordinate} />
              <text className="chart-axis" x={left - 8} y={coordinate + 4} textAnchor="end">
                {formatValue(value, 1)}
              </text>
            </g>
          );
        })}
        {referenceLine !== undefined && referenceLine <= yMax && (
          <line
            className="chart-reference"
            x1={left}
            x2={width - right}
            y1={y(referenceLine)}
            y2={y(referenceLine)}
          />
        )}
        {xValues.map((value) => (
          <g key={value}>
            <line className="chart-tick" x1={x(value)} x2={x(value)} y1={top + plotHeight} y2={top + plotHeight + 5} />
            <text className="chart-axis" x={x(value)} y={height - 12} textAnchor="middle">
              {value}
            </text>
          </g>
        ))}
        {series.map((entry) => {
          const points = validRows
            .filter((row) => row.variant === entry.id || row.series === entry.id)
            .sort((a, b) => a.threads - b.threads);
          if (points.length === 0) {
            return null;
          }
          const path = points.map((point, index) =>
            `${index === 0 ? 'M' : 'L'} ${x(point.threads)} ${y(point[valueKey])}`
          ).join(' ');
          return (
            <g key={entry.id}>
              {points.length > 1 && (
                <path className="chart-line" d={path} stroke={colors.get(entry.id)} />
              )}
              {points.map((point) => (
                <circle
                  key={`${entry.id}-${point.threads}`}
                  className="chart-point"
                  cx={x(point.threads)}
                  cy={y(point[valueKey])}
                  r="4"
                  fill={colors.get(entry.id)}
                >
                  <title>{`${entry.label}, ${point.threads} threads: ${formatValue(point[valueKey])} ${unit}`}</title>
                </circle>
              ))}
            </g>
          );
        })}
      </svg>
      <div className="chart-legend">
        {series.map((entry) => (
          <span key={entry.id}>
            <i style={{ backgroundColor: entry.color }} />
            {entry.label}
          </span>
        ))}
      </div>
    </article>
  );
}

function Heatmap({ bins, threads, cells }) {
  const lookup = new Map(cells.map((cell) => [`${cell.threads}:${cell.bins}`, cell]));
  return (
    <div className="heatmap-scroll">
      <div
        className="heatmap-grid"
        style={{ '--column-count': bins.length }}
        role="table"
        aria-label="Atomic-to-private timing penalty by threads and bins"
      >
        <div className="heatmap-corner" role="columnheader">Threads / bins</div>
        {bins.map((bin) => (
          <div className="heatmap-label" role="columnheader" key={`bin-${bin}`}>
            {bin.toLocaleString()}
          </div>
        ))}
        {threads.map((thread) => (
          <div className="heatmap-row" role="row" key={`thread-${thread}`}>
            <div className="heatmap-label" role="rowheader">{thread} threads</div>
            {bins.map((bin) => {
              const cell = lookup.get(`${thread}:${bin}`);
              const winner = cell?.winner;
              const label = winner === 'atomic'
                ? 'Atomic wins'
                : winner === 'private'
                  ? 'Padded private wins'
                  : winner === 'tie'
                    ? 'Measured tie'
                    : 'No matching measurements';
              return (
                <div
                  key={`${thread}-${bin}`}
                  className={`heatmap-cell ${winner ? `winner-${winner}` : ''}`}
                  title={cell?.penalty === null || !cell
                    ? label
                    : `${label}: atomic / private = ${formatValue(cell.penalty)}×`}
                  role="cell"
                  aria-label={`${thread} threads, ${bin} bins: ${label}`}
                >
                  {cell?.penalty === null || !cell
                    ? <span className="heatmap-missing">—</span>
                    : <><b>{formatValue(cell.penalty)}×</b><small>{label}</small></>}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

function MechanismIllustration() {
  return (
    <section className="illustration-section">
      <div className="section-heading">
        <div>
          <span className="eyebrow">HOW THE METHODS DIFFER</span>
          <h2>Three costs to keep in mind</h2>
        </div>
        <span className="illustration-badge">Illustration only · not measured data</span>
      </div>
      <div className="mechanism-grid">
        <article className="mechanism-card contention-demo">
          <span className="mechanism-number">01</span>
          <h3>Shared-bin contention</h3>
          <div className="demo-lanes" aria-hidden="true">
            <span className="demo-lane"><i className="demo-dot dot-one" /></span>
            <span className="demo-lane"><i className="demo-dot dot-two" /></span>
            <span className="demo-lane"><i className="demo-dot dot-three" /></span>
            <b className="demo-bin">bin</b>
          </div>
          <p>Threads updating one shared bin compete to own its cache line.</p>
        </article>
        <article className="mechanism-card sharing-demo">
          <span className="mechanism-number">02</span>
          <h3>False sharing</h3>
          <div className="cache-line" aria-hidden="true">
            <span>thread 0</span><span>thread 1</span><span>thread 2</span>
          </div>
          <p>Independent counters can still share a cache line; padding separates rows.</p>
        </article>
        <article className="mechanism-card merge-demo">
          <span className="mechanism-number">03</span>
          <h3>Final merge</h3>
          <div className="merge-visual" aria-hidden="true">
            <span>private 0</span><span>private 1</span><span>private 2</span>
            <b aria-hidden="true">↓</b><strong>combined bins</strong>
          </div>
          <p>Privatization replaces update contention with allocation and a merge.</p>
        </article>
      </div>
    </section>
  );
}

export default function App() {
  const [form, setForm] = useState(initialForm);
  const [selectedVariants, setSelectedVariants] = useState(['atomic', 'private_padded']);
  const [focusBin, setFocusBin] = useState('256');
  const [theme, setTheme] = useState(() => localStorage.getItem('histogram-theme') || 'dark');
  const [system, setSystem] = useState(null);
  const [experiments, setExperiments] = useState([]);
  const [active, setActive] = useState(null);
  const [batch, setBatch] = useState(null);
  const [progress, setProgress] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const batchRef = useRef(null);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('histogram-theme', theme);
  }, [theme]);

  useEffect(() => {
    let mounted = true;
    Promise.all([
      requestJson('/api/system'),
      requestJson('/api/experiments')
    ]).then(([hardware, saved]) => {
      if (mounted) {
        setSystem(hardware);
        setExperiments(saved);
      }
    }).catch((loadError) => {
      if (mounted) {
        setError(loadError.message);
      }
    }).finally(() => {
      if (mounted) {
        setLoading(false);
      }
    });
    return () => {
      mounted = false;
    };
  }, []);

  const parsedBins = useMemo(() => {
    try {
      return parseIntegerList(form.bins, 'Bins', 1_048_576);
    } catch {
      return [];
    }
  }, [form.bins]);
  const parsedThreads = useMemo(() => {
    try {
      return parseIntegerList(form.threads, 'Threads', system?.logicalCores * 2 || 256);
    } catch {
      return [];
    }
  }, [form.threads, system]);
  useEffect(() => {
    if (parsedBins.length > 0 && !parsedBins.includes(Number(focusBin))) {
      setFocusBin(String(parsedBins[0]));
    }
  }, [parsedBins, focusBin]);
  const filters = useMemo(() => ({
    items: Number(form.items),
    distribution: form.distribution,
    seed: Number(form.seed),
    warmups: Number(form.warmups),
    repeats: Number(form.repeats),
    focusBins: [Number(focusBin)],
    bins: parsedBins,
    threads: parsedThreads
  }), [form, focusBin, parsedBins, parsedThreads]);
  const analysis = useMemo(
    () => buildAnalysis(experiments, filters),
    [experiments, filters]
  );
  const chartSeries = [serialSeries, ...parallelVariants];
  const batchPercentage = batch?.total
    ? Math.round((batch.completed / batch.total) * 100)
    : 0;

  function updateField(event) {
    const { name, value } = event.target;
    setForm((current) => ({ ...current, [name]: value }));
  }

  function toggleVariant(variant) {
    setSelectedVariants((current) => current.includes(variant)
      ? current.filter((entry) => entry !== variant)
      : [...current, variant]);
  }

  async function reloadExperiments() {
    setExperiments(await requestJson('/api/experiments'));
  }

  async function startMatrix(event) {
    event.preventDefault();
    if (batchRef.current) {
      return;
    }
    setError('');

    try {
      const items = Number(form.items);
      const seed = Number(form.seed);
      const warmups = Number(form.warmups);
      const repeats = Number(form.repeats);
      const maxThreads = (system?.logicalCores ?? 8) * 2;
      if (!Number.isSafeInteger(items) || items < 1 || items > 100_000_000) {
        throw new Error('Items must be a whole number from 1 to 100,000,000.');
      }
      if (!Number.isSafeInteger(seed) || seed < 0 || seed > Number.MAX_SAFE_INTEGER) {
        throw new Error('Seed must be a non-negative safe integer.');
      }
      if (!Number.isSafeInteger(warmups) || warmups < 1 || warmups > 100) {
        throw new Error('Warm-ups must be a whole number from 1 to 100.');
      }
      if (!Number.isSafeInteger(repeats) || repeats < 7 || repeats > 100) {
        throw new Error('Repeats must be a whole number from 7 to 100.');
      }
      const bins = parseIntegerList(form.bins, 'Bins', 1_048_576);
      const threads = parseIntegerList(form.threads, 'Threads', maxThreads);
      if (selectedVariants.length === 0) {
        throw new Error('Select at least one parallel strategy.');
      }
      const configurations = [];
      for (const binCount of bins) {
        configurations.push({
          items,
          bins: binCount,
          distribution: form.distribution,
          seed,
          variant: 'serial',
          threads: 1,
          warmups,
          repeats
        });
        for (const variant of selectedVariants) {
          for (const threadCount of threads) {
            configurations.push({
              items,
              bins: binCount,
              distribution: form.distribution,
              seed,
              variant,
              threads: threadCount,
              warmups,
              repeats
            });
          }
        }
      }
      if (configurations.length > 120) {
        throw new Error('This matrix has more than 120 runs. Narrow the bin, thread, or strategy selection.');
      }

      const job = { cancelled: false };
      batchRef.current = job;
      setBatch({ completed: 0, total: configurations.length });
      for (let index = 0; index < configurations.length; index += 1) {
        if (job.cancelled) {
          break;
        }
        const config = configurations[index];
        setProgress(null);
        setBatch({ completed: index, total: configurations.length });
        const started = await requestJson('/api/experiments', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(config)
        });
        setActive(started);
        const completed = await watchExperiment(started.id, (eventData) => {
          setProgress(eventData);
        });
        setActive(null);
        if (completed.status === 'failed') {
          throw new Error(completed.error || 'The C++ benchmark failed.');
        }
        if (completed.status === 'cancelled') {
          job.cancelled = true;
          break;
        }
        setExperiments((current) => [
          completed,
          ...current.filter((record) => record.id !== completed.id)
        ]);
        setBatch({ completed: index + 1, total: configurations.length });
      }
      await reloadExperiments();
    } catch (runError) {
      setError(runError.message);
      try {
        await reloadExperiments();
      } catch (reloadError) {
        setError(`${runError.message} Saved run list could not be refreshed: ${reloadError.message}`);
      }
    } finally {
      batchRef.current = null;
      setActive(null);
      setProgress(null);
      setBatch(null);
    }
  }

  async function cancelMatrix() {
    if (!batchRef.current) {
      return;
    }
    batchRef.current.cancelled = true;
    setError('');
    if (active) {
      try {
        await requestJson(`/api/experiments/${active.id}`, { method: 'DELETE' });
      } catch (cancelError) {
        setError(cancelError.message);
      }
    }
  }

  return (
    <main className="app-shell">
      <header className="topbar">
        <a className="brand" href="#" aria-label="Parallel Histogram Lab home">
          <span className="brand-mark" aria-hidden="true"><i /><i /><i /><i /></span>
          <span>PARALLEL <b>LAB</b></span>
        </a>
        <div className="topbar-actions">
          <span className={`api-status ${loading ? 'is-loading' : system ? 'is-online' : 'is-offline'}`}>
            <i />{loading ? 'Connecting' : system ? 'Engine ready' : 'API unavailable'}
          </span>
          <button
            className="theme-toggle"
            type="button"
            onClick={() => setTheme((current) => current === 'dark' ? 'light' : 'dark')}
            aria-label={`Switch to ${theme === 'dark' ? 'light' : 'dark'} theme`}
          >
            {theme === 'dark' ? '☼' : '◐'}
          </button>
        </div>
      </header>

      <section className="hero">
        <div className="hero-copy">
          <span className="eyebrow">PARALLEL HISTOGRAM · EXPERIMENT WORKBENCH</span>
          <h1>When do shared bins<br /><em>stop scaling?</em></h1>
          <p>
            Measure global atomics against per-thread privatization. Same generated
            data, checked results, and timings from this machine.
          </p>
          <div className="hero-tags">
            <span>C++20</span><span>OpenMP</span><span>Measured runs only</span>
          </div>
        </div>
        <div className="hardware-card">
          <div className="hardware-topline"><span>THIS MACHINE</span><span className="hardware-icon">⌘</span></div>
          {system ? (
            <>
              <strong>{system.cpuModel}</strong>
              <div className="hardware-stats">
                <span><b>{system.logicalCores}</b> logical cores</span>
                <span><b>{formatBytes(system.totalMemoryBytes)}</b> RAM</span>
              </div>
              <small>{system.platform} · {system.architecture} · binding close / cores</small>
            </>
          ) : (
            <p className="muted-copy">Waiting for the local API and engine.</p>
          )}
        </div>
      </section>

      {error && (
        <div className="error-banner" role="alert">
          <span>{error}</span>
          <button type="button" onClick={() => setError('')} aria-label="Dismiss error">×</button>
        </div>
      )}

      <section className="workspace-grid">
        <form className="control-panel panel" onSubmit={startMatrix}>
          <div className="panel-title">
            <div><span className="eyebrow">01 / SET UP</span><h2>Experiment matrix</h2></div>
            <span className="panel-counter">C++ engine</span>
          </div>
          <p className="panel-intro">The UI runs configurations one at a time; each gets its own warm-up and verified repeats.</p>

          <div className="form-grid">
            <label>
              <span>Input items</span>
              <input name="items" type="number" min="1" max="100000000" value={form.items} onChange={updateField} />
            </label>
            <label>
              <span>Fixed seed</span>
              <input name="seed" type="number" min="0" value={form.seed} onChange={updateField} />
            </label>
            <label className="form-wide">
              <span>Bin counts <small>comma-separated</small></span>
              <input name="bins" value={form.bins} onChange={updateField} inputMode="numeric" />
            </label>
            <label className="form-wide">
              <span>Thread counts <small>max {system ? system.logicalCores * 2 : '—'}</small></span>
              <input name="threads" value={form.threads} onChange={updateField} inputMode="numeric" />
            </label>
            <label>
              <span>Distribution</span>
              <select name="distribution" value={form.distribution} onChange={updateField}>
                <option value="uniform">Uniform</option>
                <option value="normal">Normal</option>
                <option value="zipf">Zipf (s = 1.1)</option>
                <option value="single">Single bin</option>
              </select>
            </label>
            <label>
              <span>Warm-ups</span>
              <input name="warmups" type="number" min="1" max="100" value={form.warmups} onChange={updateField} />
            </label>
            <label>
              <span>Measured repeats</span>
              <input name="repeats" type="number" min="7" max="100" value={form.repeats} onChange={updateField} />
            </label>
          </div>

          <fieldset className="strategy-options">
            <legend>Parallel strategies</legend>
            <div className="strategy-grid">
              {parallelVariants.map((variant) => (
                <label key={variant.id} className="check-option">
                  <input
                    type="checkbox"
                    checked={selectedVariants.includes(variant.id)}
                    onChange={() => toggleVariant(variant.id)}
                  />
                  <i style={{ '--swatch': variant.color }} />
                  <span>{variant.label}</span>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="baseline-note">
            <span className="baseline-icon">↳</span>
            A sequential, one-thread baseline is added for every bin count.
          </div>

          <div className="form-actions">
            <button className="primary-button" type="submit" disabled={Boolean(batch) || loading || !system}>
              {batch ? 'Matrix running…' : 'Run selected matrix'}
              {!batch && <span aria-hidden="true">→</span>}
            </button>
            {batch && active && (
              <button className="cancel-button" type="button" onClick={cancelMatrix}>
                Cancel matrix
              </button>
            )}
          </div>
          {batch && (
            <div className="progress-card" role="status">
              <div className="progress-copy">
                <span>{active ? `${active.config.variant} · ${active.config.threads} threads · ${active.config.bins.toLocaleString()} bins` : 'Preparing next configuration'}</span>
                <b>{batch.completed} / {batch.total}</b>
              </div>
              <progress max={batch.total} value={batch.completed} />
              {progress && (
                <small>
                  {progress.phase === 'warmup' ? 'Warm-up' : 'Measured repeat'} {progress.completed} / {progress.total}
                </small>
              )}
            </div>
          )}
        </form>

        <section className="analysis-panel panel">
          <div className="panel-title">
            <div><span className="eyebrow">02 / COMPARE</span><h2>Measured performance</h2></div>
            <label className="focus-select">
              <span>Chart bins</span>
              <select value={focusBin} onChange={(event) => setFocusBin(event.target.value)}>
                {(parsedBins.length ? parsedBins : [Number(focusBin)]).map((bin) => (
                  <option value={bin} key={bin}>{bin.toLocaleString()}</option>
                ))}
              </select>
            </label>
          </div>
          <div className="chart-grid">
            <MetricChart
              title="Execution time"
              subtitle="Median total milliseconds"
              rows={analysis.rows}
              series={chartSeries}
              valueKey="time"
              unit="ms"
            />
            <MetricChart
              title="Speedup"
              subtitle="Serial median ÷ parallel median"
              rows={analysis.rows}
              series={chartSeries}
              valueKey="speedup"
              unit="×"
              referenceLine={1}
            />
            <MetricChart
              title="Efficiency"
              subtitle="Speedup ÷ median workers used"
              rows={analysis.rows}
              series={chartSeries}
              valueKey="efficiency"
              unit="×"
              referenceLine={1}
            />
            <MetricChart
              title="Atomic contention penalty"
              subtitle="Atomic median ÷ padded-private median"
              rows={analysis.penaltyRows.map((row) => ({ ...row, series: 'penalty' }))}
              series={[{ id: 'penalty', label: 'Atomic / private', color: '#f0786b' }]}
              valueKey="penalty"
              unit="×"
              referenceLine={1}
            />
          </div>
        </section>
      </section>

      <section className="lower-grid">
        <section className="heatmap-panel panel">
          <div className="panel-title">
            <div><span className="eyebrow">03 / FIND THE CROSSOVER</span><h2>Which method wins?</h2></div>
            <span className="heat-legend"><i className="legend-atomic" /> Atomic <i className="legend-private" /> Padded private</span>
          </div>
          <p className="panel-intro">Cells compare matching atomic and padded-private medians. A ratio below 1× means atomics were faster.</p>
          <Heatmap bins={parsedBins} threads={parsedThreads} cells={analysis.heatmap} />
        </section>

        <section className="findings-panel panel">
          <div className="panel-title">
            <div><span className="eyebrow">04 / READ THE DATA</span><h2>What these runs say</h2></div>
            <span className="finding-spark">✳</span>
          </div>
          <p className="findings-context">
            {analysis.compatibleCount} verified runs matching the current input size, distribution, seed and repeat settings.
          </p>
          <ul className="finding-list">
            {analysis.findings.map((finding) => <li key={finding}>{finding}</li>)}
          </ul>
          <p className="finding-footnote">These statements come from saved measurements only; missing comparisons are left blank.</p>
        </section>
      </section>

      <MechanismIllustration />

      <section className="history-section panel">
        <div className="panel-title">
          <div><span className="eyebrow">05 / RUN HISTORY</span><h2>Saved experiments</h2></div>
          <button className="quiet-button" type="button" onClick={() => reloadExperiments().catch((loadError) => setError(loadError.message))}>
            Refresh list
          </button>
        </div>
        {experiments.length === 0 ? (
          <div className="history-empty">Your verified runs will be saved here for comparison.</div>
        ) : (
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Status</th><th>Strategy</th><th>Items</th><th>Bins</th>
                  <th>Threads</th><th>Median time</th><th>Memory</th><th>Export</th>
                </tr>
              </thead>
              <tbody>
                {experiments.slice(0, 20).map((experiment) => (
                  <tr key={experiment.id}>
                    <td><span className={`status-pill status-${experiment.status}`}>{experiment.status}</span></td>
                    <td>{experiment.result?.selected_variant || experiment.config.variant}</td>
                    <td>{experiment.config.items.toLocaleString()}</td>
                    <td>{experiment.config.bins.toLocaleString()}</td>
                    <td>{experiment.result?.threads_requested ?? experiment.config.threads}</td>
                    <td>{experiment.result ? `${formatValue(experiment.result.metrics.total_ms.median, 3)} ms` : '—'}</td>
                    <td>{formatBytes(experiment.result?.private_memory_bytes ?? 0)}</td>
                    <td className="export-links">
                      {experiment.result && (
                        <>
                          <a href={`/api/experiments/${experiment.id}/export?format=json`}>JSON</a>
                          <a href={`/api/experiments/${experiment.id}/export?format=csv`}>CSV</a>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <footer className="page-footer">
        <span>Parallel Histogram Lab</span>
        <span>Every plotted point is backed by a verified local run.</span>
      </footer>
    </main>
  );
}
