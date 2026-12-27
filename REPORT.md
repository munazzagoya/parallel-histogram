# Parallel Histogram with Privatization

## Objective

Measure the effect of contention on histogram construction as the requested
thread count increases. Compare a sequential baseline, one globally locked
bin array, global atomic bins, per-thread private bins, cache-line-padded
private bins, and a simple adaptive heuristic. The goal is to explain the
tradeoffs, not to assume that atomics or privatization always win.

## Hypotheses

These are predictions, not results:

1. A single global mutex should be a poor parallel strategy because every item
   takes the same lock.
2. Atomic increments should slow down as more threads update the same bins;
   skewed input should make this worse.
3. Private bins should reduce update contention, at the cost of more memory and
   a final merge proportional to bins times threads.
4. Padding thread rows to cache-line boundaries should reduce false sharing
   when adjacent rows share a cache line.
5. Adding threads beyond the physical core count may stop helping or regress
   because of scheduling and resource contention.

## Design and measurement method

The engine is C++20 with OpenMP. It creates seeded input before timing and
builds the serial reference histogram before timing. Each warm-up and measured
result is compared bin-for-bin with that reference. A benchmark run reports
validation, selection, allocation, counting, merge, and total time. The total
starts before strategy selection and allocation and ends after the merge; data
generation and reference construction are excluded. Validation is reported
separately. Each warm-up and measured repeat reuses the generated vector in
that process. Matching matrix cells regenerate the same data from the same
seed and generation settings.

The atomic variant uses `std::atomic<std::uint64_t>::fetch_add` with relaxed
ordering. The mutex variant takes one global mutex per item. The unpadded
private layout is a contiguous row per OpenMP thread; the padded layout uses a
64-byte-aligned allocation and rounds each row stride up to a multiple of eight
64-bit counters. Both private variants merge rows serially over bins. The
adaptive variant samples up to 4,096 positions and uses the documented fixed
bin-count/skew thresholds; its choice is a heuristic.

The backend runs one experiment at a time, saves JSON, streams progress over
SSE, and sets `OMP_PROC_BIND=close`, `OMP_PLACES=cores`, and
`OMP_DYNAMIC=FALSE`. The pilot used one warm-up and seven measured repeats per
configuration. Times below are milliseconds. Bracketed ranges are the minimum
and maximum of the seven measured total times; all comparisons and ratios use
the reported medians.

### Machine and toolchain

| Property | Measured environment |
|---|---|
| OS | Windows 11 Pro, version 10.0.26300 |
| CPU | Intel Core i5-10400H @ 2.60 GHz |
| Cores | 4 physical, 8 logical |
| Cache reported by Windows | 1 MiB L2, 8 MiB L3 |
| Installed memory | 15.61 GiB |
| C++ compiler | MSYS2 UCRT64 GCC 16.2.0 |
| Build tools | CMake 4.5.2; Ninja generator |
| Node.js / npm | 24.22.3 / 11.19.1 |

Builds use CMake Release mode and `-march=native` with OpenMP enabled.
The single-command production build served the UI and API successfully;
10 Node tests and both C++ CTest cases passed.

## Pilot scope and provenance

The completed pilot contains **58 distinct configuration cells**. Every
selected result was marked verified by the engine:

- 1,000,000 items, seed 12345, one warm-up, seven measured repeats
- 16 and 256 bins
- uniform and single-bin distributions
- 1, 2, 4, 8, and 16 requested threads for atomic and padded-private cases
- serial references at one thread
- additional unpadded-private and global-mutex cases at 16 bins

There are 79 saved, completed result records matching this pilot scope because
some cells were rerun during integration debugging. The analysis uses the
latest verified record for each of the 58 distinct cells; reruns are not
counted as additional configurations. A separate 10,000-item UI smoke run is
also saved, but is not used in the pilot tables.

The 58-cell pilot took 15.64 seconds of wall time across its two batches
(11.43 seconds and 4.21 seconds). This is an observed time for this small
pilot, not the full experiment.

### Atomic versus padded-private: 16 bins

For each cell, the table gives median total time (minimum-maximum) and the
contention slowdown `atomic median / padded-private median`.

