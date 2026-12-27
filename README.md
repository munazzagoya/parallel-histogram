# Parallel Histogram

A C++20/OpenMP experiment comparing a sequential histogram, a globally locked
histogram, global atomic bins, per-thread private bins, cache-line-padded
private bins, and an adaptive heuristic. A Node/Express API runs and saves
verified experiments; a React dashboard plots completed measurements.

## Requirements

- Windows 11 with MSYS2 UCRT64, GCC with OpenMP, CMake, and Ninja
- Node.js and npm (the project was tested with Node 24.22.3 and npm 11.19.1)

Install the MSYS2 UCRT64 C++ toolchain, CMake, and Ninja if they are not
already installed. From PowerShell, add their directories for the current
session and install the Node dependencies once:

```powershell
$env:Path = "C:\msys64\ucrt64\bin;C:\msys64\usr\bin;$env:Path"
npm install
```

If MSYS2 is installed elsewhere, set `HISTOGRAM_MSYS2_ROOT` to its root
directory before building or starting the app.

## One-command start

```powershell
npm start
```

This builds the Release C++ engine and production React app, then starts the
Express server, which serves both the API and dashboard. Open
<http://localhost:3001>. The first build may take longer than subsequent starts.
Use Ctrl+C in that terminal to stop the server.

The dashboard accepts comma-separated bin and thread lists and runs the
selected experiment matrix sequentially. Results are saved under `results/`;
each completed result includes the raw repeat samples and min/median/max
statistics. The dashboard can export individual runs as JSON or CSV.

## Development and tests

For frontend development, use two terminals:

```powershell
npm run start:api
npm run dev:ui
```

Open <http://127.0.0.1:5173>; Vite proxies `/api` requests to the Express API.

Build both production components without starting the server, or run the
checks:

```powershell
npm run build
npm test
ctest --test-dir build --output-on-failure
```

The C++ tests compare each counting strategy with the sequential result.
Backend tests cover validation, single-run behavior, persistence, SSE,
exports, and static UI routing; client tests cover experiment analysis.

## Standalone C++ engine

```powershell
.\build\histogram_engine.exe --items 1000000 --bins 256 --seed 12345 --distribution uniform --variant private_padded --threads 4 --warmups 1 --repeats 7
```

Variants are `serial`, `mutex`, `atomic`, `private`, `private_padded`, and
`adaptive`. Distributions are `uniform`, `normal`, `zipf` (exponent 1.1), and
`single`. Input data and the sequential reference are prepared before timed
repeats; each run is checked against that reference. The total timing includes
strategy selection, allocation, counting, and merging. Data generation,
reference construction, and correctness validation are outside that total;
validation time is reported separately. At least seven measured repeats are
required.

The adaptive variant samples up to 4,096 input positions. It selects atomics
when the bin count is at least 64 times the requested thread count and the
largest sampled bin is no more than 5% of the sample; otherwise it selects
padded private bins. This is a fixed heuristic, not a claim that the selected
method is optimal.

The engine reports `threads_used_samples` as well as requested threads. The
backend sets `OMP_PROC_BIND=close`, `OMP_PLACES=cores`, and
`OMP_DYNAMIC=FALSE`. Memory validation uses currently available system memory;
avoid running other memory-intensive work during large experiments.

## API

- `GET /api/health` and `GET /api/system` report service and machine details.
- `POST /api/experiments` validates and starts one run; a second concurrent run
  is rejected.
- `GET /api/experiments` lists saved and active experiments.
- `GET /api/experiments/:id` reads a run.
- `DELETE /api/experiments/:id` requests cancellation.
- `GET /api/experiments/:id/events` streams progress and lifecycle events using
  Server-Sent Events.
- `GET /api/experiments/:id/export?format=json` or `?format=csv` exports a
  completed run.

The C++ executable is launched with an argument array (not a shell command).
The API limits accepted threads to twice the machine's logical processor count.
Set `PORT` or `HISTOGRAM_RESULTS_DIR` to override the defaults.

## Project evidence

- [REPORT.md](./REPORT.md) explains the method, measured pilot results, full
  matrix estimate, interpretation, and limitations.
- [VIVA.md](./VIVA.md) contains 15 viva questions and answers based on the code
  and measured pilot.

The checked pilot measured 1,000,000 items, 16 bins, uniform data, and four
threads: atomic median total time was 18.7559 ms; padded-private median total
time was 0.9817 ms, a 19.11x ratio. This is one real pilot cell, not a
general-performance claim; see [REPORT.md](./REPORT.md) for its scope and
other measured cells.

The pilot is not the full requested matrix. The 10M and 100M sizes, larger bin
counts, normal and Zipf distributions, and many mutex/private cases remain
unrun. This Windows setup has no WSL installation or `perf`, so hardware
cache-miss and cache-line-bouncing counters were not collected. The measured
JSON files in `results/` are included because the report relies on them;
`.gitignore` excludes build outputs, dependencies, environment files, logs,
and temporary files instead.

## Author

Munazza Goya

