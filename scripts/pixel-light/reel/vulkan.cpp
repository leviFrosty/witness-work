#include "RoomVulkan.h"
#include <algorithm>
#include <cstdio>

using namespace room;

RoomSurface::~RoomSurface() {
  vkDestroyDevice(device, nullptr);
  vkDestroyInstance(instance, nullptr);
}

void initialize(RoomSurface &surface) {
  VkInstanceCreateInfo instance{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
  check(vkCreateInstance(&instance, nullptr, &surface.instance));
  uint32_t count = 1;
  check(vkEnumeratePhysicalDevices(surface.instance, &count, &surface.physical));
  if (!count) throw std::runtime_error("Missing Vulkan device");
  float priority = 1;
  VkDeviceQueueCreateInfo queue{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
  queue.queueCount = 1;
  queue.pQueuePriorities = &priority;
  VkDeviceCreateInfo device{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
  device.queueCreateInfoCount = 1;
  device.pQueueCreateInfos = &queue;
  check(vkCreateDevice(surface.physical, &device, nullptr, &surface.device));
  vkGetDeviceQueue(surface.device, 0, 0, &surface.queue);
  surface.format.format = rgba;
}

int main() {
  RoomSurface surface;
  initialize(surface);
  auto device = surface.device;
  RoomPipelines pipelines;
  pipelines.create(surface);
  VkPhysicalDeviceMemoryProperties memory{};
  vkGetPhysicalDeviceMemoryProperties(surface.physical, &memory);
  auto allocate = [&](VkMemoryRequirements requirements, VkMemoryPropertyFlags flags) {
    for (uint32_t index = 0; index < memory.memoryTypeCount; ++index) {
      if (!(requirements.memoryTypeBits & (1u << index)) || (memory.memoryTypes[index].propertyFlags & flags) != flags) continue;
      VkMemoryAllocateInfo info{VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO};
      info.allocationSize = requirements.size;
      info.memoryTypeIndex = index;
      VkDeviceMemory allocation{};
      check(vkAllocateMemory(device, &info, nullptr, &allocation));
      return allocation;
    }
    throw std::runtime_error("No compatible memory");
  };
  VkCommandPoolCreateInfo poolInfo{VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO};
  VkCommandPool pool{};
  check(vkCreateCommandPool(device, &poolInfo, nullptr, &pool));
  VkCommandBufferAllocateInfo commandInfo{VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO};
  commandInfo.commandPool = pool;
  commandInfo.commandBufferCount = 1;
  VkCommandBuffer commands{};
  check(vkAllocateCommandBuffers(device, &commandInfo, &commands));
  VkCommandBufferBeginInfo begin{VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO};
  check(vkBeginCommandBuffer(commands, &begin));

  constexpr uint32_t inputBytes = uniformBytes + scene.width * scene.height * 11;
  constexpr uint32_t channels = highCrop.width * highCrop.height * 4;
  VkBufferCreateInfo staging{VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO};
  staging.size = inputBytes + channels * sizeof(_Float16);
  staging.usage = VK_BUFFER_USAGE_UNIFORM_BUFFER_BIT | VK_BUFFER_USAGE_TRANSFER_SRC_BIT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
  VkBuffer buffer{};
  check(vkCreateBuffer(device, &staging, nullptr, &buffer));
  VkMemoryRequirements requirements{};
  vkGetBufferMemoryRequirements(device, buffer, &requirements);
  auto storage = allocate(requirements, VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT);
  check(vkBindBufferMemory(device, buffer, storage, 0));
  void *mapped{};
  check(vkMapMemory(device, storage, 0, staging.size, 0, &mapped));
  if (fread(mapped, 1, inputBytes, stdin) != inputBytes) throw std::runtime_error("Missing frame");

  std::array<VkImage, TextureCount> images{};
  std::array<Target, TextureCount> targets{};
  std::array<VkDeviceMemory, TextureCount> allocations{};
  constexpr VkFormat formats[] = {rgba, VK_FORMAT_R8G8_UNORM, VK_FORMAT_R8_UNORM, rgba};
  constexpr int strides[] = {4, 2, 1, 4};
  VkDeviceSize offset = uniformBytes;
  VkImageSubresourceRange range{VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
  for (uint32_t index = 0; index < TextureCount; ++index) {
    bool input = index < Visibility;
    auto size = index < Composite ? scene : highCrop;
    VkImageCreateInfo info{VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO};
    info.imageType = VK_IMAGE_TYPE_2D;
    info.extent = {size.width, size.height, 1};
    info.format = input ? formats[index] : pipelines.precision;
    info.samples = VK_SAMPLE_COUNT_1_BIT;
    info.mipLevels = info.arrayLayers = 1;
    info.usage = VK_IMAGE_USAGE_SAMPLED_BIT | (input ? VK_IMAGE_USAGE_TRANSFER_DST_BIT : VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT | VK_IMAGE_USAGE_TRANSFER_SRC_BIT);
    check(vkCreateImage(device, &info, nullptr, &images[index]));
    vkGetImageMemoryRequirements(device, images[index], &requirements);
    allocations[index] = allocate(requirements, VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT);
    check(vkBindImageMemory(device, images[index], allocations[index], 0));
    VkImageViewCreateInfo view{VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO};
    view.image = images[index];
    view.viewType = VK_IMAGE_VIEW_TYPE_2D;
    view.format = info.format;
    view.subresourceRange = range;
    check(vkCreateImageView(device, &view, nullptr, &targets[index].view));
    if (!input) {
      VkFramebufferCreateInfo frame{VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO};
      frame.renderPass = pipelines.offscreen;
      frame.attachmentCount = frame.layers = 1;
      frame.pAttachments = &targets[index].view;
      frame.width = size.width;
      frame.height = size.height;
      check(vkCreateFramebuffer(device, &frame, nullptr, &targets[index].framebuffer));
      continue;
    }
    VkImageMemoryBarrier barrier{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
    barrier.image = images[index];
    barrier.subresourceRange = range;
    barrier.newLayout = VK_IMAGE_LAYOUT_TRANSFER_DST_OPTIMAL;
    barrier.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    vkCmdPipelineBarrier(commands, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &barrier);
    VkBufferImageCopy copy{};
    copy.bufferOffset = offset;
    copy.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
    copy.imageExtent = info.extent;
    vkCmdCopyBufferToImage(commands, buffer, images[index], barrier.newLayout, 1, &copy);
    offset += scene.width * scene.height * strides[index];
    barrier.oldLayout = barrier.newLayout;
    barrier.newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
    barrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
    barrier.dstAccessMask = VK_ACCESS_SHADER_READ_BIT;
    vkCmdPipelineBarrier(commands, VK_PIPELINE_STAGE_TRANSFER_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT, 0, 0, nullptr, 0, nullptr, 1, &barrier);
  }
  pipelines.bind(buffer, targets);
  for (auto pass : {Shadow, Direct, Bounce, Final})
    pipelines.draw(commands, pass, targets[Visibility + pass].framebuffer, pass == Final ? highCrop : scene);

  VkImageMemoryBarrier readback{VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER};
  readback.image = images[Composite];
  readback.subresourceRange = range;
  readback.oldLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
  readback.newLayout = VK_IMAGE_LAYOUT_TRANSFER_SRC_OPTIMAL;
  readback.srcAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
  readback.dstAccessMask = VK_ACCESS_TRANSFER_READ_BIT;
  vkCmdPipelineBarrier(commands, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 0, nullptr, 0, nullptr, 1, &readback);
  VkBufferImageCopy result{};
  result.bufferOffset = inputBytes;
  result.imageSubresource = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 0, 1};
  result.imageExtent = {highCrop.width, highCrop.height, 1};
  vkCmdCopyImageToBuffer(commands, images[Composite], readback.newLayout, buffer, 1, &result);
  check(vkEndCommandBuffer(commands));
  VkSubmitInfo submission{VK_STRUCTURE_TYPE_SUBMIT_INFO};
  submission.commandBufferCount = 1;
  submission.pCommandBuffers = &commands;
  check(vkQueueSubmit(surface.queue, 1, &submission, nullptr));
  check(vkQueueWaitIdle(surface.queue));
  auto bytes = static_cast<unsigned char *>(mapped) + inputBytes;
  if (pipelines.precision != rgba) {
    auto values = reinterpret_cast<const _Float16 *>(bytes);
    for (uint32_t index = 0; index < channels; ++index)
      bytes[index] = static_cast<unsigned char>(std::clamp(float(values[index]), 0.f, 1.f) * 255.f + .5f);
  }
  fwrite(bytes, 1, channels, stdout);
  vkDestroyCommandPool(device, pool, nullptr);
  for (uint32_t index = 0; index < TextureCount; ++index) {
    vkDestroyFramebuffer(device, targets[index].framebuffer, nullptr);
    vkDestroyImageView(device, targets[index].view, nullptr);
    vkDestroyImage(device, images[index], nullptr);
    vkFreeMemory(device, allocations[index], nullptr);
  }
  vkUnmapMemory(device, storage);
  vkDestroyBuffer(device, buffer, nullptr);
  vkFreeMemory(device, storage, nullptr);
}
