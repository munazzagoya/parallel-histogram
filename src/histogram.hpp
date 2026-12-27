#pragma once

#include <cstddef>
#include <cstdint>
#include <string_view>
#include <vector>

namespace histogram {

enum class Distribution {
    uniform,
    normal,
    zipf,
    single
};

enum class Variant {
    serial,
    mutex,
    atomic,
    private_bins,
    private_padded,
    adaptive
};

struct RunResult {
    std::vector<std::uint64_t> counts;
    Variant variant;
    Variant selected_variant;
    int threads_used = 1;
    double validation_ms = 0.0;
    double selection_ms = 0.0;
    double allocation_ms = 0.0;
    double count_ms = 0.0;
    double merge_ms = 0.0;
    double total_ms = 0.0;
    std::size_t private_memory_bytes = 0;
};

Distribution parse_distribution(std::string_view name);
std::string_view distribution_name(Distribution distribution);
Variant parse_variant(std::string_view name);
std::string_view variant_name(Variant variant);

std::vector<std::uint32_t> generate_data(
    std::size_t item_count,
    std::size_t bin_count,
    Distribution distribution,
    std::uint64_t seed);

std::vector<std::uint64_t> count_serial(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count);

RunResult run_histogram(
    const std::vector<std::uint32_t>& data,
    std::size_t bin_count,
    Variant variant,
    int thread_count);

} // namespace histogram
