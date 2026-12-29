cmake_minimum_required(VERSION 3.22)
project(pixellight LANGUAGES CXX)

set(shaders "${CMAKE_CURRENT_SOURCE_DIR}/../shaders")
file(GLOB_RECURSE shader_sources CONFIGURE_DEPENDS "${shaders}/*")
find_program(node node REQUIRED)
find_program(glslc glslc PATHS "${ANDROID_NDK}/shader-tools/${ANDROID_HOST_TAG}" NO_DEFAULT_PATH NO_CMAKE_FIND_ROOT_PATH REQUIRED)

set(stages fullscreen.vert shadow.frag direct.frag bounce.frag final.frag direct16.frag bounce16.frag final16.frag)
add_custom_command(OUTPUT ${stages}
  COMMAND "${node}" "${shaders}/build.mjs" "${CMAKE_CURRENT_BINARY_DIR}"
  DEPENDS ${shader_sources} VERBATIM)
configure_file(src/main/cpp/present.frag present.frag COPYONLY)
list(APPEND stages present.frag)
foreach(stage IN LISTS stages)
  add_custom_command(OUTPUT "${stage}.inc"
    COMMAND "${glslc}" --target-env=vulkan1.0 -O -mfmt=num "${stage}" -o "${stage}.inc"
    DEPENDS "${stage}" VERBATIM)
  list(APPEND spirv "${stage}.inc")
endforeach()

add_library(pixellight SHARED src/main/cpp/RoomRenderer.cpp src/main/cpp/RoomPipelines.cpp src/main/cpp/RoomSurface.cpp ${spirv})
target_compile_features(pixellight PRIVATE cxx_std_17)
target_include_directories(pixellight PRIVATE "${CMAKE_CURRENT_BINARY_DIR}")
target_compile_definitions(pixellight PRIVATE VK_USE_PLATFORM_ANDROID_KHR)
target_link_libraries(pixellight PRIVATE android vulkan)
