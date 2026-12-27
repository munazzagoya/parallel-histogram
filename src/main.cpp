#include "histogram.hpp"

#include <algorithm>
#include <charconv>
#include <cstdint>
#include <iomanip>
#include <iostream>
#include <stdexcept>
#include <string>
#include <string_view>
#include <system_error>

namespace {

struct Options {
    std::size_t items = 1'000'000;
    std::size_t bins = 256;
    std::uint64_t seed = 12345;
    int threads = 1;
    int warmups = 1;
    int repeats = 7;
    bool progress = false;
    histogram::Distribution distribution = histogram::Distribution::uniform;
    histogram::Variant variant = histogram::Variant::serial;
};

struct Statistics {
    double minimum;
    double median;
    double maximum;
};

void print_usage()
{
    std::cout
        << "Usage: histogram_engine [--items N] [--bins N] [--seed N]"
           " [--distribution uniform|normal|zipf|single]"
           " [--variant serial|mutex|atomic|private|private_padded|adaptive]"
           " [--threads N] [--warmups N] [--repeats N (minimum 7)] [--progress]\n";
}

Statistics summarize(std::vector<double> samples)
{
    std::sort(samples.begin(), samples.end());
    const auto middle = samples.size() / 2;
    const double median = samples.size() % 2 == 0
        ? (samples[middle - 1] + samples[middle]) / 2.0
        : samples[middle];
    return {samples.front(), median, samples.back()};
}

void print_metric(
    std::ostream& output,
    std::string_view name,
    const std::vector<double>& samples)
{
    const auto stats = summarize(samples);
    output << "\"" << name << "\":{\"min\":" << stats.minimum
           << ",\"median\":" << stats.median
           << ",\"max\":" << stats.maximum
           << ",\"samples\":[";
    for (std::size_t index = 0; index < samples.size(); ++index) {
        if (index != 0) {
            output << ',';
        }
        output << samples[index];
    }
    output << "]}";
}

std::uint64_t parse_integer(std::string_view text, std::string_view option)
{
    std::uint64_t value = 0;
    const auto result = std::from_chars(text.data(), text.data() + text.size(), value);
    if (result.ec != std::errc{} || result.ptr != text.data() + text.size()) {
        throw std::invalid_argument("invalid integer for " + std::string(option));
    }
    return value;
}

Options parse_options(int argc, char* argv[])
{
    Options options;
    for (int index = 1; index < argc; ++index) {
        const std::string_view option(argv[index]);
        if (option == "--progress") {
            options.progress = true;
            continue;
        }
        if (index + 1 >= argc) {
            throw std::invalid_argument("missing value for " + std::string(option));
        }

        const std::string_view value(argv[++index]);
        if (option == "--items") {
            const auto parsed = parse_integer(value, option);
            if (parsed == 0 || parsed > 100'000'000) {
                throw std::invalid_argument("--items must be between 1 and 100000000");
            }
            options.items = static_cast<std::size_t>(parsed);
        } else if (option == "--bins") {
            const auto parsed = parse_integer(value, option);
            if (parsed == 0 || parsed > 1'048'576) {
                throw std::invalid_argument("--bins must be between 1 and 1048576");
            }
            options.bins = static_cast<std::size_t>(parsed);
        } else if (option == "--seed") {
            options.seed = parse_integer(value, option);
        } else if (option == "--distribution") {
            options.distribution = histogram::parse_distribution(value);
        } else if (option == "--variant") {
            options.variant = histogram::parse_variant(value);
        } else if (option == "--threads") {
            const auto parsed = parse_integer(value, option);
            if (parsed == 0 || parsed > 256) {
                throw std::invalid_argument("--threads must be between 1 and 256");
            }
            options.threads = static_cast<int>(parsed);
        } else if (option == "--warmups") {
            const auto parsed = parse_integer(value, option);
            if (parsed > 100) {
                throw std::invalid_argument("--warmups must be between 0 and 100");
            }
            options.warmups = static_cast<int>(parsed);
        } else if (option == "--repeats") {
            const auto parsed = parse_integer(value, option);
            if (parsed < 7 || parsed > 1000) {
                throw std::invalid_argument("--repeats must be between 7 and 1000");
            }
            options.repeats = static_cast<int>(parsed);
        } else {
            throw std::invalid_argument("unknown option: " + std::string(option));
        }
    }
    return options;
}

} // namespace

