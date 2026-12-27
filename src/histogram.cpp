#include "histogram.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstddef>
#include <limits>
#include <memory>
#include <mutex>
#include <new>
#include <random>
#include <stdexcept>
#include <string>
#include <unordered_map>

#include <omp.h>

namespace histogram {
namespace {

using Clock = std::chrono::steady_clock;

double elapsed_ms(Clock::time_point start, Clock::time_point finish)
{
    return std::chrono::duration<double, std::milli>(finish - start).count();
}

void increment_serial(
    const std::vector<std::uint32_t>& data,
    std::vector<std::uint64_t>& counts)
{
    for (const auto value : data) {
        ++counts[value];
    }
}

void validate_data(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count)
{
    if (bin_count == 0) {
        throw std::invalid_argument("bin count must be positive");
    }
    if (data.size() > static_cast<std::size_t>(std::numeric_limits<std::int64_t>::max())) {
        throw std::invalid_argument("input is too large for the parallel loop");
    }
    for (const auto value : data) {
        if (value >= bin_count) {
            throw std::invalid_argument("input value is outside the configured bins");
        }
    }
}

Variant choose_adaptive_variant(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count,
    int thread_count)
{
    constexpr std::size_t sample_limit = 4096;
    const auto sample_count = std::min(sample_limit, data.size());
    if (sample_count == 0 ||
        bin_count < static_cast<std::size_t>(thread_count) * 64) {
        return Variant::private_padded;
    }

    std::unordered_map<std::uint32_t, std::size_t> frequencies;
    frequencies.reserve(sample_count);
    std::size_t largest_bin = 0;
    for (std::size_t sample = 0; sample < sample_count; ++sample) {
        const auto index = sample * (data.size() / sample_count) +
            sample * (data.size() % sample_count) / sample_count;
        const auto frequency = ++frequencies[data[index]];
        largest_bin = std::max(largest_bin, frequency);
    }

    const double largest_share =
        static_cast<double>(largest_bin) / static_cast<double>(sample_count);
    return largest_share <= 0.05 ? Variant::atomic : Variant::private_padded;
}

class AlignedCounts {
public:
    explicit AlignedCounts(std::size_t count)
        : values_(static_cast<std::uint64_t*>(
              ::operator new(count * sizeof(std::uint64_t), std::align_val_t{64})))
        , count_(count)
    {
        std::fill_n(values_, count_, std::uint64_t{0});
    }

    ~AlignedCounts()
    {
        ::operator delete(values_, std::align_val_t{64});
    }

    AlignedCounts(const AlignedCounts&) = delete;
    AlignedCounts& operator=(const AlignedCounts&) = delete;

