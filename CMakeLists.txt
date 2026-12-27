cmake_minimum_required(VERSION 3.20)

project(parallel_histogram LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_package(OpenMP REQUIRED COMPONENTS CXX)

if(CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
    add_compile_options($<$<CONFIG:Release>:-march=native>)
endif()

add_library(histogram_core src/histogram.cpp)
target_include_directories(histogram_core PUBLIC src)
target_link_libraries(histogram_core PUBLIC OpenMP::OpenMP_CXX)

add_executable(histogram_engine src/main.cpp)
target_link_libraries(histogram_engine PRIVATE histogram_core)

include(CTest)
if(BUILD_TESTING)
    add_executable(histogram_tests tests/histogram_test.cpp)
    target_link_libraries(histogram_tests PRIVATE histogram_core)
    add_test(NAME histogram_tests COMMAND histogram_tests)
    add_test(
        NAME benchmark_smoke
        COMMAND histogram_engine
            --items 8192
            --bins 64
            --seed 3
            --distribution single
            --variant private_padded
            --threads 2
            --warmups 0
            --repeats 7)
endif()