int main(int argc, char* argv[])
{
    if (argc == 2 && std::string_view(argv[1]) == "--help") {
        print_usage();
        return 0;
    }

    try {
        const auto options = parse_options(argc, argv);
        const auto data = histogram::generate_data(
            options.items, options.bins, options.distribution, options.seed);
        const auto reference = histogram::count_serial(data, options.bins);

        histogram::Variant selected_variant = options.variant;
        bool have_selected_variant = false;
        std::size_t private_memory_bytes = 0;
        bool have_memory_size = false;
        std::vector<double> validation_samples;
        std::vector<double> selection_samples;
        std::vector<double> allocation_samples;
        std::vector<double> count_samples;
        std::vector<double> merge_samples;
        std::vector<double> total_samples;
        std::vector<double> throughput_samples;
        std::vector<double> threads_used_samples;

        const auto record_result = [&](const histogram::RunResult& result, bool record) {
            if (result.counts != reference) {
                throw std::runtime_error("histogram does not match the serial reference");
            }
            if (have_selected_variant && result.selected_variant != selected_variant) {
                throw std::runtime_error("adaptive strategy changed during one benchmark");
            }
            selected_variant = result.selected_variant;
            have_selected_variant = true;

            if (have_memory_size && result.private_memory_bytes != private_memory_bytes) {
                throw std::runtime_error("private-bin memory changed during one benchmark");
            }
            private_memory_bytes = result.private_memory_bytes;
            have_memory_size = true;

            if (!record) {
                return;
            }
            validation_samples.push_back(result.validation_ms);
            selection_samples.push_back(result.selection_ms);
            allocation_samples.push_back(result.allocation_ms);
            count_samples.push_back(result.count_ms);
            merge_samples.push_back(result.merge_ms);
            total_samples.push_back(result.total_ms);
            throughput_samples.push_back(result.total_ms > 0.0
                ? static_cast<double>(options.items) / result.total_ms / 1000.0
                : 0.0);
            threads_used_samples.push_back(static_cast<double>(result.threads_used));
        };

        for (int warmup = 0; warmup < options.warmups; ++warmup) {
            const auto result = histogram::run_histogram(
                data, options.bins, options.variant, options.threads);
            record_result(result, false);
            if (options.progress) {
                std::cerr << "PROGRESS {\"phase\":\"warmup\",\"completed\":"
                          << warmup + 1 << ",\"total\":" << options.warmups << "}\n";
            }
        }
        for (int repeat = 0; repeat < options.repeats; ++repeat) {
            const auto result = histogram::run_histogram(
                data, options.bins, options.variant, options.threads);
            record_result(result, true);
            if (options.progress) {
                std::cerr << "PROGRESS {\"phase\":\"measuring\",\"completed\":"
                          << repeat + 1 << ",\"total\":" << options.repeats << "}\n";
            }
        }

        std::cout << std::setprecision(9)
                  << "{\"variant\":\"" << histogram::variant_name(options.variant) << "\""
                  << ",\"selected_variant\":\""
                  << histogram::variant_name(selected_variant) << "\""
                  << ",\"threads_requested\":" << options.threads
                  << ",\"threads_used_samples\":[";
        for (std::size_t index = 0; index < threads_used_samples.size(); ++index) {
            if (index != 0) {
                std::cout << ',';
            }
            std::cout << threads_used_samples[index];
        }
        std::cout << "]"
                  << ",\"items\":" << options.items
                  << ",\"bins\":" << options.bins
                  << ",\"distribution\":\""
                  << histogram::distribution_name(options.distribution) << "\""
                  << ",\"seed\":" << options.seed
                  << ",\"warmups\":" << options.warmups
                  << ",\"repeats\":" << options.repeats
                  << ",\"private_memory_bytes\":" << private_memory_bytes
                  << ",\"metrics\":{";
        print_metric(std::cout, "validation_ms", validation_samples);
        std::cout << ',';
        print_metric(std::cout, "selection_ms", selection_samples);
        std::cout << ',';
        print_metric(std::cout, "allocation_ms", allocation_samples);
        std::cout << ',';
        print_metric(std::cout, "count_ms", count_samples);
        std::cout << ',';
        print_metric(std::cout, "merge_ms", merge_samples);
        std::cout << ',';
        print_metric(std::cout, "total_ms", total_samples);
        std::cout << ',';
        print_metric(std::cout, "throughput_mitems_per_second", throughput_samples);
        std::cout
                  << "}"
                  << ",\"verified\":true}\n";
    } catch (const std::exception& error) {
        std::cerr << "error: " << error.what() << '\n';
        print_usage();
        return 2;
    }
}
