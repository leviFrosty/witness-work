#include "RoomVulkan.h"
#include <android/native_window_jni.h>
#include <cstring>
#include <memory>

namespace room {
namespace {

constexpr uint32_t pixels = scene.width * scene.height;
constexpr std::array<jsize, 4> lengths{4 * pixels, 2 * pixels, pixels, 4 * pixels};
constexpr VkDeviceSize bufferSize = uniformBytes + 11 * pixels;

struct Light {
  float values[36];

  uint32_t flags(int index) const {
    uint32_t bits;
    std::memcpy(&bits, &values[16 + index], sizeof(bits));
    return bits;
  }

  auto geometry() const {
    return std::array<float, 11>{values[0], values[1], float(values[2] > 0), values[5], values[7],
                                 values[13], float(flags(0)), float(flags(1) & (1 | 4 | 32 | 256)),
                                 values[24], values[25], values[26]};
  }

  bool live() const { return flags(0) > 0 && flags(3) == 0 && values[3] > 0; }
};
static_assert(sizeof(Light) == uniformBytes);

struct Renderer {
  std::unique_ptr<ANativeWindow, decltype(&ANativeWindow_release)> window{nullptr, ANativeWindow_release};
  RoomSurface surface;
  RoomPipelines pipelines;
  VkDevice device{};
  VkCommandPool pool{};
  VkCommandBuffer commands{};
  VkFence fence{};
  VkSemaphore acquired{};
  VkQueryPool timestamps{};
  VkPhysicalDeviceMemoryProperties memory{};
  VkBuffer buffer{};
  VkDeviceMemory storage{};
  void *mapped{};
  std::array<jbyte, 4 * pixels> incoming{};
  std::array<jbyte, bufferSize - uniformBytes> uploaded{};
  std::array<VkImage, TextureCount> textures{};
  std::array<VkDeviceMemory, TextureCount> allocations{};
  std::array<Target, TextureCount> targets{};
  Light previous{};
  bool submitted = false;
  bool historyIsLatest = false;
  int retries = 0;

