# Viva Questions and Answers

## 1. What is the project trying to measure?

It measures how contention changes histogram performance as worker count,
number of bins, and input distribution change. It compares a serial
reference, a global mutex, atomics, private bins, padded private bins, and a
simple adaptive choice.

## 2. What is a histogram?

A histogram stores one counter per possible input value. For each input item,
the program increments the counter for that item's bin.

## 3. Why include a serial implementation?

It is the simple correctness reference and the baseline for speedup. Every
parallel result is compared bin-for-bin against it before the run is accepted.

## 4. Why is the global mutex a worst-case reference?

All threads take the same lock for each item. Only one thread can update a bin
at a time, even when two items target different bins.

## 5. What is different about global atomics?

Each bin is an atomic counter, so separate bins can be updated at once without
a single global mutex. Threads that update the same bin still contend on that
counter and its cache line.

## 6. Why use relaxed atomic ordering?

The increment only needs to be indivisible; it does not publish other data.
The parallel loop completes before the result is read, so stronger
ordering would add ordering guarantees this counter does not need.

## 7. How do private bins reduce contention?

Each worker increments its own row of counters. Workers do not contend while
counting; after the loop, the program sums the rows into the final histogram.

## 8. What is false sharing?

Two threads can modify different counters that happen to occupy the same
cache line. Cache coherence then transfers ownership of that line even though
the counters are logically separate.

## 9. What does the padded layout change?

It aligns the allocation to 64 bytes and rounds each thread's row stride to a
multiple of eight 64-bit counters. That prevents neighboring rows from
sharing a boundary cache line in this layout.

## 10. How is the private-bin memory cost calculated?

The padded counters use `8 * threads * round_up(bins, 8)` bytes. For example,
the measured 16-bin, 16-thread pilot allocated 2,048 bytes for padded-private
counters. The reported figure does not include the input vector or final
histogram.

## 11. What does the merge cost?

For each output bin, the merge adds that bin's count from each worker. Its work
is proportional to bins times threads. It is included in total time and is
also reported separately.

## 12. How are the input and repeats controlled?

Each configuration uses a fixed seed; generation happens before the timed
repeats. The pilot used one warm-up and seven measured repeats on each
configuration, and the report gives medians and observed min/max ranges.

## 13. What does the contention slowdown mean?

It is the atomic median total time divided by padded-private median total time
for matching bins, thread count, data size, distribution, seed, warm-ups, and
repeats. A value above 1 means padded private was faster in that comparison.

## 14. What did the pilot actually show?

For 1M items with 16 bins, uniform data, and four threads, atomic median total
time was 18.7559 ms and padded-private time was 0.9817 ms, a measured ratio of
19.11x. Across the 20 matched atomic/padded comparisons in the pilot, no
atomic case was faster. This is a limited pilot, not a claim about all bin
counts or distributions.

## 15. Did performance keep improving beyond the physical core count?

The machine has four physical and eight logical processors. In the tested
1M-item cells, padded-private at 16 threads was faster than at eight, so the
pilot did not show an immediate oversubscription penalty. This small result
was not consistent enough to claim that 16 threads are generally better; the
full matrix and controlled Linux hardware-counter runs remain future work.
