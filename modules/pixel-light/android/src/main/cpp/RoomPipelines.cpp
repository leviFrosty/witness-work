#include "RoomVulkan.h"

namespace room {
namespace {

constexpr uint32_t vertex[] = {
#include "fullscreen.vert.inc"
};
constexpr uint32_t shadow[] = {
#include "shadow.frag.inc"
};
constexpr uint32_t direct[] = {
#include "direct.frag.inc"
};
constexpr uint32_t bounce[] = {
#include "bounce.frag.inc"
};
constexpr uint32_t finalColor[] = {
#include "final.frag.inc"
};
constexpr uint32_t direct16[] = {
#include "direct16.frag.inc"
};
constexpr uint32_t bounce16[] = {
#include "bounce16.frag.inc"
};
constexpr uint32_t finalColor16[] = {
#include "final16.frag.inc"
};
constexpr uint32_t present[] = {
#include "present.frag.inc"
};

struct Shader {
  VkDevice device;
  VkShaderModule module{};

  template<size_t count>
  Shader(VkDevice device, const uint32_t (&words)[count]) : device(device) {
    VkShaderModuleCreateInfo info{VK_STRUCTURE_TYPE_SHADER_MODULE_CREATE_INFO};
    info.codeSize = sizeof(words);
    info.pCode = words;
    check(vkCreateShaderModule(device, &info, nullptr, &module));
  }