    std::uint64_t* data()
    {
        return values_;
    }

private:
    std::uint64_t* values_;
    std::size_t count_;
};

} // namespace

Distribution parse_distribution(std::string_view name)
{
    if (name == "uniform") {
        return Distribution::uniform;
    }
    if (name == "normal") {
        return Distribution::normal;
    }
    if (name == "zipf") {
        return Distribution::zipf;
    }
    if (name == "single") {
        return Distribution::single;
    }
    throw std::invalid_argument("distribution must be uniform, normal, zipf, or single");
}

std::string_view distribution_name(Distribution distribution)
{
    switch (distribution) {
    case Distribution::uniform:
        return "uniform";
    case Distribution::normal:
        return "normal";
    case Distribution::zipf:
        return "zipf";
    case Distribution::single:
        return "single";
    }
    throw std::invalid_argument("unknown distribution");
}

Variant parse_variant(std::string_view name)
{
    if (name == "serial") {
        return Variant::serial;
    }
    if (name == "mutex") {
        return Variant::mutex;
    }
    if (name == "atomic") {
        return Variant::atomic;
    }
    if (name == "private") {
        return Variant::private_bins;
    }
    if (name == "private_padded") {
        return Variant::private_padded;
    }
    if (name == "adaptive") {
        return Variant::adaptive;
    }
    throw std::invalid_argument(
        "variant must be serial, mutex, atomic, private, private_padded, or adaptive");
}

std::string_view variant_name(Variant variant)
{
    switch (variant) {
    case Variant::serial:
        return "serial";
    case Variant::mutex:
        return "mutex";
    case Variant::atomic:
        return "atomic";
    case Variant::private_bins:
        return "private";
    case Variant::private_padded:
        return "private_padded";
    case Variant::adaptive:
        return "adaptive";
    }
    throw std::invalid_argument("unknown variant");
}

std::vector<std::uint32_t> generate_data(
    std::size_t item_count,
    std::size_t bin_count,
    Distribution distribution,
    std::uint64_t seed)
{
    if (bin_count == 0 || bin_count > UINT32_MAX) {
        throw std::invalid_argument("bin count must be between 1 and UINT32_MAX");
    }

    std::mt19937_64 random(seed);
    std::vector<std::uint32_t> data(item_count);

    if (distribution == Distribution::single) {
        std::fill(data.begin(), data.end(), 0);
        return data;
    }

    if (distribution == Distribution::uniform) {
        std::uniform_int_distribution<std::uint32_t> choose_bin(
            0, static_cast<std::uint32_t>(bin_count - 1));
        for (auto& value : data) {
            value = choose_bin(random);
        }
        return data;
    }

    if (distribution == Distribution::normal) {
        const double mean = static_cast<double>(bin_count - 1) / 2.0;
        const double deviation = std::max(1.0, static_cast<double>(bin_count) / 6.0);
        std::normal_distribution<double> choose_bin(mean, deviation);
        for (auto& value : data) {
            const auto sample = static_cast<long long>(std::llround(choose_bin(random)));
            value = static_cast<std::uint32_t>(
                std::clamp(sample, 0LL, static_cast<long long>(bin_count - 1)));
        }
        return data;
    }

    std::vector<double> cumulative_weights;
    cumulative_weights.reserve(bin_count);
    double total_weight = 0.0;
    for (std::size_t rank = 1; rank <= bin_count; ++rank) {
        total_weight += 1.0 / std::pow(static_cast<double>(rank), 1.1);
        cumulative_weights.push_back(total_weight);
    }

    std::uniform_real_distribution<double> choose_rank(0.0, total_weight);
    for (auto& value : data) {
        const double sample = choose_rank(random);
        const auto rank = std::lower_bound(
            cumulative_weights.begin(), cumulative_weights.end(), sample);
        value = static_cast<std::uint32_t>(
            std::distance(cumulative_weights.begin(), rank == cumulative_weights.end()
                ? std::prev(rank)
                : rank));
    }
    return data;
}

std::vector<std::uint64_t> count_serial(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count)
{
    validate_data(data, bin_count);
    std::vector<std::uint64_t> counts(bin_count, 0);
    increment_serial(data, counts);
    return counts;
}

RunResult run_histogram(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count,
    Variant variant,
    int thread_count)
{
    if (thread_count < 1 || thread_count > 256) {
        throw std::invalid_argument("thread count must be between 1 and 256");
    }
    if (variant == Variant::serial && thread_count != 1) {
        throw std::invalid_argument("serial variant uses exactly one thread");
    }

    const auto validation_start = Clock::now();
    validate_data(data, bin_count);
    const auto validation_finish = Clock::now();

    RunResult result{};
    result.variant = variant;
    result.selected_variant = variant;
    result.threads_used = 1;
    result.validation_ms = elapsed_ms(validation_start, validation_finish);

    const auto total_start = Clock::now();
    if (variant == Variant::adaptive) {
        const auto selection_start = Clock::now();
        result.selected_variant =
            choose_adaptive_variant(data, bin_count, thread_count);
        result.selection_ms = elapsed_ms(selection_start, Clock::now());
    }

    const auto allocation_start = Clock::now();
    result.counts.assign(bin_count, 0);

    switch (result.selected_variant) {
    case Variant::serial: {
        result.allocation_ms = elapsed_ms(allocation_start, Clock::now());
        const auto count_start = Clock::now();
        increment_serial(data, result.counts);
        result.count_ms = elapsed_ms(count_start, Clock::now());
        break;
    }
    case Variant::mutex: {
        std::mutex bin_mutex;
        result.allocation_ms = elapsed_ms(allocation_start, Clock::now());
        const auto count_start = Clock::now();
        const auto item_count = static_cast<std::int64_t>(data.size());
#pragma omp parallel num_threads(thread_count)
        {
#pragma omp single
            result.threads_used = omp_get_num_threads();
#pragma omp for schedule(static)
            for (std::int64_t index = 0; index < item_count; ++index) {
                std::lock_guard<std::mutex> guard(bin_mutex);
                ++result.counts[data[static_cast<std::size_t>(index)]];
            }
        }
        result.count_ms = elapsed_ms(count_start, Clock::now());
        break;
    }
    case Variant::atomic: {
        if (bin_count > std::numeric_limits<std::size_t>::max() /
                sizeof(std::atomic<std::uint64_t>)) {
            throw std::length_error("atomic histogram is too large");
        }
        std::unique_ptr<std::atomic<std::uint64_t>[]> atomic_counts(
            new std::atomic<std::uint64_t>[bin_count]);
        for (std::size_t bin = 0; bin < bin_count; ++bin) {
            atomic_counts[bin].store(0, std::memory_order_relaxed);
        }
        result.allocation_ms = elapsed_ms(allocation_start, Clock::now());
        const auto count_start = Clock::now();
        const auto item_count = static_cast<std::int64_t>(data.size());
#pragma omp parallel num_threads(thread_count)
        {
#pragma omp single
            result.threads_used = omp_get_num_threads();
#pragma omp for schedule(static)
            for (std::int64_t index = 0; index < item_count; ++index) {
                atomic_counts[data[static_cast<std::size_t>(index)]].fetch_add(
                    1, std::memory_order_relaxed);
            }
        }
        result.count_ms = elapsed_ms(count_start, Clock::now());
        const auto merge_start = Clock::now();
        for (std::size_t bin = 0; bin < bin_count; ++bin) {
            result.counts[bin] = atomic_counts[bin].load(std::memory_order_relaxed);
        }
        result.merge_ms = elapsed_ms(merge_start, Clock::now());
        break;
    }
    case Variant::private_bins:
    case Variant::private_padded: {
        const bool padded = result.selected_variant == Variant::private_padded;
        if (padded && bin_count > std::numeric_limits<std::size_t>::max() - 7) {
            throw std::length_error("padded histogram is too large");
        }
        const std::size_t stride = padded
            ? (bin_count + 7) / 8 * 8
            : bin_count;
        if (stride > std::numeric_limits<std::size_t>::max() /
                static_cast<std::size_t>(thread_count) ||
            stride * static_cast<std::size_t>(thread_count) >
                std::numeric_limits<std::size_t>::max() / sizeof(std::uint64_t)) {
            throw std::length_error("private histogram is too large");
        }
        const auto slot_count = stride * static_cast<std::size_t>(thread_count);
        result.private_memory_bytes = slot_count * sizeof(std::uint64_t);

        std::vector<std::uint64_t> unpadded_counts;
        std::unique_ptr<AlignedCounts> padded_counts;
        if (padded) {
            padded_counts = std::make_unique<AlignedCounts>(slot_count);
        } else {
            unpadded_counts.assign(slot_count, 0);
        }
        result.allocation_ms = elapsed_ms(allocation_start, Clock::now());

        auto* local_counts = padded ? padded_counts->data() : unpadded_counts.data();
        const auto item_count = static_cast<std::int64_t>(data.size());
        const auto count_start = Clock::now();
#pragma omp parallel num_threads(thread_count)
        {
#pragma omp single
            result.threads_used = omp_get_num_threads();
            const auto thread_id = static_cast<std::size_t>(omp_get_thread_num());
            auto* thread_counts = local_counts + thread_id * stride;
#pragma omp for schedule(static)
            for (std::int64_t index = 0; index < item_count; ++index) {
                ++thread_counts[data[static_cast<std::size_t>(index)]];
            }
        }
        result.count_ms = elapsed_ms(count_start, Clock::now());

        const auto merge_start = Clock::now();
        for (std::size_t bin = 0; bin < bin_count; ++bin) {
            std::uint64_t total = 0;
            for (int thread = 0; thread < result.threads_used; ++thread) {
                total += local_counts[static_cast<std::size_t>(thread) * stride + bin];
            }
            result.counts[bin] = total;
        }
        result.merge_ms = elapsed_ms(merge_start, Clock::now());
        break;
    }
    case Variant::adaptive:
        throw std::logic_error("adaptive selection did not choose a counting strategy");
    }

    result.total_ms = elapsed_ms(total_start, Clock::now());
    return result;
}

} // namespace histogram
