cmake_minimum_required(VERSION 3.20)
project(OrcaSlicerAddonCore VERSION 2.5.2 LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
if(POLICY CMP0167)
    cmake_policy(SET CMP0167 NEW)
endif()
if(MSVC AND NOT DEFINED CMAKE_MSVC_RUNTIME_LIBRARY)
    set(CMAKE_MSVC_RUNTIME_LIBRARY "MultiThreaded$<$<CONFIG:Debug>:Debug>DLL")
endif()
if(MSVC)
    set(CMAKE_MAP_IMPORTED_CONFIG_RELWITHDEBINFO RelWithDebInfo Release "")
endif()
find_package(Threads REQUIRED)

# OrcaSlicerAddon source directory

# Core library sources (only existing files)
set(ORCACLI_CORE_SOURCES
    core/AddonCore.cpp
    core/AddonCore.hpp
    core/plate/PlateCentering.cpp
    core/plate/PlateCentering.hpp
    core/init/Initialization.cpp
    core/init/Initialization.hpp
    core/model/ModelIO.cpp
    core/model/ModelIO.hpp
    core/config/ConfigManager.cpp
    core/config/ConfigManager.hpp
    core/slice/SliceEngine.cpp
    core/slice/SliceEngine.hpp
    core/util/Utilities.cpp
    core/util/Utilities.hpp
)

# Command sources (placeholder - will be implemented later)
set(ORCACLI_COMMAND_SOURCES
    # commands/BaseCommand.cpp
    # commands/BaseCommand.hpp
    # commands/SliceCommand.cpp
    # commands/SliceCommand.hpp
    # commands/InfoCommand.cpp
    # commands/InfoCommand.hpp
    # commands/VersionCommand.cpp
    # commands/VersionCommand.hpp
    # commands/HelpCommand.cpp
    # commands/HelpCommand.hpp
)

# Utility sources (CLI-only ArgumentParser removed)
set(ORCACLI_UTIL_SOURCES
    utils/Logger.cpp
    utils/Logger.hpp
    utils/ErrorHandler.cpp
    utils/ErrorHandler.hpp
    nanosvg_impl.cpp
)


# Create core library
add_library(orcacli_core STATIC
    ${ORCACLI_CORE_SOURCES}
    ${ORCACLI_COMMAND_SOURCES}
    ${ORCACLI_UTIL_SOURCES}
)

# Ensure static core can be linked into shared engine (Linux/UNIX needs PIC)
set_property(TARGET orcacli_core PROPERTY POSITION_INDEPENDENT_CODE ON)

if(MSVC)
    target_compile_options(orcacli_core PRIVATE
        /bigobj /EHsc /utf-8 /wd4244 /wd4267 /wd4018 /wd4305
        $<$<NOT:$<CXX_COMPILER_ID:Clang>>:/Zc:lambda>
    )
endif()


# Reduce optimization level for heavy translation unit to lower RAM usage during build
# GCC/Clang can OOM compiling AddonCore.cpp at -O3 in constrained Docker builders.
# Compile this single file with -O1 to keep memory low without affecting the rest.
# Also silence Eigen deprecated-copy warnings on this TU to avoid spurious build failures under -Werror on some toolchains.
set_source_files_properties(core/AddonCore.cpp PROPERTIES
    COMPILE_OPTIONS "$<$<NOT:$<CXX_COMPILER_ID:MSVC>>:-O1>$<$<CXX_COMPILER_ID:MSVC>:/O1>;$<$<CXX_COMPILER_ID:GNU>:-Wno-deprecated-copy>;$<$<CXX_COMPILER_ID:Clang>:-Wno-deprecated-copy;-Wno-deprecated-copy-with-user-provided-copy>"
)

# Silence Eigen deprecated-copy warnings also for the engine TU that includes libslic3r headers
set_source_files_properties(engine/EngineAPI.cpp PROPERTIES
    COMPILE_OPTIONS "$<$<CXX_COMPILER_ID:GNU>:-Wno-deprecated-copy>;$<$<CXX_COMPILER_ID:Clang>:-Wno-deprecated-copy;-Wno-deprecated-copy-with-user-provided-copy>"
)

# Always include nanosvg headers for nanosvg_impl.cpp regardless of libslic3r availability
# This prevents build failures when HAVE_LIBSLIC3R=0 or before libs are detected.
target_include_directories(orcacli_core PRIVATE
    ${ORCASLICER_ROOT_DIR}/deps_src/nanosvg

    ${ORCASLICER_ROOT_DIR}/src
    ${ORCASLICER_ROOT_DIR}/src/libslic3r
)


# Link required dependencies
target_link_libraries(orcacli_core
    # Basic system libraries
    Threads::Threads
)

# Create boost_headeronly target if not already defined (when built standalone via cmake-js)
if(NOT TARGET boost_headeronly)
    message(STATUS "Looking for Boost headers...")
    message(STATUS "  ORCASLICER_BUILD_DIR: ${ORCASLICER_BUILD_DIR}")
    message(STATUS "  ORCASLICER_ROOT_DIR: ${ORCASLICER_ROOT_DIR}")
    message(STATUS "  ORCASLICER_ARCH: ${ORCASLICER_ARCH}")

    # Build list of candidate paths for Boost headers
    set(_BOOST_SEARCH_PATHS
        "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/include"
        "${ORCASLICER_BUILD_DIR}/deps/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/include"
        "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local/include"
    )

    # On Windows, also check for deps next to the build dir
    if(WIN32)
        list(APPEND _BOOST_SEARCH_PATHS
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local/include"
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/destdir/usr/local/include"
        )
    endif()

    # Manually check which paths exist
    set(_BOOST_FOUND_PATH "")
    foreach(_path ${_BOOST_SEARCH_PATHS})
        message(STATUS "  Checking: ${_path}")
        if(EXISTS "${_path}/boost/optional.hpp")
            message(STATUS "  -> Found boost/optional.hpp!")
            set(_BOOST_FOUND_PATH "${_path}")
            break()
        else()
            # Check for versioned Boost directories (e.g., boost-1_84/boost/optional.hpp)
            file(GLOB _boost_versioned_dirs "${_path}/boost-*")
            foreach(_versioned_dir ${_boost_versioned_dirs})
                if(EXISTS "${_versioned_dir}/boost/optional.hpp")
                    message(STATUS "  -> Found versioned Boost at: ${_versioned_dir}")
                    set(_BOOST_FOUND_PATH "${_versioned_dir}")
                    break()
                endif()
            endforeach()
            if(_BOOST_FOUND_PATH)
                break()
            elseif(EXISTS "${_path}")
                message(STATUS "  -> Directory exists but no boost/optional.hpp")
                # List contents to debug
                file(GLOB _contents "${_path}/*")
                foreach(_item ${_contents})
                    get_filename_component(_name "${_item}" NAME)
                    message(STATUS "      ${_name}")
                endforeach()
            else()
                message(STATUS "  -> Does not exist")
            endif()
        endif()
    endforeach()

    if(_BOOST_FOUND_PATH)
        message(STATUS "Found Boost headers at: ${_BOOST_FOUND_PATH}")
        add_library(boost_headeronly INTERFACE)
        target_include_directories(boost_headeronly SYSTEM INTERFACE ${_BOOST_FOUND_PATH})
        if(APPLE)
            target_compile_definitions(boost_headeronly INTERFACE BOOST_ASIO_DISABLE_KQUEUE)
        endif()
        if(WIN32)
            # Disable Boost auto-linking on MSVC to avoid toolset version mismatches
            # (e.g., linker looking for vc143 when libs were built with vc144)
            target_compile_definitions(boost_headeronly INTERFACE BOOST_ALL_NO_LIB)
        endif()
    else()
        message(WARNING "Boost headers not found in any searched path!")
    endif()
endif()

# Link Boost headers if available
if(TARGET boost_headeronly)
    target_link_libraries(orcacli_core boost_headeronly)
endif()

# Try to find and link OrcaSlicer libraries if they exist (support single-config Ninja and multi-config "Release")
set(_LIBSLIC3R_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/src/libslic3r/Release/liblibslic3r.a"
    "${ORCASLICER_BUILD_DIR}/src/libslic3r/liblibslic3r.a"
)
set(_LIBSLIC3R_CGAL_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/src/libslic3r/Release/liblibslic3r_cgal.a"
    "${ORCASLICER_BUILD_DIR}/src/libslic3r/liblibslic3r_cgal.a"
)
set(_SEMVER_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/lib/Release/libsemver.a"
    "${ORCASLICER_BUILD_DIR}/lib/libsemver.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/semver/Release/libsemver.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/semver/libsemver.a"
    # Also check deps install prefixes produced by OrcaSlicer/deps build
    "${ORCASLICER_BUILD_DIR}/deps/usr/local/lib/libsemver.a"
    "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local/lib/libsemver.a"
    "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/lib/libsemver.a"
    "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libsemver.a"
)

# Windows (MSVC) produces .lib files and multi-config subdirs (Release/RelWithDebInfo)
if(WIN32)
    list(APPEND _LIBSLIC3R_CANDIDATES
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/Release/libslic3r.lib"
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/RelWithDebInfo/libslic3r.lib"
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/libslic3r.lib"
    )
    list(APPEND _LIBSLIC3R_CGAL_CANDIDATES
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/Release/libslic3r_cgal.lib"
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/RelWithDebInfo/libslic3r_cgal.lib"
        "${ORCASLICER_BUILD_DIR}/src/libslic3r/libslic3r_cgal.lib"
    )
    list(APPEND _SEMVER_CANDIDATES
        "${ORCASLICER_BUILD_DIR}/lib/Release/semver.lib"
        "${ORCASLICER_BUILD_DIR}/lib/RelWithDebInfo/semver.lib"
        "${ORCASLICER_BUILD_DIR}/lib/semver.lib"
        "${ORCASLICER_BUILD_DIR}/deps/usr/local/lib/semver.lib"
        "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local/lib/semver.lib"
        # Common Windows deps install layout from OrcaSlicer build scripts (arch-specific cache)
        "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/semver.lib"
    )
endif()
set(LIBSLIC3R_PATH "")
foreach(p IN LISTS _LIBSLIC3R_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBSLIC3R_PATH "${p}")
        break()
    endif()
endforeach()
set(LIBSLIC3R_CGAL_PATH "")
foreach(p IN LISTS _LIBSLIC3R_CGAL_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBSLIC3R_CGAL_PATH "${p}")
        break()
    endif()
endforeach()
set(SEMVER_PATH "")
foreach(p IN LISTS _SEMVER_CANDIDATES)
    if(EXISTS "${p}")
        set(SEMVER_PATH "${p}")
        break()
    endif()
endforeach()

# Check for required dependencies
set(ENABLE_LIBSLIC3R OFF)
if(LIBSLIC3R_PATH AND SEMVER_PATH)
    set(ENABLE_LIBSLIC3R ON)
    message(STATUS "Found libslic3r at: ${LIBSLIC3R_PATH}")
    message(STATUS "Found semver at: ${SEMVER_PATH}")

    # Link libraries
    target_link_libraries(orcacli_core ${LIBSLIC3R_PATH})
    target_link_libraries(orcacli_core ${SEMVER_PATH})
    target_compile_definitions(orcacli_core PRIVATE HAVE_LIBSLIC3R=1)

    # Resolve deps install prefix from common OrcaSlicer layouts (Linux destdir; arch-specific; build tree)
    set(_DEPS_PREFIX_CANDIDATE1 "${ORCASLICER_BUILD_DIR}/deps/usr/local")
    set(_DEPS_PREFIX_CANDIDATE2 "${ORCASLICER_ROOT_DIR}/deps/build/destdir/usr/local")
    set(_DEPS_PREFIX_CANDIDATE3 "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local")
    # Docker/CI builds may install directly under deps/build/OrcaSlicer_dep (no arch subdir)
    set(_DEPS_PREFIX_CANDIDATE4 "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local")
    set(_DEPS_PREFIX_CANDIDATE5 "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local")
    if(EXISTS "${_DEPS_PREFIX_CANDIDATE1}")
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE1}")
    elseif(EXISTS "${_DEPS_PREFIX_CANDIDATE2}")
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE2}")
    elseif(EXISTS "${_DEPS_PREFIX_CANDIDATE4}")
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE4}")
    elseif(EXISTS "${_DEPS_PREFIX_CANDIDATE3}")
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE3}")
    elseif(WIN32 AND EXISTS "${_DEPS_PREFIX_CANDIDATE5}")
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE5}")
    else()
        set(ORCASLICER_DEPS_PREFIX "${_DEPS_PREFIX_CANDIDATE3}")
    endif()

    list(APPEND CMAKE_MODULE_PATH "${ORCASLICER_ROOT_DIR}/cmake/modules")
    list(PREPEND CMAKE_PREFIX_PATH "${ORCASLICER_DEPS_PREFIX}")

    # Common prefix for 3rd party static libs installed by deps build
    set(ORCASLICER_DEPS_LIBDIR "${ORCASLICER_DEPS_PREFIX}/lib")

    # On Windows, ensure the deps lib directory is in the linker search path
    # so that imported targets (e.g. TBB's tbb12.lib) can be found
    if(WIN32 AND EXISTS "${ORCASLICER_DEPS_LIBDIR}")
        target_link_directories(orcacli_core PRIVATE "${ORCASLICER_DEPS_LIBDIR}")
        message(STATUS "Added Windows link directory: ${ORCASLICER_DEPS_LIBDIR}")
    endif()

    # Add additional include directories
    target_include_directories(orcacli_core PRIVATE
        ${ORCASLICER_ROOT_DIR}/deps_src
        ${ORCASLICER_ROOT_DIR}/deps_src/eigen
        ${ORCASLICER_ROOT_DIR}/deps_src/libigl
        ${ORCASLICER_ROOT_DIR}/deps_src/nanosvg
        ${ORCASLICER_ROOT_DIR}/deps_src/qoi
        ${ORCASLICER_DEPS_PREFIX}/include
        ${ORCASLICER_DEPS_PREFIX}/include/eigen3
        ${ORCASLICER_DEPS_PREFIX}/include/opencascade
        ${ORCASLICER_DEPS_PREFIX}/include/occt
        ${ORCASLICER_BUILD_DIR}/src/libslic3r
    )

    # Windows may have OCCT headers in different locations depending on deps build
    if(WIN32)
        # Additional Windows-specific include paths for OpenCASCADE
        set(_WIN_OCCT_INCLUDE_CANDIDATES
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local/include/occt"
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/usr/local/include/opencascade"
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/destdir/usr/local/include/occt"
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/destdir/usr/local/include/opencascade"
            "${ORCASLICER_ROOT_DIR}/deps/build/x64/OrcaSlicer_dep/include/opencascade"
            "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/include/opencascade"
        )
        foreach(_occt_inc ${_WIN_OCCT_INCLUDE_CANDIDATES})
            if(EXISTS "${_occt_inc}")
                message(STATUS "Adding Windows OCCT include path: ${_occt_inc}")
                target_include_directories(orcacli_core PRIVATE "${_occt_inc}")
                break()
            endif()
        endforeach()
    endif()

    message(STATUS "libslic3r integration enabled")

    # NLopt linkage (required by libnest2d optimizers used by arrange)
    set(_HAVE_NLOPT FALSE)
    if(WIN32)
        find_package(NLopt CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
    else()
        find_package(NLopt QUIET)
    endif()
    if(TARGET NLopt::nlopt)
        set(_HAVE_NLOPT TRUE)
        target_link_libraries(orcacli_core NLopt::nlopt)
    else()
        set(_NLOPT_PREFIX "${ORCASLICER_DEPS_PREFIX}")
        set(_NLOPT_LIB "")
        foreach(_nlopt_name IN ITEMS "libnlopt.a" "nlopt.lib")
            if(EXISTS "${_NLOPT_PREFIX}/lib/${_nlopt_name}")
                set(_NLOPT_LIB "${_NLOPT_PREFIX}/lib/${_nlopt_name}")
                break()
            endif()
        endforeach()
        if(_NLOPT_LIB)
            set(_HAVE_NLOPT TRUE)
            target_link_libraries(orcacli_core "${_NLOPT_LIB}")
            target_include_directories(orcacli_core PRIVATE "${_NLOPT_PREFIX}/include")
        endif()
    endif()

else()
    message(FATAL_ERROR "Required OrcaSlicer libraries not found (libslic3r/semver). Placeholders are not allowed — build must link libs successfully.")
endif()

if(EXISTS "${LIBSLIC3R_CGAL_PATH}")
    message(STATUS "Found libslic3r_cgal at: ${LIBSLIC3R_CGAL_PATH}")
    if(ENABLE_LIBSLIC3R)
        target_link_libraries(orcacli_core ${LIBSLIC3R_CGAL_PATH})
    endif()
endif()

# Find additional required libraries for libslic3r
# Core dep library locations (prefer deps install prefix, fallback to arch-specific cache)
if(WIN32)
    set(LIBTBB_PATH2 "${ORCASLICER_DEPS_LIBDIR}/tbb12.lib")
    set(LIBTBBMALLOC_PATH2 "${ORCASLICER_DEPS_LIBDIR}/tbbmalloc.lib")
else()
    set(LIBTBB_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libtbb.a")
    set(LIBTBBMALLOC_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libtbbmalloc.a")
endif()
# miniz (both multi-config and single-config layouts)
set(_MINIZ_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/Release/libminiz_static.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/libminiz_static.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/Release/miniz_static.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/RelWithDebInfo/miniz_static.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/miniz_static.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/miniz/Release/miniz.lib"
)
set(LIBMINIZ_PATH "")
foreach(p IN LISTS _MINIZ_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBMINIZ_PATH "${p}")
        break()
    endif()
endforeach()

if(WIN32)
    set(LIBPNG_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libpng16.lib")
    set(LIBQHULL_PATH2 "${ORCASLICER_DEPS_LIBDIR}/qhullstatic_r.lib")
    set(LIBMPFR_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libmpfr-4.lib")
    set(LIBGMPXX_PATH2 "${ORCASLICER_DEPS_LIBDIR}/gmpxx.lib")
    set(LIBGMP_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libgmp-10.lib")
else()
    set(LIBPNG_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libpng16.a")
    set(LIBQHULL_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libqhullstatic_r.a")
    set(LIBMPFR_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libmpfr.a")
    set(LIBGMPXX_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libgmpxx.a")
    set(LIBGMP_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libgmp.a")
endif()

# qoi
set(_QOI_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/qoi/Release/libqoi.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/qoi/libqoi.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/qoi/Release/qoi.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/qoi/RelWithDebInfo/qoi.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/qoi/qoi.lib"
)
set(LIBQOI_PATH "")
foreach(p IN LISTS _QOI_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBQOI_PATH "${p}")
        break()
    endif()
endforeach()

# glu-libtess
set(_GLU_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/glu-libtess/Release/libglu-libtess.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/glu-libtess/libglu-libtess.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/glu-libtess/Release/glu-libtess.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/glu-libtess/RelWithDebInfo/glu-libtess.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/glu-libtess/glu-libtess.lib"
)
set(LIBGLU_PATH "")
foreach(p IN LISTS _GLU_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBGLU_PATH "${p}")
        break()
    endif()
endforeach()

# mcut
set(_MCUT_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/mcut/Release/libmcut.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/mcut/libmcut.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/mcut/Release/mcut.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/mcut/RelWithDebInfo/mcut.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/mcut/mcut.lib"
)
set(LIBMCUT_PATH "")
foreach(p IN LISTS _MCUT_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBMCUT_PATH "${p}")
        break()
    endif()
endforeach()

# libnest2d (if built as static lib by deps_src)
set(_LIBNEST2D_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/libnest2d/Release/liblibnest2d.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/libnest2d/liblibnest2d.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/libnest2d/Release/libnest2d.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/libnest2d/RelWithDebInfo/libnest2d.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/libnest2d/libnest2d.lib"
)
set(LIBNEST2D_PATH "")
foreach(p IN LISTS _LIBNEST2D_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBNEST2D_PATH "${p}")
        break()
    endif()
endforeach()

if(WIN32)
    set(LIBJPEG_PATH2 "${ORCASLICER_DEPS_LIBDIR}/jpeg-static.lib")
    set(LIBQHULL_PATH2 "")
    foreach(_qhull_cand IN ITEMS
        "${ORCASLICER_BUILD_DIR}/deps_src/qhull/Release/qhullstatic.lib"
        "${ORCASLICER_BUILD_DIR}/deps_src/qhull/RelWithDebInfo/qhullstatic.lib"
        "${ORCASLICER_BUILD_DIR}/deps_src/qhull/qhullstatic.lib"
        "${ORCASLICER_DEPS_LIBDIR}/qhullstatic_r.lib"
        "${ORCASLICER_DEPS_LIBDIR}/qhullstatic.lib"
    )
        if(EXISTS "${_qhull_cand}")
            set(LIBQHULL_PATH2 "${_qhull_cand}")
            break()
        endif()
    endforeach()
    set(QHULLCPP_PATH2 "${ORCASLICER_DEPS_LIBDIR}/qhullcpp.lib")
else()
    set(LIBJPEG_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libjpeg.a")
    set(LIBQHULL_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libqhullstatic_r.a")
    set(QHULLCPP_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libqhullcpp.a")
endif()

# Fallback arch-specific cache locations
set(LIBTBB_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libtbb.a")
set(LIBTBBMALLOC_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libtbbmalloc.a")
set(LIBPNG_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libpng16.a")
set(LIBQHULL_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libqhullstatic_r.a")
set(LIBMPFR_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libmpfr.a")
set(LIBGMPXX_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libgmpxx.a")
set(LIBGMP_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libgmp.a")
set(LIBJPEG_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libjpeg.a")

# Boost libraries
if(NOT WIN32)
    set(BOOST_FILESYSTEM_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_filesystem.a")
    set(BOOST_LOG_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_log.a")
    set(BOOST_LOG_SETUP_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_log_setup.a")
    set(BOOST_THREAD_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_thread.a")
    set(BOOST_LOCALE_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_locale.a")
    set(BOOST_NOWIDE_PATH2 "${ORCASLICER_DEPS_LIBDIR}/libboost_nowide.a")
endif()

set(BOOST_FILESYSTEM_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_filesystem.a")
set(BOOST_LOG_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_log.a")
set(BOOST_LOG_SETUP_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_log_setup.a")
set(BOOST_THREAD_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_thread.a")

# OpenCASCADE libraries (support both OCCT 7.x in lib/ and OCCT 8.x in lib/occt/)
set(_OCCT_LIB_DIRS
    "${ORCASLICER_DEPS_LIBDIR}/occt"
    "${ORCASLICER_DEPS_LIBDIR}"
    "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/occt"
    "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib"
)
# Order matters for single-pass static linking: dependents first, TKernel last; TKOffset before TKBool.
set(_OCCT_MODULES
    TKFillet TKOffset TKBool
    TKDESTEP TKDE TKDEIGES TKDEOBJ TKDEPLY TKDESTL TKDEVRML TKDECascade TKExpress
    TKXDESTEP TKSTEP TKSTEP209 TKSTEPAttr TKSTEPBase TKXDEIGES
    TKXCAF TKXSBase TKVCAF TKCAF TKLCAF TKCDF
    TKBinXCAF TKXmlXCAF TKBinL TKXmlL TKBin TKXml
    TKFeat TKHelix TKXMesh TKRWMesh TKIGES TKSTL TKVRML
    TKV3d TKService TKMesh TKBO TKPrim TKHLR
    TKShHealing TKTopAlgo TKGeomAlgo TKBRep TKGeomBase TKG3d TKG2d TKMath
    TKernel
)

set(BOOST_LOCALE_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_locale.a")
set(BOOST_NOWIDE_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_nowide.a")
set(QHULLCPP_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libqhullcpp.a")
set(ADMESH_PATH "${ORCASLICER_ROOT_DIR}/build/${ORCASLICER_ARCH}/deps_src/admesh/Release/libadmesh.a")
set(FREETYPE_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libfreetype.a")

# Noise library (prefer deps install prefix; support multiple possible names)
set(_LIBNOISE_CANDIDATES2
    "${ORCASLICER_DEPS_LIBDIR}/liblibnoise_static.a"
    "${ORCASLICER_DEPS_LIBDIR}/libnoise_static.a"
    "${ORCASLICER_DEPS_LIBDIR}/libnoise.a"
    "${ORCASLICER_DEPS_LIBDIR}/libnoise_static.lib"
    "${ORCASLICER_DEPS_LIBDIR}/noise_static.lib"
    "${ORCASLICER_DEPS_LIBDIR}/liblibnoise_static.lib"
    "${ORCASLICER_DEPS_LIBDIR}/libnoise.lib"
    "${ORCASLICER_DEPS_LIBDIR}/noise.lib"
)
set(LIBNOISE_PATH2 "")
foreach(p IN LISTS _LIBNOISE_CANDIDATES2)
    if(EXISTS "${p}")
        set(LIBNOISE_PATH2 "${p}")
        break()
    endif()
endforeach()

# Fallback (arch-specific cache)
set(LIBNOISE_PATH "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/liblibnoise_static.a")

# Clipper library (support both multi/single-config)
set(_CLIPPER_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper/Release/libclipper.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper/libclipper.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper/Release/clipper.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper/clipper.lib"
)
set(LIBCLIPPER_PATH "")
foreach(p IN LISTS _CLIPPER_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBCLIPPER_PATH "${p}")
        break()
    endif()
endforeach()

# Clipper2 library (new in OrcaSlicer 2.3.x)
set(_CLIPPER2_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper2/Release/libClipper2.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper2/libClipper2.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper2/Release/Clipper2.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper2/RelWithDebInfo/Clipper2.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/clipper2/Clipper2.lib"
)
set(LIBCLIPPER2_PATH "")
foreach(p IN LISTS _CLIPPER2_CANDIDATES)
    if(EXISTS "${p}")
        set(LIBCLIPPER2_PATH "${p}")
        break()
    endif()
endforeach()

if(EXISTS "${LIBCLIPPER2_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libClipper2 at: ${LIBCLIPPER2_PATH}")
    target_link_libraries(orcacli_core ${LIBCLIPPER2_PATH})
endif()

if(EXISTS "${LIBNEST2D_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libnest2d at: ${LIBNEST2D_PATH}")
    target_link_libraries(orcacli_core "${LIBNEST2D_PATH}")
endif()

# TBB
if(WIN32 AND ENABLE_LIBSLIC3R)
    find_package(TBB CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
    if(TARGET TBB::tbb)
        message(STATUS "Found TBB config targets (TBB::tbb)")
        target_link_libraries(orcacli_core TBB::tbb)
        if(TARGET TBB::tbbmalloc)
            target_link_libraries(orcacli_core TBB::tbbmalloc)
        endif()
    else()
        foreach(_tbb_cand IN ITEMS "${ORCASLICER_DEPS_LIBDIR}/tbb12.lib" "${ORCASLICER_DEPS_LIBDIR}/tbb.lib")
            if(EXISTS "${_tbb_cand}")
                message(STATUS "Found Windows TBB at: ${_tbb_cand}")
                target_link_libraries(orcacli_core "${_tbb_cand}")
                break()
            endif()
        endforeach()
        if(EXISTS "${LIBTBBMALLOC_PATH2}")
            message(STATUS "Found Windows tbbmalloc at: ${LIBTBBMALLOC_PATH2}")
            target_link_libraries(orcacli_core "${LIBTBBMALLOC_PATH2}")
        endif()
    endif()
else()
    if(EXISTS "${LIBTBB_PATH2}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libtbb at: ${LIBTBB_PATH2}")
        target_link_libraries(orcacli_core ${LIBTBB_PATH2})
    elseif(EXISTS "${LIBTBB_PATH}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libtbb at: ${LIBTBB_PATH}")
        target_link_libraries(orcacli_core ${LIBTBB_PATH})
    endif()

    if(EXISTS "${LIBTBBMALLOC_PATH2}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libtbbmalloc at: ${LIBTBBMALLOC_PATH2}")
        target_link_libraries(orcacli_core ${LIBTBBMALLOC_PATH2})
    elseif(EXISTS "${LIBTBBMALLOC_PATH}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libtbbmalloc at: ${LIBTBBMALLOC_PATH}")
        target_link_libraries(orcacli_core ${LIBTBBMALLOC_PATH})
    endif()
endif()

# miniz
if(EXISTS "${LIBMINIZ_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libminiz at: ${LIBMINIZ_PATH}")
    target_link_libraries(orcacli_core ${LIBMINIZ_PATH})
endif()

# PNG (prefixed to prusaslicer_)
if(WIN32 AND ENABLE_LIBSLIC3R)
    find_package(PNG CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
    if(TARGET PNG::png_static)
        message(STATUS "Found PNG config target (PNG::png_static)")
        target_link_libraries(orcacli_core PNG::png_static)
    elseif(TARGET PNG::PNG)
        message(STATUS "Found PNG config target (PNG::PNG)")
        target_link_libraries(orcacli_core PNG::PNG)
    else()
        find_library(_WIN_PNG_LIB
            NAMES libpng16_static libpng16 png16 libpng
            PATHS "${ORCASLICER_DEPS_LIBDIR}"
            NO_DEFAULT_PATH)
        if(_WIN_PNG_LIB)
            message(STATUS "Found Windows libpng at: ${_WIN_PNG_LIB}")
            target_link_libraries(orcacli_core "${_WIN_PNG_LIB}")
        endif()
    endif()
else()
    if(EXISTS "${LIBPNG_PATH2}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libpng at: ${LIBPNG_PATH2}")
        target_link_libraries(orcacli_core ${LIBPNG_PATH2})
    elseif(EXISTS "${LIBPNG_PATH}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libpng at: ${LIBPNG_PATH}")
        target_link_libraries(orcacli_core ${LIBPNG_PATH})
    endif()
endif()

if(ENABLE_LIBSLIC3R)
    if(EXISTS "${LIBQHULL_PATH2}")
        message(STATUS "Found qhull at: ${LIBQHULL_PATH2}")
        target_link_libraries(orcacli_core "${LIBQHULL_PATH2}")
    elseif(EXISTS "${LIBQHULL_PATH}")
        message(STATUS "Found libqhull at: ${LIBQHULL_PATH}")
        target_link_libraries(orcacli_core "${LIBQHULL_PATH}")
    endif()
endif()

# MPFR/GMP: prefer deps install prefix, include gmpxx when available. Order matters for static linking.
if(ENABLE_LIBSLIC3R)
    if(EXISTS "${LIBMPFR_PATH2}")
        message(STATUS "Found libmpfr at: ${LIBMPFR_PATH2}")
        target_link_libraries(orcacli_core ${LIBMPFR_PATH2})
    elseif(EXISTS "${LIBMPFR_PATH}")
        message(STATUS "Found libmpfr at: ${LIBMPFR_PATH}")
        target_link_libraries(orcacli_core ${LIBMPFR_PATH})
    endif()

    if(EXISTS "${LIBGMPXX_PATH2}")
        message(STATUS "Found libgmpxx at: ${LIBGMPXX_PATH2}")
        target_link_libraries(orcacli_core ${LIBGMPXX_PATH2})
    elseif(EXISTS "${LIBGMPXX_PATH}")
        message(STATUS "Found libgmpxx at: ${LIBGMPXX_PATH}")
        target_link_libraries(orcacli_core ${LIBGMPXX_PATH})
    endif()

    if(EXISTS "${LIBGMP_PATH2}")
        message(STATUS "Found libgmp at: ${LIBGMP_PATH2}")
        target_link_libraries(orcacli_core ${LIBGMP_PATH2})
    elseif(EXISTS "${LIBGMP_PATH}")
        message(STATUS "Found libgmp at: ${LIBGMP_PATH}")
        target_link_libraries(orcacli_core ${LIBGMP_PATH})
    endif()
endif()

if(EXISTS "${LIBQOI_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libqoi at: ${LIBQOI_PATH}")
    target_link_libraries(orcacli_core ${LIBQOI_PATH})
endif()

if(EXISTS "${LIBGLU_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libglu at: ${LIBGLU_PATH}")
    target_link_libraries(orcacli_core ${LIBGLU_PATH})
endif()

if(EXISTS "${LIBMCUT_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libmcut at: ${LIBMCUT_PATH}")
    target_link_libraries(orcacli_core ${LIBMCUT_PATH})
endif()

# JPEG
if(WIN32 AND ENABLE_LIBSLIC3R)
    find_package(libjpeg-turbo CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
    if(TARGET libjpeg-turbo::jpeg-static)
        message(STATUS "Found libjpeg-turbo config target")
        target_link_libraries(orcacli_core libjpeg-turbo::jpeg-static)
    elseif(EXISTS "${LIBJPEG_PATH2}")
        message(STATUS "Found libjpeg at: ${LIBJPEG_PATH2}")
        target_link_libraries(orcacli_core "${LIBJPEG_PATH2}")
    endif()
else()
    if(EXISTS "${LIBJPEG_PATH2}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libjpeg at: ${LIBJPEG_PATH2}")
        target_link_libraries(orcacli_core ${LIBJPEG_PATH2})
    elseif(EXISTS "${LIBJPEG_PATH}" AND ENABLE_LIBSLIC3R)
        message(STATUS "Found libjpeg at: ${LIBJPEG_PATH}")
        target_link_libraries(orcacli_core ${LIBJPEG_PATH})
    endif()
endif()

# Link Boost and 3rd-party deps libraries (prefer deps install prefix)
if(ENABLE_LIBSLIC3R)
    set(_ORCA_BOOST_COMPONENTS
        filesystem log log_setup thread chrono locale nowide
        iostreams regex date_time atomic system program_options
    )
    if(WIN32)
        set(Boost_USE_STATIC_LIBS ON)
        set(Boost_NO_SYSTEM_PATHS TRUE)
        find_package(Boost 1.83.0 QUIET COMPONENTS ${_ORCA_BOOST_COMPONENTS} PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
        if(Boost_FOUND)
            message(STATUS "Found Boost via CMake config (${Boost_VERSION})")
            foreach(_boost_comp IN LISTS _ORCA_BOOST_COMPONENTS)
                if(TARGET Boost::${_boost_comp})
                    target_link_libraries(orcacli_core Boost::${_boost_comp})
                endif()
            endforeach()
        else()
            foreach(_boost_comp IN LISTS _ORCA_BOOST_COMPONENTS)
                file(GLOB _boost_glob
                    "${ORCASLICER_DEPS_LIBDIR}/libboost_${_boost_comp}*.lib"
                    "${ORCASLICER_DEPS_LIBDIR}/boost_${_boost_comp}*.lib"
                )
                if(_boost_glob)
                    list(GET _boost_glob 0 _boost_lib)
                    message(STATUS "Found boost_${_boost_comp} at: ${_boost_lib}")
                    target_link_libraries(orcacli_core "${_boost_lib}")
                endif()
            endforeach()
        endif()
    else()
        foreach(_boost_comp IN LISTS _ORCA_BOOST_COMPONENTS)
            set(_boost_cand1 "${ORCASLICER_DEPS_LIBDIR}/libboost_${_boost_comp}.a")
            set(_boost_cand2 "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/libboost_${_boost_comp}.a")
            if(EXISTS "${_boost_cand1}")
                message(STATUS "Found boost_${_boost_comp} at: ${_boost_cand1}")
                target_link_libraries(orcacli_core "${_boost_cand1}")
            elseif(EXISTS "${_boost_cand2}")
                message(STATUS "Found boost_${_boost_comp} at: ${_boost_cand2}")
                target_link_libraries(orcacli_core "${_boost_cand2}")
            endif()
        endforeach()
    endif()

    # Additional OrcaSlicer 2.5+ dependencies (Assimp, Draco, SolveSpace, OpenCV, OpenVDB/OpenEXR/Blosc)
    if(WIN32)
        find_package(assimp CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
        if(TARGET assimp::assimp)
            message(STATUS "Found assimp config target")
            target_link_libraries(orcacli_core assimp::assimp)
        else()
            file(GLOB _WIN_ASSIMP_GLOB "${ORCASLICER_DEPS_LIBDIR}/assimp*.lib")
            if(_WIN_ASSIMP_GLOB)
                list(GET _WIN_ASSIMP_GLOB 0 _WIN_ASSIMP_LIB)
                message(STATUS "Found assimp at: ${_WIN_ASSIMP_LIB}")
                target_link_libraries(orcacli_core "${_WIN_ASSIMP_LIB}")
            endif()
        endif()

        find_package(Draco CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" "${ORCASLICER_DEPS_PREFIX}/share/cmake/draco" NO_DEFAULT_PATH)
        if(TARGET draco::draco)
            message(STATUS "Found draco config target")
            target_link_libraries(orcacli_core draco::draco)
        else()
            find_library(_WIN_DRACO_LIB NAMES draco draco_static PATHS "${ORCASLICER_DEPS_LIBDIR}" NO_DEFAULT_PATH)
            if(_WIN_DRACO_LIB)
                message(STATUS "Found draco at: ${_WIN_DRACO_LIB}")
                target_link_libraries(orcacli_core "${_WIN_DRACO_LIB}")
            endif()
        endif()

        find_package(SLVS CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
        if(TARGET SLVS::slvs)
            message(STATUS "Found SLVS config target")
            target_link_libraries(orcacli_core SLVS::slvs)
        elseif(EXISTS "${ORCASLICER_DEPS_LIBDIR}/slvs.lib")
            message(STATUS "Found slvs at: ${ORCASLICER_DEPS_LIBDIR}/slvs.lib")
            target_link_libraries(orcacli_core "${ORCASLICER_DEPS_LIBDIR}/slvs.lib")
        endif()

        find_package(OpenCV CONFIG QUIET core PATHS
            "${ORCASLICER_DEPS_PREFIX}"
            "${ORCASLICER_DEPS_LIBDIR}/cmake/opencv4"
            "${ORCASLICER_DEPS_PREFIX}/x64/vc17/staticlib"
            "${ORCASLICER_DEPS_PREFIX}/x64/vc16/staticlib"
            NO_DEFAULT_PATH)
        if(TARGET opencv_world)
            message(STATUS "Found OpenCV config target (opencv_world)")
            target_link_libraries(orcacli_core opencv_world)
        else()
            file(GLOB _WIN_OPENCV_GLOB
                "${ORCASLICER_DEPS_PREFIX}/x64/*/staticlib/opencv_world*.lib"
                "${ORCASLICER_DEPS_LIBDIR}/opencv_world*.lib"
            )
            if(_WIN_OPENCV_GLOB)
                list(GET _WIN_OPENCV_GLOB 0 _WIN_OPENCV_LIB)
                message(STATUS "Found OpenCV at: ${_WIN_OPENCV_LIB}")
                target_link_libraries(orcacli_core "${_WIN_OPENCV_LIB}")
                file(GLOB _WIN_OPENCV_3RD
                    "${ORCASLICER_DEPS_PREFIX}/x64/*/staticlib/ipp*.lib"
                    "${ORCASLICER_DEPS_PREFIX}/x64/*/staticlib/ittnotify*.lib"
                    "${ORCASLICER_DEPS_LIBDIR}/opencv4/3rdparty/*.lib"
                )
                if(_WIN_OPENCV_3RD)
                    target_link_libraries(orcacli_core ${_WIN_OPENCV_3RD})
                endif()
            endif()
        endif()

        set(OPENVDB_USE_STATIC_LIBS ON)
        set(USE_BLOSC TRUE)
        find_package(OpenVDB 5.0 QUIET COMPONENTS openvdb)
        if(TARGET OpenVDB::openvdb)
            message(STATUS "Found OpenVDB config target (OpenVDB::openvdb)")
            foreach(_vdb_tgt IN ITEMS IlmBase::Half Blosc::blosc Blosc::blosc_static)
                if(TARGET ${_vdb_tgt})
                    set_target_properties(${_vdb_tgt} PROPERTIES MAP_IMPORTED_CONFIG_RELWITHDEBINFO Release)
                endif()
            endforeach()
            target_link_libraries(orcacli_core OpenVDB::openvdb)
        else()
            foreach(_vdb_name IN ITEMS libopenvdb.lib openvdb.lib libblosc.lib blosc.lib
                    IlmImf-2_5.lib IlmImfUtil-2_5.lib Iex-2_5.lib IexMath-2_5.lib Imath-2_5.lib IlmThread-2_5.lib Half-2_5.lib)
                if(EXISTS "${ORCASLICER_DEPS_LIBDIR}/${_vdb_name}")
                    message(STATUS "Found ${_vdb_name} in deps libdir")
                    target_link_libraries(orcacli_core "${ORCASLICER_DEPS_LIBDIR}/${_vdb_name}")
                endif()
            endforeach()
        endif()
    else()
        foreach(_extra_lib IN ITEMS
            assimp draco slvs
            opencv_world
            openvdb blosc
            IlmImf-2_5 IlmImfUtil-2_5 Iex-2_5 IexMath-2_5 Imath-2_5 IlmThread-2_5 Half-2_5
        )
            set(_extra_found "")
            foreach(_dir IN ITEMS
                "${ORCASLICER_DEPS_LIBDIR}"
                "${ORCASLICER_DEPS_LIBDIR}/opencv4/3rdparty"
                "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/lib"
                "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/lib/opencv4/3rdparty"
                "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib"
                "${ORCASLICER_ROOT_DIR}/deps/build/${ORCASLICER_ARCH}/OrcaSlicer_dep/usr/local/lib/opencv4/3rdparty"
            )
                foreach(_name IN ITEMS "lib${_extra_lib}.a" "${_extra_lib}.lib" "lib${_extra_lib}.lib")
                    if(EXISTS "${_dir}/${_name}")
                        set(_extra_found "${_dir}/${_name}")
                        break()
                    endif()
                endforeach()
                if(_extra_found)
                    break()
                endif()
            endforeach()
            if(_extra_found)
                message(STATUS "Found ${_extra_lib} at: ${_extra_found}")
                target_link_libraries(orcacli_core "${_extra_found}")
            endif()
        endforeach()
        file(GLOB _UNIX_OPENCV_3RD
            "${ORCASLICER_DEPS_LIBDIR}/opencv4/3rdparty/*.a"
            "${ORCASLICER_ROOT_DIR}/deps/build/OrcaSlicer_dep/usr/local/lib/opencv4/3rdparty/*.a"
        )
        if(_UNIX_OPENCV_3RD)
            list(REMOVE_DUPLICATES _UNIX_OPENCV_3RD)
            target_link_libraries(orcacli_core ${_UNIX_OPENCV_3RD})
        endif()
    endif()
endif()

# admesh (support both multi/single-config)
set(_ADMESH_CANDIDATES
    "${ORCASLICER_BUILD_DIR}/deps_src/admesh/Release/libadmesh.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/admesh/libadmesh.a"
    "${ORCASLICER_BUILD_DIR}/deps_src/admesh/Release/admesh.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/admesh/RelWithDebInfo/admesh.lib"
    "${ORCASLICER_BUILD_DIR}/deps_src/admesh/admesh.lib"
)
set(ADMESH_PATH2 "")
foreach(p IN LISTS _ADMESH_CANDIDATES)
    if(EXISTS "${p}")
        set(ADMESH_PATH2 "${p}")
        break()
    endif()
endforeach()

# Prefer Freetype from deps install prefix
if(EXISTS "${ORCASLICER_DEPS_LIBDIR}/libfreetype.a")
    set(FREETYPE_PATH "${ORCASLICER_DEPS_LIBDIR}/libfreetype.a")
elseif(EXISTS "${ORCASLICER_DEPS_LIBDIR}/freetype.lib")
    set(FREETYPE_PATH "${ORCASLICER_DEPS_LIBDIR}/freetype.lib")
endif()

# Begin linker group to handle static OCCT cyclic deps (GNU ld only; not supported on Apple ld or MSVC link.exe)
if(ENABLE_LIBSLIC3R AND NOT APPLE AND NOT WIN32)
    target_link_libraries(orcacli_core -Wl,--start-group)
endif()

# libnoise & libclipper (legacy 2.3.x)
if(ENABLE_LIBSLIC3R)
    if(EXISTS "${LIBNOISE_PATH2}")
        message(STATUS "Found libnoise at: ${LIBNOISE_PATH2}")
        target_link_libraries(orcacli_core ${LIBNOISE_PATH2})
    elseif(EXISTS "${LIBNOISE_PATH}")
        message(STATUS "Found libnoise at: ${LIBNOISE_PATH}")
        target_link_libraries(orcacli_core ${LIBNOISE_PATH})
    endif()
endif()

if(EXISTS "${LIBCLIPPER_PATH}" AND ENABLE_LIBSLIC3R)
    message(STATUS "Found libclipper at: ${LIBCLIPPER_PATH}")
    target_link_libraries(orcacli_core ${LIBCLIPPER_PATH})
endif()

if(ENABLE_LIBSLIC3R)
    foreach(_occt_mod IN LISTS _OCCT_MODULES)
        set(_occt_found "")
        foreach(_occt_dir IN LISTS _OCCT_LIB_DIRS)
            foreach(_occt_name IN ITEMS "lib${_occt_mod}.a" "${_occt_mod}.lib")
                if(EXISTS "${_occt_dir}/${_occt_name}")
                    set(_occt_found "${_occt_dir}/${_occt_name}")
                    break()
                endif()
            endforeach()
            if(_occt_found)
                break()
            endif()
        endforeach()
        if(_occt_found)
            message(STATUS "Found ${_occt_mod} at: ${_occt_found}")
            target_link_libraries(orcacli_core "${_occt_found}")
        endif()
    endforeach()

    if(EXISTS "${QHULLCPP_PATH2}")
        message(STATUS "Found qhullcpp at: ${QHULLCPP_PATH2}")
        target_link_libraries(orcacli_core ${QHULLCPP_PATH2})
    elseif(EXISTS "${QHULLCPP_PATH}")
        message(STATUS "Found qhullcpp at: ${QHULLCPP_PATH}")
        target_link_libraries(orcacli_core ${QHULLCPP_PATH})
    endif()

    if(EXISTS "${LIBQHULL_PATH2}")
        message(STATUS "Found qhullstatic_r at: ${LIBQHULL_PATH2}")
        target_link_libraries(orcacli_core ${LIBQHULL_PATH2})
    elseif(EXISTS "${LIBQHULL_PATH}")
        message(STATUS "Found qhullstatic_r at: ${LIBQHULL_PATH}")
        target_link_libraries(orcacli_core ${LIBQHULL_PATH})
    endif()

    if(EXISTS "${ADMESH_PATH2}")
        message(STATUS "Found admesh at: ${ADMESH_PATH2}")
        target_link_libraries(orcacli_core ${ADMESH_PATH2})
    elseif(EXISTS "${ADMESH_PATH}")
        message(STATUS "Found admesh at: ${ADMESH_PATH}")
        target_link_libraries(orcacli_core ${ADMESH_PATH})
    endif()

    if(EXISTS "${FREETYPE_PATH}")
        message(STATUS "Found freetype at: ${FREETYPE_PATH}")
        target_link_libraries(orcacli_core ${FREETYPE_PATH})
    endif()
endif()

# Close the linker group started before OCCT libs
if(ENABLE_LIBSLIC3R AND NOT APPLE AND NOT WIN32)
    target_link_libraries(orcacli_core -Wl,--end-group)
endif()

# Link XML and crypto libraries
if(ENABLE_LIBSLIC3R)
    set(_DEPS_EXPAT "")
    foreach(_expat_name IN ITEMS "libexpat.a" "expat.lib" "libexpatMT.lib" "libexpatMD.lib" "libexpat.lib")
        if(EXISTS "${ORCASLICER_DEPS_LIBDIR}/${_expat_name}")
            set(_DEPS_EXPAT "${ORCASLICER_DEPS_LIBDIR}/${_expat_name}")
            break()
        endif()
    endforeach()
    if(_DEPS_EXPAT)
        message(STATUS "Found deps expat at: ${_DEPS_EXPAT}")
        target_link_libraries(orcacli_core "${_DEPS_EXPAT}")
    else()
        find_library(EXPAT_LIB expat)
        if(EXPAT_LIB)
            message(STATUS "Found system expat at: ${EXPAT_LIB}")
            target_link_libraries(orcacli_core ${EXPAT_LIB})
        endif()
    endif()

    # Link against OpenSSL libcrypto (MD5 used by libslic3r)
    if(APPLE)
        unset(CRYPTO_LIB CACHE)
        find_library(CRYPTO_LIB
            NAMES crypto libcrypto
            PATHS
                /opt/homebrew/opt/openssl@3/lib
                /opt/homebrew/opt/openssl@1.1/lib
                /usr/local/opt/openssl@3/lib
                /usr/local/opt/openssl@1.1/lib
                "$ENV{HOME}/.local/lib/brew/opt/openssl@3/lib"
                "${ORCASLICER_DEPS_LIBDIR}"
            NO_DEFAULT_PATH)
        if(CRYPTO_LIB)
            message(STATUS "Using OpenSSL crypto at: ${CRYPTO_LIB}")
            target_link_libraries(orcacli_core ${CRYPTO_LIB})
        else()
            message(FATAL_ERROR "OpenSSL libcrypto not found on macOS. Please `brew install openssl@3`.")
        endif()
    elseif(WIN32)
        find_package(OpenSSL CONFIG QUIET PATHS "${ORCASLICER_DEPS_PREFIX}" NO_DEFAULT_PATH)
        if(TARGET OpenSSL::Crypto)
            message(STATUS "Found OpenSSL::Crypto config target")
            target_link_libraries(orcacli_core OpenSSL::Crypto)
        else()
            find_library(CRYPTO_LIB
                NAMES libcrypto libcrypto_static crypto
                PATHS "${ORCASLICER_DEPS_LIBDIR}"
                NO_DEFAULT_PATH)
            if(CRYPTO_LIB)
                message(STATUS "Found Windows crypto at: ${CRYPTO_LIB}")
                target_link_libraries(orcacli_core "${CRYPTO_LIB}")
            endif()
        endif()
    else()
        find_library(CRYPTO_LIB crypto)
        if(CRYPTO_LIB)
            message(STATUS "Found system crypto at: ${CRYPTO_LIB}")
            target_link_libraries(orcacli_core ${CRYPTO_LIB})
        elseif(EXISTS "${ORCASLICER_DEPS_LIBDIR}/libcrypto.a")
            message(STATUS "Found deps crypto at: ${ORCASLICER_DEPS_LIBDIR}/libcrypto.a")
            target_link_libraries(orcacli_core "${ORCASLICER_DEPS_LIBDIR}/libcrypto.a")
        endif()
    endif()
endif()

# Link zlib for PNG support
if(ENABLE_LIBSLIC3R)
    if(WIN32)
        # On Windows, ZLIB is built as part of OrcaSlicer deps
        # Set hints for find_package to locate it in the deps install prefix
        set(ZLIB_ROOT "${ORCASLICER_DEPS_PREFIX}")
        set(ZLIB_INCLUDE_DIR "${ORCASLICER_DEPS_PREFIX}/include")
        # Look for zlib library in deps (static lib naming varies)
        find_library(ZLIB_LIBRARY_RELEASE
            NAMES zlib zlibstatic z
            PATHS "${ORCASLICER_DEPS_LIBDIR}"
            NO_DEFAULT_PATH)
        if(ZLIB_LIBRARY_RELEASE)
            set(ZLIB_LIBRARY "${ZLIB_LIBRARY_RELEASE}")
            set(ZLIB_LIBRARIES "${ZLIB_LIBRARY_RELEASE}")
            message(STATUS "Found ZLIB in OrcaSlicer deps: ${ZLIB_LIBRARY_RELEASE}")
            target_include_directories(orcacli_core PRIVATE "${ZLIB_INCLUDE_DIR}")
            target_link_libraries(orcacli_core ${ZLIB_LIBRARY_RELEASE})
        else()
            message(FATAL_ERROR "ZLIB not found in OrcaSlicer deps at ${ORCASLICER_DEPS_LIBDIR}. "
                "Expected zlib.lib, zlibstatic.lib or z.lib")
        endif()
    else()
        # On Unix systems, use system zlib
        find_package(ZLIB REQUIRED)
        target_link_libraries(orcacli_core ${ZLIB_LIBRARIES})
    endif()
endif()

# Platform-specific libraries
if(APPLE)
    find_library(FOUNDATION Foundation REQUIRED)
    find_library(MODELIO ModelIO REQUIRED)
    find_library(APPKIT AppKit REQUIRED)
    target_link_libraries(orcacli_core ${FOUNDATION} ${MODELIO} ${APPKIT})
    target_link_libraries(orcacli_core "-liconv -framework IOKit" "-framework CoreFoundation" -lc++)
elseif(UNIX AND NOT APPLE)
    target_link_libraries(orcacli_core ${CMAKE_DL_LIBS})
    find_package(PkgConfig REQUIRED)
    pkg_check_modules(FONTCONFIG REQUIRED fontconfig)
    target_link_libraries(orcacli_core ${FONTCONFIG_LIBRARIES})
elseif(WIN32)
    target_link_libraries(orcacli_core
        Psapi.lib bcrypt.lib Crypt32.lib Ws2_32.lib
        Shlwapi.lib Shell32.lib Ole32.lib User32.lib Gdi32.lib Advapi32.lib Comctl32.lib
    )
endif()

# Set include directories for core library
target_include_directories(orcacli_core PUBLIC
    ${CMAKE_CURRENT_SOURCE_DIR}
    ${ORCASLICER_SRC_DIR}
    ${ORCASLICER_SRC_DIR}/libslic3r
    ${ORCASLICER_BUILD_DIR}/src/libslic3r  # For generated headers
)

# Add Boost include directories if found
if(Boost_FOUND)
    target_include_directories(orcacli_core PUBLIC ${Boost_INCLUDE_DIRS})
endif()

# Compiler definitions
target_compile_definitions(orcacli_core PRIVATE
    SLIC3R_VERSION="1.0.0"  # Default version
    USE_TBB
    TBB_USE_CAPTURED_EXCEPTION=0
    CGAL_LINKED_WITH_TBB
)

# Windows-specific definitions
if(WIN32)
    target_compile_definitions(orcacli_core PRIVATE
        _USE_MATH_DEFINES
        NOMINMAX
        WIN32_LEAN_AND_MEAN
        _CRT_SECURE_NO_WARNINGS
        _SCL_SECURE_NO_WARNINGS
        XML_STATIC
        _SILENCE_CXX17_ADAPTOR_TYPEDEFS_DEPRECATION_WARNING
        BOOST_ALL_NO_LIB
        BOOST_USE_WINAPI_VERSION=0x602
        BOOST_SYSTEM_USE_UTF8
    )
endif()


# Shared engine library for dynamic loading by the Node addon (delays libslic3r static inits)
add_library(orcacli_engine SHARED
    engine/EngineAPI.cpp
)

if(MSVC)
    target_compile_options(orcacli_engine PRIVATE
        /bigobj /EHsc /utf-8 /wd4244 /wd4267 /wd4018 /wd4305
        $<$<NOT:$<CXX_COMPILER_ID:Clang>>:/Zc:lambda>
    )
endif()
if(WIN32)
    target_compile_definitions(orcacli_engine PRIVATE
        ORCACLI_ENGINE_EXPORTS
        _USE_MATH_DEFINES
        NOMINMAX
        WIN32_LEAN_AND_MEAN
        _CRT_SECURE_NO_WARNINGS
        _SCL_SECURE_NO_WARNINGS
        _SILENCE_CXX17_ADAPTOR_TYPEDEFS_DEPRECATION_WARNING
        BOOST_ALL_NO_LIB
    )
endif()

# Link the core into the engine
target_link_libraries(orcacli_engine PRIVATE orcacli_core)
# Ensure NLopt is linked into the engine for dlopen-time resolution
if(_HAVE_NLOPT)
    if(TARGET NLopt::nlopt)
        target_link_libraries(orcacli_engine PRIVATE NLopt::nlopt)
    elseif(EXISTS "${_NLOPT_LIB}")
        target_link_libraries(orcacli_engine PRIVATE "${_NLOPT_LIB}")
        target_include_directories(orcacli_engine PRIVATE "${_NLOPT_PREFIX}/include")
    endif()
endif()


# Define version string for the engine API (consumed by Node addon)
if(PROJECT_VERSION)
    set(_ORCACLI_VER "${PROJECT_VERSION}")
else()
    set(_ORCACLI_VER "2.5.2")
endif()
target_compile_definitions(orcacli_engine PRIVATE ORCACLI_VERSION_STRING=\"${_ORCACLI_VER}\")

# On macOS, produce liborcacli_engine.dylib under build/src by default
set_target_properties(orcacli_engine PROPERTIES
    OUTPUT_NAME "orcacli_engine"
)

# Also copy the engine library next to the Node addon output to simplify runtime loading
add_custom_command(TARGET orcacli_engine POST_BUILD
    COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_BINARY_DIR}/bindings/node"
    COMMAND ${CMAKE_COMMAND} -E copy "$<TARGET_FILE:orcacli_engine>" "${CMAKE_BINARY_DIR}/bindings/node"
)
if(CMAKE_CONFIGURATION_TYPES)
    add_custom_command(TARGET orcacli_engine POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory "${CMAKE_BINARY_DIR}/bindings/node/$<CONFIG>"
        COMMAND ${CMAKE_COMMAND} -E copy_if_different "$<TARGET_FILE:orcacli_engine>" "${CMAKE_BINARY_DIR}/bindings/node/$<CONFIG>"
    )
endif()

if(WIN32 AND ENABLE_LIBSLIC3R)
    set(_WIN_RUNTIME_DLLS "")
    foreach(_dll IN ITEMS
        "${ORCASLICER_DEPS_PREFIX}/bin/libgmp-10.dll"
        "${ORCASLICER_DEPS_PREFIX}/bin/libmpfr-4.dll"
    )
        if(EXISTS "${_dll}")
            list(APPEND _WIN_RUNTIME_DLLS "${_dll}")
        endif()
    endforeach()
    foreach(_occt_mod IN LISTS _OCCT_MODULES)
        foreach(_occt_bin_dir IN ITEMS
            "${ORCASLICER_DEPS_PREFIX}/bin/occt"
            "${ORCASLICER_DEPS_PREFIX}/bin"
        )
            if(EXISTS "${_occt_bin_dir}/${_occt_mod}.dll")
                list(APPEND _WIN_RUNTIME_DLLS "${_occt_bin_dir}/${_occt_mod}.dll")
                break()
            endif()
        endforeach()
    endforeach()
    if(_WIN_RUNTIME_DLLS)
        add_custom_command(TARGET orcacli_engine POST_BUILD
            COMMAND ${CMAKE_COMMAND} -E copy_if_different ${_WIN_RUNTIME_DLLS} "$<TARGET_FILE_DIR:orcacli_engine>"
            COMMAND ${CMAKE_COMMAND} -E copy_if_different ${_WIN_RUNTIME_DLLS} "${CMAKE_BINARY_DIR}/bindings/node"
        )
        if(CMAKE_CONFIGURATION_TYPES)
            add_custom_command(TARGET orcacli_engine POST_BUILD
                COMMAND ${CMAKE_COMMAND} -E copy_if_different ${_WIN_RUNTIME_DLLS} "${CMAKE_BINARY_DIR}/bindings/node/$<CONFIG>"
            )
        endif()
    endif()
endif()

# When building from OrcaSlicerAddon root (via build.sh), also copy to the bindings/node subdir
# that cmake-js uses when npm run build is invoked. This ensures the addon always loads the latest engine.
get_filename_component(_ADDON_ROOT "${CMAKE_CURRENT_SOURCE_DIR}/.." ABSOLUTE)
set(_NODE_BUILD_DIR "${_ADDON_ROOT}/bindings/node/build/bindings/node")
if(EXISTS "${_NODE_BUILD_DIR}" OR EXISTS "${_ADDON_ROOT}/bindings/node/build")
    add_custom_command(TARGET orcacli_engine POST_BUILD
        COMMAND ${CMAKE_COMMAND} -E make_directory "${_NODE_BUILD_DIR}"
        COMMAND ${CMAKE_COMMAND} -E copy "$<TARGET_FILE:orcacli_engine>" "${_NODE_BUILD_DIR}"
        COMMENT "Copying engine library to Node addon build directory"
    )
endif()


