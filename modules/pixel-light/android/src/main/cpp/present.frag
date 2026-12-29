#version 450
layout(location = 0) in vec2 uv;
layout(location = 0) out vec4 color;
layout(std140, binding = 0) uniform Light {
  layout(offset = 64) uvec4 flags;
} light;
layout(binding = 1) uniform sampler2D room;

void main() {
  ivec2 extent = textureSize(room, 0) / (light.flags.x == 2u ? 1 : 2);
  color = texelFetch(room, min(ivec2(uv * vec2(extent)), extent - 1), 0);
}