| Threads | Uniform atomic ms | Uniform padded-private ms | Slowdown | Single-bin atomic ms | Single-bin padded-private ms | Slowdown |
|---:|---:|---:|---:|---:|---:|---:|
| 1 | 6.5536 (5.9239-9.4346) | 1.0195 (0.9024-1.0416) | 6.43x | 8.8588 (6.4904-9.9603) | 3.8758 (3.3547-4.0758) | 2.29x |
| 2 | 10.0843 (9.2044-11.1878) | 0.4487 (0.4238-0.6950) | 22.47x | 15.9713 (12.7808-18.7637) | 0.8515 (0.8450-0.8657) | 18.76x |
| 4 | 18.7559 (15.3095-30.0675) | 0.9817 (0.7175-1.5034) | 19.11x | 27.5936 (22.7174-30.6206) | 1.0990 (0.8479-1.2553) | 25.11x |
| 8 | 17.3670 (14.8123-19.3536) | 0.8814 (0.6482-1.3725) | 19.70x | 27.3431 (25.5765-28.9213) | 1.0523 (0.9504-2.3593) | 25.98x |
| 16 | 9.5266 (9.2951-10.2061) | 0.5411 (0.4534-0.6235) | 17.61x | 17.6483 (14.3554-18.1937) | 0.5409 (0.4851-0.7006) | 32.63x |

### Atomic versus padded-private: 256 bins

| Distribution | Threads | Atomic median ms | Padded-private median ms | Slowdown |
|---|---:|---:|---:|---:|
| Uniform | 1 | 10.3480 | 1.3000 | 7.96x |
| Uniform | 2 | 7.7489 | 0.6556 | 11.82x |
| Uniform | 4 | 11.2286 | 0.9000 | 12.48x |
| Uniform | 8 | 10.0668 | 0.5936 | 16.96x |
| Uniform | 16 | 6.3030 | 0.5276 | 11.95x |
| Single-bin | 1 | 14.2191 | 2.8925 | 4.92x |
| Single-bin | 2 | 15.9073 | 0.7315 | 21.75x |
| Single-bin | 4 | 24.5886 | 1.1731 | 20.96x |
| Single-bin | 8 | 27.9134 | 1.7079 | 16.34x |
| Single-bin | 16 | 15.9787 | 0.7822 | 20.43x |

All 20 matched atomic/padded-private comparisons in the pilot had a slowdown
greater than 1: padded private was faster in this measured subset. This does
not show that atomics never win; the pilot does not include large bin counts
or the normal and Zipf distributions.

### Privatization, merge, and false-sharing observations

At 16 bins, the unpadded/padded-private median-time ratios were:

| Distribution | 2 threads | 4 threads | 8 threads | 16 threads |
|---|---:|---:|---:|---:|
| Uniform | 2.44x | 2.22x | 1.24x | 0.99x |
| Single-bin | 0.94x | 0.87x | 0.89x | 1.10x |

The unpadded layout was slower in several uniform cases but was faster in some
single-bin cases. This timing comparison is suggestive, not proof of false
sharing: there was no hardware cache-line counter available, and seven repeats
showed variability. In the 16-bin, 16-thread case, padded-private used 2,048
bytes for private counters. At 256 bins and 16 threads it used 32,768 bytes.
The measured merge time was small for these two bin counts (for example,
0.0027 ms for 256-bin uniform and 16 threads); this says nothing about a
1,048,576-bin merge.

From the implementation's allocation formula, padded-private counter memory
is `8 * threads * round_up(bins, 8)` bytes. At 1,048,576 bins and 16 threads,
that is 134,217,728 bytes (128 MiB), before the shared output histogram and
input data. This is a calculated storage requirement, not a measured
benchmark result. The merge visits each bin and sums the per-thread rows, so
its work also grows with bins times threads. The pilot did not reach the point
where this storage or merge cost makes privatization lose.

## Analysis: required questions

### 1. How does the atomic penalty grow with thread count?

For 16 bins with uniform data, the measured ratio rose from 6.43x at one
thread to 22.47x at two, then varied between 17.61x and 19.70x at 4, 8, and
16 threads. With single-bin data, it rose from 2.29x at one thread to 25.11x
at four, 25.98x at eight, and 32.63x at sixteen. Thus the pilot supports a
large contention penalty, especially after adding workers, but the ratio is
not monotonic. The exact curve depends on distribution and timing variation.

### 2. How do bin count and data skew change it?

At eight threads, increasing bins from 16 to 256 reduced the measured
atomic/padded-private ratio from 19.70x to 16.96x for uniform data, and from
25.98x to 16.34x for single-bin data. The all-in-one-bin case remains a hot
atomic location regardless of the total bin count. This is consistent with
skew mattering, but only two small bin counts and two distributions were
tested; it is not evidence for the entire requested range.

