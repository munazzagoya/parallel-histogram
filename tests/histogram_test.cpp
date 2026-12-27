#include "histogram.hpp"

#include <cstdint>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <vector>

namespace {

void require(bool condition, std::string_view message)
{
    if (!condition) {
        throw std::runtime_error(std::string(message));
    }
}

void test_known_counts()
{
    const auto counts = histogram::count_serial({0, 1, 1, 4, 0}, 5);
    require(counts == std::vector<std::uint64_t>({2, 2, 0, 0, 1}),
        "serial counts should match the known histogram");
}

void test_seeded_generators()
{
    for (const auto distribution : {
             histogram::Distribution::uniform,
             histogram::Distribution::normal,
             histogram::Distribution::zipf,
             histogram::Distribution::single}) {
        const auto first = histogram::generate_data(4096, 32, distribution, 7);
        const auto second = histogram::generate_data(4096, 32, distribution, 7);
        require(first == second, "data generation should be repeatable for a fixed seed");

        for (const auto value : first) {
            require(value < 32, "generated values must fit within the bin range");
        }

        const auto counts = histogram::count_serial(first, 32);
        std::uint64_t total = 0;
        for (const auto count : counts) {
            total += count;
        }
        require(total == first.size(), "histogram counts should conserve all input items");
    }
}

void test_single_bin_distribution()
{
    const auto data = histogram::generate_data(
        128, 16, histogram::Distribution::single, 42);
    const auto counts = histogram::count_serial(data, 16);
    require(counts[0] == 128, "single-bin input should all land in bin zero");
    for (std::size_t bin = 1; bin < counts.size(); ++bin) {
        require(counts[bin] == 0, "single-bin input should leave other bins empty");
    }
}

void test_invalid_values_are_rejected()
{
    bool rejected = false;
    try {
        (void)histogram::count_serial({0, 2}, 2);
    } catch (const std::invalid_argument&) {
        rejected = true;
    }
    require(rejected, "values outside the configured bins should be rejected");
}

void test_parallel_variants_match_serial()
{
    const std::vector<histogram::Variant> variants = {
        histogram::Variant::serial,
        histogram::Variant::mutex,
        histogram::Variant::atomic,
        histogram::Variant::private_bins,
        histogram::Variant::private_padded,
        histogram::Variant::adaptive
    };

    const std::vector<histogram::Distribution> distributions = {
        histogram::Distribution::uniform,
        histogram::Distribution::normal,
        histogram::Distribution::zipf,
        histogram::Distribution::single
    };

    for (const auto distribution : distributions) {
        const auto data = histogram::generate_data(20'000, 256, distribution, 17);
        const auto expected = histogram::count_serial(data, 256);
        for (const auto variant : variants) {
            const int threads = variant == histogram::Variant::serial ? 1 : 4;
            const auto result = histogram::run_histogram(data, 256, variant, threads);
            require(result.counts == expected, "parallel output must match serial counts");
            require(result.total_ms >= 0.0, "total execution time must be non-negative");
            require(result.merge_ms >= 0.0, "merge time must be non-negative");
            if (variant == histogram::Variant::private_bins ||
                variant == histogram::Variant::private_padded ||
                result.selected_variant == histogram::Variant::private_padded) {
                require(result.private_memory_bytes > 0,
                    "private strategies should report their private-bin memory");
            } else {
                require(result.private_memory_bytes == 0,
                    "non-private strategies should not report private-bin memory");
            }
        }
    }
}

void test_adaptive_selection_uses_skew_and_bin_count()
{
    const auto skewed = histogram::generate_data(
        20'000, 256, histogram::Distribution::single, 9);
    const auto skewed_result =
        histogram::run_histogram(skewed, 256, histogram::Variant::adaptive, 4);
    require(skewed_result.selected_variant == histogram::Variant::private_padded,
        "adaptive strategy should privatize a concentrated distribution");

    const auto sparse = histogram::generate_data(
        20'000, 65'536, histogram::Distribution::uniform, 9);
    const auto sparse_result =
        histogram::run_histogram(sparse, 65'536, histogram::Variant::adaptive, 4);
    require(sparse_result.selected_variant == histogram::Variant::atomic,
        "adaptive strategy should use atomics for a sparse, low-skew distribution");
}

} // namespace

int main()
{
    try {
        test_known_counts();
        test_seeded_generators();
        test_single_bin_distribution();
        test_invalid_values_are_rejected();
        test_parallel_variants_match_serial();
        test_adaptive_selection_uses_skew_and_bin_count();
        std::cout << "All histogram tests passed\n";
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "Test failure: " << error.what() << '\n';
        return 1;
    }
}
