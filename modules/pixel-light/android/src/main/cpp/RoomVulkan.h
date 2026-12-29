#pragma once

#include <vulkan/vulkan.h>
#include <array>
#include <stdexcept>
#include <string>
#include <vector>

namespace room {

inline void check(VkResult result) {
  if (result != VK_SUCCESS) throw std::runtime_error("Vulkan error " + std::to_string(result));
}

constexpr VkExtent2D scene{180, 100};
constexpr VkExtent2D crop{146, 90};
constexpr VkDeviceSize uniformBytes = 36 * sizeof(float);
constexpr VkFormat rgba = VK_FORMAT_R8G8B8A8_UNORM;
enum Pass { Shadow, Direct, Bounce, Final, Present, PassCount };
enum Texture { Art, Mask, Relief, Optics, Visibility, Illumination, Diffuse, Composite, TextureCount };

struct Target {
  VkImageView view{};
  VkFramebuffer framebuffer{};

  void create(VkDevice device, VkImage image, VkFormat format, VkExtent2D size, VkRenderPass pass);
  void destroy(VkDevice device);
};

struct RoomSurface {
  VkInstance instance{};
  VkSurfaceKHR surface{};
  VkPhysicalDevice physical{};
  VkDevice device{};
  VkQueue queue{};
  uint32_t family{};
  uint32_t timestampBits{};
  float timestampPeriod{};
  VkSurfaceFormatKHR format{};
  VkSwapchainKHR chain{};
  VkExtent2D size{};
  VkExtent2D requested{};
  struct Image : Target { VkSemaphore ready{}; };
  std::vector<Image> images;

  void create(ANativeWindow *window);
  void resize(VkExtent2D dimensions, VkRenderPass pass);
  void releaseImages();
  ~RoomSurface();
};

struct RoomPipelines {
  VkDevice device{};
  VkRenderPass offscreen{};
  VkRenderPass screen{};
  VkPipelineLayout layout{};
  VkDescriptorSetLayout bindings{};
  VkDescriptorPool pool{};
  VkSampler sampler{};
  std::array<VkDescriptorSet, PassCount> sets{};
  std::array<VkPipeline, PassCount> pipelines{};

  void create(VkDevice logical, VkFormat format);
  void bind(VkBuffer uniforms, const std::array<Target, TextureCount> &targets);
  void draw(VkCommandBuffer commands, Pass pass, VkFramebuffer framebuffer, VkExtent2D size) const;
  ~RoomPipelines();
};

}
