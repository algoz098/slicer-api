cmake_minimum_required(VERSION 3.13)

# Project definition
project(OrcaSlicerAddon VERSION 2.5.2 LANGUAGES CXX)

# Set C++ standard
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

# Build type
if(NOT CMAKE_BUILD_TYPE)
    set(CMAKE_BUILD_TYPE Release)
endif()

# Options
option(ORCACLI_BUILD_TESTS "Build tests" OFF)
option(ORCACLI_STATIC_LINKING "Use static linking" ON)
# Optional: enable AddressSanitizer for local debugging
option(ORCACLI_ENABLE_ASAN "Enable AddressSanitizer (for local debug builds)" OFF)

# Require full OrcaSlicer libs (libslic3r/semver/etc.) to be present; if ON, CMake will fail if missing
if(NOT DEFINED ORCACLI_REQUIRE_LIBS AND DEFINED ENV{ORCACLI_REQUIRE_LIBS})
    set(ORCACLI_REQUIRE_LIBS "$ENV{ORCACLI_REQUIRE_LIBS}" CACHE BOOL "Fail if OrcaSlicer libs are not found" FORCE)
endif()
option(ORCACLI_REQUIRE_LIBS "Fail if OrcaSlicer libs are not found" OFF)

# Node addon option
option(ORCACLI_BUILD_NODE_ADDON "Build Node.js addon (.node) linking orcacli_core" OFF)

if(${CMAKE_VERSION} VERSION_GREATER_EQUAL "4.0")
    set(CMAKE_POLICY_VERSION_MINIMUM 3.13 CACHE STRING "" FORCE)
endif()

# Platform-specific settings
if(APPLE)
    if(NOT CMAKE_OSX_DEPLOYMENT_TARGET)
        set(CMAKE_OSX_DEPLOYMENT_TARGET "12.0")
    endif()
endif()