### 3. When does privatization lose due to memory or merge cost?

It did not lose in the pilot: padded-private was faster in all 20 matched
atomic comparisons, and its merge time was small at 16 and 256 bins. The
counter-memory formula and `O(bins * threads)` merge explain why it can lose at
large bin counts, but the crossover point was not measured. The report does
not claim a measured crossover.

### 4. How much does false sharing matter?

At 16 bins, padding correlated with lower time in several uniform cases, but
not consistently in the single-bin cases. Because `perf c2c` was unavailable,
the pilot cannot separate cache-line bouncing from alignment, scheduling, and
run-to-run variation. A direct false-sharing measurement remains open.

### 5. What happens beyond the physical core count?

The machine has four physical and eight logical processors. At 16 requested
threads, the padded-private median was lower than at eight threads in the
tested cells; for example, 16-bin single-bin input measured 0.5409 ms at 16
threads versus 1.0523 ms at eight. Therefore the hypothesis of an immediate
slowdown beyond the physical-core count was **not confirmed by this pilot**.
The sample is small and the result is non-monotonic; it does not establish
that oversubscribing is generally beneficial.

## Speedup, efficiency, and interpretation

The dashboard calculates speedup as the serial median divided by the selected
variant's median for matching data settings. Efficiency divides speedup by
the median number of threads actually used, rather than only the requested
count. Contention slowdown is the atomic total-time median divided by the
padded-private total-time median at matching bins, threads, and input
settings. Throughput uses item count divided by total milliseconds. The saved
result JSON contains each repeat sample plus min, median, and max for the
reported timing metrics.

The mutex results provide a deliberately poor shared-lock reference. At 16
bins and 16 threads, its measured median was 53.8693 ms for uniform input and
40.2576 ms for single-bin input, compared with sub-millisecond padded-private
times. No atomic-win case appeared in the pilot; higher bin counts are an
important missing case for that question.

## Amdahl's law

Amdahl's law bounds speedup when a fraction of work remains serial:
`speedup <= 1 / (S + (1 - S) / P)`, where `S` is the serial fraction and `P`
is the worker count. This project has serial work such as allocation and the
private-bin merge, but the pilot does not fit a trustworthy `S` value. The
reported total includes allocation and merge, while data generation and
reference construction are outside the timed interval. Amdahl's law is
therefore used as an interpretation framework, not as a fitted performance
claim.

## Limitations and next work

- This is a pilot, not the full matrix: it omits 10M and 100M items, 4096 to
  1,048,576 bins, normal and Zipf distributions, and many mutex/private cases.
- The full matrix was not run. A simple linear item-volume projection from the
  pilot is about 4.32 hours for 1,560 configurations and 12,480 timed attempts
  (one warm-up plus seven repeats). It scales the observed 15.64-second pilot
  by the ratio of total item-visits, so it is only a rough planning estimate;
  larger histograms, Zipf generation, merging, and process overhead can make
  the actual runtime materially different.
- Windows Subsystem for Linux is not installed, and `perf` is unavailable on
  this native Windows setup. Consequently neither `perf stat` cache misses nor
  `perf c2c` cache-line bouncing were measured. No substitute hardware-counter
  values are claimed.
- CPU frequency, thermal state, and background machine load were not
  controlled. Seven repeats and medians reduce—but do not eliminate—noise.
- The adaptive strategy is a fixed sample-based heuristic. Its performance
  has not been compared across the full workload matrix.

The next experiment should include all requested sizes, bins, distributions,
and thread counts, preserve the saved raw samples, and repeat the study on
Linux if hardware performance counters are required.

## References checked

1. OpenMP Architecture Review Board, *OpenMP API Specification, Version 5.2*
   (2021). The official specification site and document were checked:
   <https://www.openmp.org/spec-html/5.2/openmp.html>
2. C++ working draft, `[atomics.order]`, checked for the definition of relaxed
   ordering and atomic indivisibility:
   <https://eel.is/c++draft/atomics.order>
3. Linux kernel documentation, “False Sharing,” checked for the cache-line
   coherence description and `perf c2c` guidance:
   <https://www.kernel.org/doc/html/latest/kernel-hacking/false-sharing.html>
4. Gene M. Amdahl, “Validity of the Single Processor Approach to Achieving
   Large Scale Computing Capabilities,” AFIPS '67 (1967), DOI
   <https://doi.org/10.1145/1465482.1465560>. The bibliographic record was
   checked through Crossref; the ACM page did not provide full-text access in
   this environment.