  ~Shader() { vkDestroyShaderModule(device, module, nullptr); }
};

VkRenderPass renderPass(VkDevice device, VkFormat format, bool presentToWindow) {
  VkAttachmentDescription attachment{};
  attachment.format = format;
  attachment.samples = VK_SAMPLE_COUNT_1_BIT;
  attachment.loadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
  attachment.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
  attachment.stencilLoadOp = VK_ATTACHMENT_LOAD_OP_DONT_CARE;
  attachment.stencilStoreOp = VK_ATTACHMENT_STORE_OP_DONT_CARE;
  attachment.finalLayout = presentToWindow ? VK_IMAGE_LAYOUT_PRESENT_SRC_KHR : VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
  VkAttachmentReference color{0, VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL};
  VkSubpassDescription subpass{};
  subpass.pipelineBindPoint = VK_PIPELINE_BIND_POINT_GRAPHICS;
  subpass.colorAttachmentCount = 1;
  subpass.pColorAttachments = &color;
  VkSubpassDependency dependencies[] = {
    {VK_SUBPASS_EXTERNAL, 0, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT,
     0, VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT},
    {0, VK_SUBPASS_EXTERNAL, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, VK_PIPELINE_STAGE_FRAGMENT_SHADER_BIT,
     VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT, VK_ACCESS_SHADER_READ_BIT}
  };
  VkRenderPassCreateInfo info{VK_STRUCTURE_TYPE_RENDER_PASS_CREATE_INFO};
  info.attachmentCount = 1;
  info.pAttachments = &attachment;
  info.subpassCount = 1;
  info.pSubpasses = &subpass;
  info.dependencyCount = presentToWindow ? 1 : 2;
  info.pDependencies = dependencies;
  VkRenderPass pass{};
  check(vkCreateRenderPass(device, &info, nullptr, &pass));
  return pass;
}

}

void RoomPipelines::create(const RoomSurface &surface) {
  device = surface.device;
  VkFormatProperties half{};
  vkGetPhysicalDeviceFormatProperties(surface.physical, VK_FORMAT_R16G16B16A16_SFLOAT, &half);
  constexpr VkFormatFeatureFlags required = VK_FORMAT_FEATURE_COLOR_ATTACHMENT_BIT | VK_FORMAT_FEATURE_SAMPLED_IMAGE_BIT;
  precision = (half.optimalTilingFeatures & required) == required ? VK_FORMAT_R16G16B16A16_SFLOAT : rgba;
  offscreen = renderPass(device, precision, false);
  screen = renderPass(device, surface.format.format, true);
  VkSamplerCreateInfo nearest{VK_STRUCTURE_TYPE_SAMPLER_CREATE_INFO};
  nearest.magFilter = nearest.minFilter = VK_FILTER_NEAREST;
  nearest.addressModeU = nearest.addressModeV = nearest.addressModeW = VK_SAMPLER_ADDRESS_MODE_CLAMP_TO_EDGE;
  check(vkCreateSampler(device, &nearest, nullptr, &sampler));

  std::array<VkDescriptorSetLayoutBinding, 9> entries{};
  entries[0] = {0, VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER, 1, VK_SHADER_STAGE_FRAGMENT_BIT, nullptr};
  for (uint32_t index = 1; index < entries.size(); ++index) {
    entries[index] = {index, VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 1, VK_SHADER_STAGE_FRAGMENT_BIT, &sampler};
  }
  VkDescriptorSetLayoutCreateInfo descriptors{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO};
  descriptors.bindingCount = entries.size();
  descriptors.pBindings = entries.data();
  check(vkCreateDescriptorSetLayout(device, &descriptors, nullptr, &bindings));
  VkPipelineLayoutCreateInfo pipelineLayout{VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO};
  pipelineLayout.setLayoutCount = 1;
  pipelineLayout.pSetLayouts = &bindings;
  check(vkCreatePipelineLayout(device, &pipelineLayout, nullptr, &layout));

  VkPipelineVertexInputStateCreateInfo input{VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO};
  VkPipelineInputAssemblyStateCreateInfo assembly{VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO};
  assembly.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
  VkPipelineViewportStateCreateInfo viewport{VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO};
  viewport.viewportCount = viewport.scissorCount = 1;
  VkPipelineRasterizationStateCreateInfo raster{VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO};
  raster.lineWidth = 1;
  VkPipelineMultisampleStateCreateInfo samples{VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO};
  samples.rasterizationSamples = VK_SAMPLE_COUNT_1_BIT;
  VkPipelineColorBlendAttachmentState color{};
  color.colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT | VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
  VkPipelineColorBlendStateCreateInfo blend{VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO};
  blend.attachmentCount = 1;
  blend.pAttachments = &color;
  VkDynamicState states[] = {VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR};
  VkPipelineDynamicStateCreateInfo dynamic{VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO};
  dynamic.dynamicStateCount = 2;
  dynamic.pDynamicStates = states;
  Shader fullscreen(device, vertex);
  auto compile = [&](Pass pass, const Shader &fragment) {
    VkPipelineShaderStageCreateInfo stages[] = {
      {VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, nullptr, 0, VK_SHADER_STAGE_VERTEX_BIT, fullscreen.module, "main", nullptr},
      {VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO, nullptr, 0, VK_SHADER_STAGE_FRAGMENT_BIT, fragment.module, "main", nullptr}
    };
    VkGraphicsPipelineCreateInfo info{VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO};
    info.stageCount = 2;
    info.pStages = stages;
    info.pVertexInputState = &input;
    info.pInputAssemblyState = &assembly;
    info.pViewportState = &viewport;
    info.pRasterizationState = &raster;
    info.pMultisampleState = &samples;
    info.pColorBlendState = &blend;
    info.pDynamicState = &dynamic;
    info.layout = layout;
    info.renderPass = pass == Present ? screen : offscreen;
    check(vkCreateGraphicsPipelines(device, VK_NULL_HANDLE, 1, &info, nullptr, &pipelines[pass]));
  };
  compile(Shadow, Shader(device, shadow));
  const bool floatTransport = precision != rgba;
  compile(Direct, floatTransport ? Shader(device, direct16) : Shader(device, direct));
  compile(Bounce, floatTransport ? Shader(device, bounce16) : Shader(device, bounce));
  compile(Final, floatTransport ? Shader(device, finalColor16) : Shader(device, finalColor));
  compile(Present, Shader(device, present));
}

void RoomPipelines::bind(VkBuffer uniforms, const std::array<Target, TextureCount> &targets) {
  constexpr uint32_t count = PassCount + 3;
  VkDescriptorPoolSize sizes[] = {
    {VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER, count}, {VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER, 8 * count}
  };
  VkDescriptorPoolCreateInfo info{VK_STRUCTURE_TYPE_DESCRIPTOR_POOL_CREATE_INFO};
  info.maxSets = count;
  info.poolSizeCount = 2;
  info.pPoolSizes = sizes;
  check(vkCreateDescriptorPool(device, &info, nullptr, &pool));
  VkDescriptorBufferInfo buffer{uniforms, 0, uniformBytes};
  auto bindSet = [&](VkDescriptorSet &set, uint32_t pass, Texture extra) {
    VkDescriptorSetAllocateInfo allocation{VK_STRUCTURE_TYPE_DESCRIPTOR_SET_ALLOCATE_INFO};
    allocation.descriptorPool = pool;
    allocation.descriptorSetCount = 1;
    allocation.pSetLayouts = &bindings;
    check(vkAllocateDescriptorSets(device, &allocation, &set));
    std::array<VkWriteDescriptorSet, 9> writes{};
    std::array<VkDescriptorImageInfo, 8> images{};
    for (uint32_t binding = 0; binding < writes.size(); ++binding) {
      auto &write = writes[binding];
      write.sType = VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET;
      write.dstSet = set;
      write.dstBinding = binding;
      write.descriptorCount = 1;
      if (binding == 0) {
        write.descriptorType = VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER;
        write.pBufferInfo = &buffer;
      } else {
        const uint32_t index = binding - 1;
        const uint32_t source = pass == Present || binding == 8 ? extra : index < Visibility + pass ? index : Art;
        auto &image = images[index];
        image = {sampler, targets[source].view, VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL};
        write.descriptorType = VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER;
        write.pImageInfo = &image;
      }
    }
    vkUpdateDescriptorSets(device, writes.size(), writes.data(), 0, nullptr);
  };
  for (uint32_t pass = 0; pass < PassCount; ++pass) {
    bindSet(sets[pass], pass, pass == Present ? Composite : Art);
  }
  bindSet(fromComposite, Final, Composite);
  bindSet(fromHistory, Final, History);
  bindSet(presentHistory, Present, History);
}

void RoomPipelines::draw(VkCommandBuffer commands, Pass pass, VkFramebuffer framebuffer, VkExtent2D size,
                         VkDescriptorSet bindingsOverride) const {
  VkRenderPassBeginInfo begin{VK_STRUCTURE_TYPE_RENDER_PASS_BEGIN_INFO};
  begin.renderPass = pass == Present ? screen : offscreen;
  begin.framebuffer = framebuffer;
  begin.renderArea.extent = size;
  vkCmdBeginRenderPass(commands, &begin, VK_SUBPASS_CONTENTS_INLINE);
  vkCmdBindPipeline(commands, VK_PIPELINE_BIND_POINT_GRAPHICS, pipelines[pass]);
  const auto set = bindingsOverride ? bindingsOverride : sets[pass];
  vkCmdBindDescriptorSets(commands, VK_PIPELINE_BIND_POINT_GRAPHICS, layout, 0, 1, &set, 0, nullptr);
  VkViewport viewport{0, 0, float(size.width), float(size.height), 0, 1};
  vkCmdSetViewport(commands, 0, 1, &viewport);
  vkCmdSetScissor(commands, 0, 1, &begin.renderArea);
  vkCmdDraw(commands, 3, 1, 0, 0);
  vkCmdEndRenderPass(commands);
}

RoomPipelines::~RoomPipelines() {
  if (!device) return;
  vkDestroyDescriptorPool(device, pool, nullptr);
  for (auto pipeline : pipelines) vkDestroyPipeline(device, pipeline, nullptr);
  vkDestroyPipelineLayout(device, layout, nullptr);
  vkDestroyDescriptorSetLayout(device, bindings, nullptr);
  vkDestroySampler(device, sampler, nullptr);
  vkDestroyRenderPass(device, offscreen, nullptr);
  vkDestroyRenderPass(device, screen, nullptr);
}

}