# Find OrcaSlicer installation or build directory
set(ORCASLICER_ROOT_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../OrcaSlicer" CACHE PATH "Path to OrcaSlicer root directory")

if(NOT EXISTS "${ORCASLICER_ROOT_DIR}")
    message(FATAL_ERROR "OrcaSlicer root directory not found at: ${ORCASLICER_ROOT_DIR}")
endif()

# Set paths for OrcaSlicer components
set(ORCASLICER_SRC_DIR "${ORCASLICER_ROOT_DIR}/src")

# Allow overriding the OrcaSlicer build tree location (e.g., arm64-ninja)
set(ORCACLI_LIBSLIC3R_ROOT "" CACHE PATH "Override path to OrcaSlicer build directory containing built libs (e.g., build/arm64-ninja)")
if(ORCACLI_LIBSLIC3R_ROOT AND EXISTS "${ORCACLI_LIBSLIC3R_ROOT}")
    set(ORCASLICER_BUILD_DIR "${ORCACLI_LIBSLIC3R_ROOT}")
    message(STATUS "Using overridden OrcaSlicer build directory: ${ORCASLICER_BUILD_DIR}")
    # Infer ORCASLICER_ARCH when an override build dir is provided but arch is not set
    if(NOT DEFINED ORCASLICER_ARCH OR ORCASLICER_ARCH STREQUAL "")
        if(ORCACLI_LIBSLIC3R_ROOT MATCHES "/arm64(/|$)")
            set(ORCASLICER_ARCH "arm64")
        elseif(ORCACLI_LIBSLIC3R_ROOT MATCHES "/(x64|x86_64)(/|$)")
            set(ORCASLICER_ARCH "x64")
        elseif(APPLE AND CMAKE_OSX_ARCHITECTURES MATCHES "arm64")
            set(ORCASLICER_ARCH "arm64")
        elseif(CMAKE_SYSTEM_PROCESSOR MATCHES "arm64|aarch64")
            set(ORCASLICER_ARCH "arm64")
        else()
            set(ORCASLICER_ARCH "x64")
        endif()
        message(STATUS "Detected ORCASLICER_ARCH='${ORCASLICER_ARCH}' from override path")
    endif()

else()
    set(ORCASLICER_BUILD_DIR "${ORCASLICER_ROOT_DIR}/build")
    # Detect architecture-specific build directory and set ORCASLICER_ARCH
    if(EXISTS "${ORCASLICER_BUILD_DIR}/arm64")
        set(ORCASLICER_BUILD_DIR "${ORCASLICER_BUILD_DIR}/arm64")
        set(ORCASLICER_ARCH "arm64")
        message(STATUS "Using ARM64 build directory: ${ORCASLICER_BUILD_DIR}")
    elseif(EXISTS "${ORCASLICER_BUILD_DIR}/x64")
        set(ORCASLICER_BUILD_DIR "${ORCASLICER_BUILD_DIR}/x64")
        set(ORCASLICER_ARCH "x64")
        message(STATUS "Using x64 build directory: ${ORCASLICER_BUILD_DIR}")
    else()
        # Some platforms keep everything directly under build/
        if(NOT DEFINED ORCASLICER_ARCH)
            if(CMAKE_SYSTEM_PROCESSOR MATCHES "arm64|aarch64")
                set(ORCASLICER_ARCH "arm64")
            else()
                set(ORCASLICER_ARCH "x64")
            endif()
        endif()
    endif()
endif()

# Check if OrcaSlicer is built
if(NOT EXISTS "${ORCASLICER_BUILD_DIR}")
    message(FATAL_ERROR "OrcaSlicer build directory not found at: ${ORCASLICER_BUILD_DIR}")
    message(FATAL_ERROR "Please build OrcaSlicer first using:")
    message(FATAL_ERROR "  cd ${ORCASLICER_ROOT_DIR}")
    message(FATAL_ERROR "  ./build_release_macos.sh  # or ./build_linux.sh")
endif()

# Check if OrcaSlicer dependencies are built (warning only for now)
if(NOT EXISTS "${ORCASLICER_BUILD_DIR}/deps")
    message(WARNING "OrcaSlicer dependencies not found at ${ORCASLICER_BUILD_DIR}/deps")
    message(WARNING "Some features may not work. Consider building OrcaSlicer dependencies first.")
endif()

# Add OrcaSlicer's cmake modules to path
list(APPEND CMAKE_MODULE_PATH "${ORCASLICER_ROOT_DIR}/cmake/modules")

# Include OrcaSlicer's dependencies
# Support both old (destdir) and new (OrcaSlicer_dep) dependency paths
set(CMAKE_PREFIX_PATH
    "${ORCASLICER_BUILD_DIR}/deps/usr/local"
    "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local"
    "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local"
    "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local"
    ${CMAKE_PREFIX_PATH})

# Find required dependencies
find_package(Threads REQUIRED)

# Try to find Boost headers (required by libslic3r)
if(APPLE)
    set(BOOST_ROOT "/opt/homebrew")
endif()
# Look for Boost headers in standard locations AND in OrcaSlicer deps install tree
find_path(BOOST_INCLUDE_DIR NAMES boost/optional.hpp
    HINTS
        "${ORCASLICER_BUILD_DIR}/deps/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local/include"
    PATHS
        /opt/homebrew/include
        /usr/local/include
        /usr/include
)

if(BOOST_INCLUDE_DIR)
    message(STATUS "Found Boost headers at: ${BOOST_INCLUDE_DIR}")
    add_library(boost_headeronly INTERFACE)
    target_include_directories(boost_headeronly SYSTEM INTERFACE ${BOOST_INCLUDE_DIR})

    if (APPLE)
        # BOOST_ASIO_DISABLE_KQUEUE : prevents a Boost ASIO bug on OS X
        target_compile_definitions(boost_headeronly INTERFACE BOOST_ASIO_DISABLE_KQUEUE)
    endif()
    if (WIN32)
        target_compile_definitions(boost_headeronly INTERFACE BOOST_ALL_NO_LIB)
    endif()
else()
    message(WARNING "Boost headers not found - some features may not work")
endif()

# Include directories
include_directories(
    ${CMAKE_CURRENT_SOURCE_DIR}/src
    ${ORCASLICER_SRC_DIR}
    ${ORCASLICER_SRC_DIR}/libslic3r
)

# Compiler flags
if(MSVC)
    add_compile_options(/W3 /bigobj /EHsc /utf-8 /wd4244 /wd4267 /wd4018 /wd4305)
    if(NOT CMAKE_CXX_COMPILER_ID STREQUAL "Clang")
        add_compile_options(/Zc:lambda)
    endif()
    add_compile_definitions(
        _SILENCE_CXX17_ADAPTOR_TYPEDEFS_DEPRECATION_WARNING
        NOMINMAX
        WIN32_LEAN_AND_MEAN
        _CRT_SECURE_NO_WARNINGS
        _SCL_SECURE_NO_WARNINGS
    )
    if(NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
        set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL")
    endif()
else()
    add_compile_options(-Wall -Wextra)
    if(CMAKE_BUILD_TYPE STREQUAL "Debug")
        add_compile_options(-g -O0)
    else()
        add_compile_options(-O3 -DNDEBUG)
    endif()
endif()
# Global sanitizer flags (affect all targets) when enabled
if(ORCACLI_ENABLE_ASAN AND NOT MSVC)
    message(STATUS "ASAN enabled: adding -fsanitize=address")
    add_compile_options(-fsanitize=address -fno-omit-frame-pointer -O1 -g)
    add_link_options(-fsanitize=address)
endif()



# Add core first
add_subdirectory(src)

# Node.js addon (optional)
if(ORCACLI_BUILD_NODE_ADDON)
    add_subdirectory(bindings/node)
endif()

# Tests
if(ORCACLI_BUILD_TESTS)
    enable_testing()
    add_subdirectory(tests)
endif()


# Print configuration summary
message(STATUS "")
message(STATUS "OrcaSlicerAddon Configuration Summary:")
message(STATUS "  Version: ${PROJECT_VERSION}")
message(STATUS "  Build type: ${CMAKE_BUILD_TYPE}")
message(STATUS "  C++ standard: ${CMAKE_CXX_STANDARD}")
message(STATUS "  Static linking: ${ORCACLI_STATIC_LINKING}")
message(STATUS "  Build tests: ${ORCACLI_BUILD_TESTS}")
message(STATUS "  OrcaSlicer root: ${ORCASLICER_ROOT_DIR}")
message(STATUS "  Install prefix: ${CMAKE_INSTALL_PREFIX}")
message(STATUS "")