  void create(ANativeWindow *nativeWindow) {
    if (!nativeWindow) throw std::runtime_error("No Android surface");
    window.reset(nativeWindow);
    surface.create(nativeWindow);
    device = surface.device;
    vkGetPhysicalDeviceMemoryProperties(surface.physical, &memory);
    pipelines.create(surface);
    createTextures();
    pipelines.bind(buffer, targets);

    VkCommandPoolCreateInfo poolInfo{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
    poolInfo.flags = VK_COMMAND_POOL_CREATE_RESET_COMMAND_BUFFER_BIT;
    poolInfo.queueFamilyIndex = surface.family;
    check(vkCreateCommandPool(device, &poolInfo, nullptr, &pool));
    VkCommandBufferAllocateInfo allocation{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
    allocation.commandPool = pool;
    allocation.commandBufferCount = 1;
    check(vkAllocateCommandBuffers(device, &allocation, &commands));
    VkFenceCreateInfo fenceInfo{VK_STRUCTURE_TYPE_FENCE_CREATE_INFO};
    check(vkCreateFence(device, &fenceInfo, nullptr, &fence));
    VkSemaphoreCreateInfo semaphore{VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO};
    check(vkCreateSemaphore(device, &semaphore, nullptr, &acquired));
    if (surface.timestampBits) {
      VkQueryPoolCreateInfo queries{VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO};
      queries.queryType = VK_QUERY_TYPE_TIMESTAMP;
      queries.queryCount = 2;
      check(vkCreateQueryPool(device, &queries, nullptr, &timestamps));
    }
  }

  VkDeviceMemory allocate(const VkMemoryRequirements &requirements, VkMemoryPropertyFlags flags) const {
    for (uint32_t index = 0; index < memory.memoryTypeCount; ++index) {
      if (!(requirements.memoryTypeBits & (1u << index))) continue;
      if ((memory.memoryTypes[index].propertyFlags & flags) != flags) continue;
      VkMemoryAllocateInfo info{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
      info.allocationSize = requirements.size;
      info.memoryTypeIndex = index;
      VkDeviceMemory result{};
      check(vkAllocateMemory(device, &info, nullptr, &result));
      return result;
    }
    throw std::runtime_error("No compatible Vulkan memory type");
  }

  void createTextures() {
    VkBufferCreateInfo staging{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
    staging.size = bufferSize;
    staging.usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT;
    check(vkCreateBuffer(device, &staging, nullptr, &buffer));
    VkMemoryRequirements requirements{};
    vkGetBufferMemoryRequirements(device, buffer, &requirements);
    storage = allocate(requirements, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
    check(vkBindBufferMemory(device, buffer, storage, 0));
    check(vkMapMemory(device, storage, 0, bufferSize, 0, &mapped));

    for (uint32_t index = 0; index < TextureCount; ++index) {
      const bool input = index < Visibility;
      const auto size = index >= Composite ? highCrop : scene;
      VkImageCreateInfo info{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
      info.imageType = VK_IMAGE_TYPE_2D;
      info.format = input ? rgba : pipelines.precision;
      if (index == Mask) info.format = VK_FORMAT_R8G8_UNORM;
      if (index == Relief) info.format = VK_FORMAT_R8_UNORM;
      info.extent = {size.width, size.height, 1};
      info.mipLevels = info.arrayLayers = 1;
      info.samples = VK_SAMPLE_COUNT_1_BIT;
      info.tiling = VK_IMAGE_TILING_OPTIMAL;
      info.usage = VK_IMAGE_USAGE_SAMPLED_BIT | (input ? VK_IMAGE_USAGE_TRANSFER_DST_BIT : VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT);
      check(vkCreateImage(device, &info, nullptr, &textures[index]));
      vkGetImageMemoryRequirements(device, textures[index], &requirements);
      allocations[index] = allocate(requirements, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
      check(vkBindImageMemory(device, textures[index], allocations[index], 0));
      targets[index].create(device, textures[index], info.format, size, input ? VK_NULL_HANDLE : pipelines.offscreen);
    }
  }

  bool upload(JNIEnv *env, jbyteArray bytes, uint32_t layer, VkDeviceSize offset, bool &geometryChanged) {
    const auto length = env->GetArrayLength(bytes);
    if (length != lengths[layer] && !(layer == Mask && length == pixels))
      throw std::runtime_error("Invalid pixel map");
    env->GetByteArrayRegion(bytes, 0, length, incoming.data());
    auto *source = incoming.data();
    if (layer == Mask) {
      source += 2 * pixels;
      for (uint32_t pixel = 0; pixel < pixels; ++pixel) {
        source[2 * pixel] = incoming[pixel];
        source[2 * pixel + 1] = length == pixels ? 0 : incoming[pixels + pixel];
      }
    }
    auto *last = uploaded.data() + (offset - uniformBytes);
    const uint32_t stride = lengths[layer] / scene.height;
    uint32_t start = 0, end = scene.height;
    if (submitted) {
      auto unchanged = [&](uint32_t row) {
        return std::memcmp(source + row * stride, last + row * stride, stride) == 0;
      };
      while (start < end && unchanged(start)) ++start;
      if (start == end) return false;
      while (unchanged(end - 1)) --end;
    }
    const auto first = start * stride;
    const auto count = (end - start) * stride;
    if (layer == Mask || layer == Relief) geometryChanged = true;
    if (layer == Optics && !geometryChanged) {
      for (auto tag = first + 3; tag < first + count; tag += 4) {
        if (source[tag] == last[tag]) continue;
        geometryChanged = true;
        break;
      }
    }
    std::memcpy(last + first, source + first, count);
    std::memcpy(static_cast<jbyte *>(mapped) + offset + first, source + first, count);

    VkImageMemoryBarrier barrier{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
    barrier.srcQueueFamilyIndex = barrier.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
    barrier.image = textures[layer];
    barrier.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
    barrier.oldLayout = submitted ? VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL : VK_IMAGE_LAYOUT_UNDEFINED;
    barrier.srcAccessMask = submitted ? VK_ACCESS_SHADER_READ_BIT : 0;
    barrier.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    barrier.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    vkCmdPipelineBarrier(commands, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT,
                         0, 0, nullptr, 0, nullptr, 1, &barrier);
    VkBufferImageCopy region{};
    region.bufferOffset = offset + first;
    region.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    region.imageOffset.y = static_cast<int32_t>(start);
    region.imageExtent = {scene.width, end - start, 1};
    vkCmdCopyBufferToImage(commands, buffer, textures[layer], barrier.newLayout, 1, &region);
    barrier.oldLayout = barrier.newLayout;
    barrier.newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
    barrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    barrier.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
    vkCmdPipelineBarrier(commands, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT,
                         0, 0, nullptr, 0, nullptr, 1, &barrier);
    return true;
  }

  double previousTime() const {
    if (!submitted) return 0;
    check(vkWaitForFences(device, 1, &fence, VK_TRUE, 2'000'000'000));
    if (!timestamps) return 0;
    uint64_t ticks[2]{};
    check(vkGetQueryPoolResults(device, timestamps, 0, 2, sizeof(ticks), ticks, sizeof(uint64_t), VK_QUERY_RESULT_64_BIT));
    const uint64_t mask = UINT64_MAX >> (64 - surface.timestampBits);
    return ((ticks[1] - ticks[0]) & mask) * double(surface.timestampPeriod) / 1e6;
  }

  double retry(bool recreate) {
    if (recreate) surface.requested = {};
    if (++retries > 5) throw std::runtime_error("Vulkan presentation stalled");
    return -1;
  }

  double draw(JNIEnv *env, VkExtent2D size, const Light &light, const std::array<jbyteArray, 4> &layers) {
    const double gpuMs = previousTime();
    surface.resize(size, pipelines.screen);
    uint32_t index = 0;
    auto result = vkAcquireNextImageKHR(device, surface.chain, 100'000'000, acquired, VK_NULL_HANDLE, &index);
    if (result == VK_ERROR_OUT_OF_DATE_KHR) return retry(true);
    if (result == VK_TIMEOUT || result == VK_NOT_READY) return retry(false);
    if (result != VK_SUBOPTIMAL_KHR) check(result);
    auto &output = surface.images[index];

    check(vkResetCommandBuffer(commands, 0));
    VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
    begin.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
    check(vkBeginCommandBuffer(commands, &begin));
    if (timestamps) {
      vkCmdResetQueryPool(commands, timestamps, 0, 2);
      vkCmdWriteTimestamp(commands, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, timestamps, 0);
    }
    bool geometryChanged = !submitted || light.geometry() != previous.geometry();
    bool artChanged = false;
    bool opticsChanged = false;
    VkDeviceSize offset = uniformBytes;
    for (uint32_t layer = 0; layer < layers.size(); ++layer) {
      if (layers[layer] && upload(env, layers[layer], layer, offset, geometryChanged)) {
        if (layer == Art) artChanged = true;
        if (layer == Optics) opticsChanged = true;
      }
      offset += lengths[layer];
    }
    const float elapsed = light.values[3] - previous.values[3];
    const uint32_t reuse = !geometryChanged && !artChanged && !opticsChanged && light.live() && previous.live() &&
                           light.flags(1) == previous.flags(1) && elapsed > 0 && elapsed <= .11f;
    std::memcpy(mapped, &light, sizeof(light));
    std::memcpy(static_cast<jbyte *>(mapped) + 18 * sizeof(float), &reuse, sizeof(reuse));
    if (geometryChanged || artChanged || opticsChanged) {
      const bool bounce = light.flags(0) > 0 && (light.flags(1) & 4);
      if (!submitted || (geometryChanged && (bounce || (light.flags(1) & (1 | 32))))) {
        pipelines.draw(commands, Shadow, targets[Visibility].framebuffer, scene);
      }
      if (!submitted || bounce) {
        if (geometryChanged || opticsChanged) pipelines.draw(commands, Direct, targets[Illumination].framebuffer, scene);
        pipelines.draw(commands, Bounce, targets[Diffuse].framebuffer, scene);
      }
    }
    const auto destination = reuse && !historyIsLatest ? History : Composite;
    const auto historySet = historyIsLatest ? pipelines.fromHistory : pipelines.fromComposite;
    pipelines.draw(commands, Final, targets[destination].framebuffer, light.flags(0) == 2 ? highCrop : crop,
                   reuse ? historySet : VK_NULL_HANDLE);
    pipelines.draw(commands, Present, output.framebuffer, surface.size,
                   destination == History ? pipelines.presentHistory : VK_NULL_HANDLE);
    if (timestamps) vkCmdWriteTimestamp(commands, VK_PIPELINE_STAGE_BOTTOM_OF_PIPE_BIT, timestamps, 1);
    check(vkEndCommandBuffer(commands));

    VkPipelineStageFlags wait = VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT;
    VkSubmitInfo submission{VK_STRUCTURE_TYPE_SUBMIT_INFO};
    submission.waitSemaphoreCount = 1;
    submission.pWaitSemaphores = &acquired;
    submission.pWaitDstStageMask = &wait;
    submission.commandBufferCount = 1;
    submission.pCommandBuffers = &commands;
    submission.signalSemaphoreCount = 1;
    submission.pSignalSemaphores = &output.ready;
    check(vkResetFences(device, 1, &fence));
    check(vkQueueSubmit(surface.queue, 1, &submission, fence));
    submitted = true;
    historyIsLatest = destination == History;
    previous = light;

    VkPresentInfoKHR present{VK_STRUCTURE_TYPE_PRESENT_INFO_KHR};
    present.waitSemaphoreCount = 1;
    present.pWaitSemaphores = &output.ready;
    present.swapchainCount = 1;
    present.pSwapchains = &surface.chain;
    present.pImageIndices = &index;
    result = vkQueuePresentKHR(surface.queue, &present);
    if (result == VK_ERROR_OUT_OF_DATE_KHR) return retry(true);
    if (result != VK_SUBOPTIMAL_KHR) check(result);
    retries = 0;
    return gpuMs;
  }

  ~Renderer() {
    if (!device) return;
    vkDeviceWaitIdle(device);
    surface.releaseImages();
    vkDestroyCommandPool(device, pool, nullptr);
    vkDestroyFence(device, fence, nullptr);
    vkDestroySemaphore(device, acquired, nullptr);
    vkDestroyQueryPool(device, timestamps, nullptr);
    for (uint32_t index = 0; index < TextureCount; ++index) {
      targets[index].destroy(device);
      vkDestroyImage(device, textures[index], nullptr);
      vkFreeMemory(device, allocations[index], nullptr);
    }
    if (mapped) vkUnmapMemory(device, storage);
    vkDestroyBuffer(device, buffer, nullptr);
    vkFreeMemory(device, storage, nullptr);
  }
};

void fail(JNIEnv *env, const std::exception &error) {
  if (!env->ExceptionCheck()) env->ThrowNew(env->FindClass("java/lang/IllegalStateException"), error.what());
}

}
}

extern "C" JNIEXPORT jlong JNICALL
Java_expo_modules_pixellight_Vulkan_create(JNIEnv *env, jobject, jobject surface) {
  try {
    auto renderer = std::make_unique<room::Renderer>();
    renderer->create(ANativeWindow_fromSurface(env, surface));
    return reinterpret_cast<jlong>(renderer.release());
  } catch (const std::exception &error) {
    room::fail(env, error);
    return 0;
  }
}

extern "C" JNIEXPORT jdouble JNICALL
Java_expo_modules_pixellight_Vulkan_draw(JNIEnv *env, jobject, jlong handle, jint width, jint height,
    jfloatArray uniforms, jbyteArray art, jbyteArray mask, jbyteArray relief, jbyteArray optics) {
  try {
    if (env->GetArrayLength(uniforms) != 36) throw std::runtime_error("Invalid room uniforms");
    room::Light light;
    env->GetFloatArrayRegion(uniforms, 0, 36, light.values);
    return reinterpret_cast<room::Renderer *>(handle)->draw(env, {uint32_t(width), uint32_t(height)},
                                                           light, {art, mask, relief, optics});
  } catch (const std::exception &error) {
    room::fail(env, error);
    return -1;
  }
}

extern "C" JNIEXPORT void JNICALL
Java_expo_modules_pixellight_Vulkan_destroy(JNIEnv *, jobject, jlong handle) {
  delete reinterpret_cast<room::Renderer *>(handle);
}
