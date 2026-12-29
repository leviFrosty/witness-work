#include "RoomVulkan.h"
#include <algorithm>

namespace room {

void Target::create(VkDevice device, VkImage image, VkFormat format, VkExtent2D size, VkRenderPass pass) {
  VkImageViewCreateInfo info{VK_STRUCTURE_TYPE_IMAGE_VIEW_CREATE_INFO};
  info.image = image;
  info.viewType = VK_IMAGE_VIEW_TYPE_2D;
  info.format = format;
  info.subresourceRange = {VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 1};
  check(vkCreateImageView(device, &info, nullptr, &view));
  if (!pass) return;
  VkFramebufferCreateInfo frame{VK_STRUCTURE_TYPE_FRAMEBUFFER_CREATE_INFO};
  frame.renderPass = pass;
  frame.attachmentCount = 1;
  frame.pAttachments = &view;
  frame.width = size.width;
  frame.height = size.height;
  frame.layers = 1;
  check(vkCreateFramebuffer(device, &frame, nullptr, &framebuffer));
}

void Target::destroy(VkDevice device) {
  vkDestroyFramebuffer(device, framebuffer, nullptr);
  vkDestroyImageView(device, view, nullptr);
}

void RoomSurface::create(ANativeWindow *window) {
  const char *extensions[] = {VK_KHR_SURFACE_EXTENSION_NAME, VK_KHR_ANDROID_SURFACE_EXTENSION_NAME};
  VkApplicationInfo app{VK_STRUCTURE_TYPE_APPLICATION_INFO};
  app.pApplicationName = "PixelLight";
  app.apiVersion = VK_API_VERSION_1_0;
  VkInstanceCreateInfo setup{VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO};
  setup.pApplicationInfo = &app;
  setup.enabledExtensionCount = 2;
  setup.ppEnabledExtensionNames = extensions;
  check(vkCreateInstance(&setup, nullptr, &instance));
  VkAndroidSurfaceCreateInfoKHR android{VK_STRUCTURE_TYPE_ANDROID_SURFACE_CREATE_INFO_KHR};
  android.window = window;
  check(vkCreateAndroidSurfaceKHR(instance, &android, nullptr, &surface));

  uint32_t count = 0;
  check(vkEnumeratePhysicalDevices(instance, &count, nullptr));
  std::vector<VkPhysicalDevice> devices(count);
  check(vkEnumeratePhysicalDevices(instance, &count, devices.data()));
  for (auto candidate : devices) {
    vkGetPhysicalDeviceQueueFamilyProperties(candidate, &count, nullptr);
    std::vector<VkQueueFamilyProperties> families(count);
    vkGetPhysicalDeviceQueueFamilyProperties(candidate, &count, families.data());
    for (uint32_t index = 0; index < count; ++index) {
      if (!(families[index].queueFlags & VK_QUEUE_GRAPHICS_BIT)) continue;
      VkBool32 supported = VK_FALSE;
      check(vkGetPhysicalDeviceSurfaceSupportKHR(candidate, index, surface, &supported));
      if (!supported) continue;
      physical = candidate;
      family = index;
      timestampBits = families[index].timestampValidBits;
      break;
    }
    if (physical) break;
  }
  if (!physical) throw std::runtime_error("No Vulkan presentation queue");
  VkPhysicalDeviceProperties properties{};
  vkGetPhysicalDeviceProperties(physical, &properties);
  timestampPeriod = properties.limits.timestampPeriod;

  check(vkGetPhysicalDeviceSurfaceFormatsKHR(physical, surface, &count, nullptr));
  std::vector<VkSurfaceFormatKHR> formats(count);
  check(vkGetPhysicalDeviceSurfaceFormatsKHR(physical, surface, &count, formats.data()));
  for (const auto &candidate : formats) {
    if (candidate.colorSpace != VK_COLOR_SPACE_SRGB_NONLINEAR_KHR) continue;
    if (candidate.format == rgba || candidate.format == VK_FORMAT_B8G8R8A8_UNORM) {
      format = candidate;
      break;
    }
  }
  if (format.format == VK_FORMAT_UNDEFINED) throw std::runtime_error("No unorm presentation format");

  const float priority = 1;
  VkDeviceQueueCreateInfo queueInfo{VK_STRUCTURE_TYPE_DEVICE_QUEUE_CREATE_INFO};
  queueInfo.queueFamilyIndex = family;
  queueInfo.queueCount = 1;
  queueInfo.pQueuePriorities = &priority;
  const char *swapchain = VK_KHR_SWAPCHAIN_EXTENSION_NAME;
  VkDeviceCreateInfo info{VK_STRUCTURE_TYPE_DEVICE_CREATE_INFO};
  info.queueCreateInfoCount = 1;
  info.pQueueCreateInfos = &queueInfo;
  info.enabledExtensionCount = 1;
  info.ppEnabledExtensionNames = &swapchain;
  check(vkCreateDevice(physical, &info, nullptr, &device));
  vkGetDeviceQueue(device, family, 0, &queue);
}

void RoomSurface::resize(VkExtent2D dimensions, VkRenderPass pass) {
  if (chain && requested.width == dimensions.width && requested.height == dimensions.height) return;
  if (chain) {
    check(vkDeviceWaitIdle(device));
    releaseImages();
  }
  requested = dimensions;
  VkSurfaceCapabilitiesKHR caps{};
  check(vkGetPhysicalDeviceSurfaceCapabilitiesKHR(physical, surface, &caps));
  size = {std::clamp(dimensions.width, caps.minImageExtent.width, caps.maxImageExtent.width),
          std::clamp(dimensions.height, caps.minImageExtent.height, caps.maxImageExtent.height)};
  VkSwapchainCreateInfoKHR info{VK_STRUCTURE_TYPE_SWAPCHAIN_CREATE_INFO_KHR};
  info.surface = surface;
  info.minImageCount = caps.minImageCount + 1;
  if (caps.maxImageCount) info.minImageCount = std::min(info.minImageCount, caps.maxImageCount);
  info.imageFormat = format.format;
  info.imageColorSpace = format.colorSpace;
  info.imageExtent = size;
  info.imageArrayLayers = 1;
  info.imageUsage = VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT;
  info.imageSharingMode = VK_SHARING_MODE_EXCLUSIVE;
  info.preTransform = caps.supportedTransforms & VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR
    ? VK_SURFACE_TRANSFORM_IDENTITY_BIT_KHR : caps.currentTransform;
  info.compositeAlpha = caps.supportedCompositeAlpha & VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR
    ? VK_COMPOSITE_ALPHA_OPAQUE_BIT_KHR : VK_COMPOSITE_ALPHA_INHERIT_BIT_KHR;
  info.presentMode = VK_PRESENT_MODE_FIFO_KHR;
  info.clipped = VK_TRUE;
  check(vkCreateSwapchainKHR(device, &info, nullptr, &chain));
  uint32_t count = 0;
  check(vkGetSwapchainImagesKHR(device, chain, &count, nullptr));
  std::vector<VkImage> buffers(count);
  check(vkGetSwapchainImagesKHR(device, chain, &count, buffers.data()));
  images.resize(count);
  VkSemaphoreCreateInfo semaphore{VK_STRUCTURE_TYPE_SEMAPHORE_CREATE_INFO};
  for (uint32_t index = 0; index < count; ++index) {
    images[index].create(device, buffers[index], format.format, size, pass);
    check(vkCreateSemaphore(device, &semaphore, nullptr, &images[index].ready));
  }
}

void RoomSurface::releaseImages() {
  for (auto &image : images) {
    image.destroy(device);
    vkDestroySemaphore(device, image.ready, nullptr);
  }
  images.clear();
  vkDestroySwapchainKHR(device, chain, nullptr);
  chain = VK_NULL_HANDLE;
}

RoomSurface::~RoomSurface() {
  if (device) vkDestroyDevice(device, nullptr);
  if (surface) vkDestroySurfaceKHR(instance, surface, nullptr);
  if (instance) vkDestroyInstance(instance, nullptr);
}

}
