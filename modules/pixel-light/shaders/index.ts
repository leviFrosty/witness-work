import { atmosphere, weather } from './atmosphere.mjs'
import { composite } from './composite.mjs'
import { occlusion } from './occlusion.mjs'
import { bounce, direct, gather, packing } from './transport.mjs'

const textures = [
  'art',
  'surface',
  'relief',
  'optics',
  'shadows',
  'directMap',
  'bounceMap',
]

const room = `
  const ivec2 size = ivec2(180, 100);
  const int Backdrop = 0, Fur = 1, Soft = 2, Hard = 3, PrimaryLamp = 4, Glass = 5, Hat = 6, EyeGlint = 7;
  const ivec2 faces[4] = ivec2[4](ivec2(1,0), ivec2(0,1), ivec2(-1,0), ivec2(0,-1));

  bool enabled(uint mask) { return (light.flags.y & mask) != 0u; }
  bool indirect() { return light.flags.x > 0u && enabled(4u); }
  bool inside(ivec2 pixel) { return all(greaterThanEqual(pixel, ivec2(0))) && all(lessThan(pixel, size)); }
  int byteValue(float value) { return int(round(value * 255.)); }
  int layerAt(ivec2 pixel) { return byteValue(texelFetch(surface, pixel, 0).r); }
  vec4 opticalAt(ivec2 pixel) { return texelFetch(optics, pixel, 0); }
  int opticalTag(vec4 optical) {
    int tag = byteValue(optical.a);
    return (tag & 7) == EyeGlint ? (tag & ~7) | Fur : tag;
  }
  int opticalMaterial(vec4 optical) { return opticalTag(optical) & 7; }
  bool shadeableObject(int material) {
    return material == Fur || material == Soft || material == Hard || material == Hat || material == PrimaryLamp;
  }
  float casterDepth(int material) {
    if (material == 1) return 83.;
    if (material >= 144) return float(material) - 144.;
    return material >= 128 ? 128. - float(material) : float(material) - 4.;
  }
`

export function roomShaders(vulkan: boolean) {
  const header = vulkan
    ? '#version 450\n'
    : '#version 300 es\nprecision highp float;\nprecision highp int;\nprecision highp sampler2D;\n'
  const location = vulkan ? 'layout(location = 0) ' : ''
  const vertex = `${header}
    ${location}out vec2 uv;
    void main() {
      int index = ${vulkan ? 'gl_VertexIndex' : 'gl_VertexID'};
      uv = vec2((index << 1) & 2, index & 2);
      gl_Position = vec4(uv * 2. - 1., 0., 1.);
    }
  `
  function fragment(inputs: number, ...parts: string[]) {
    const samplers = textures.slice(0, inputs).map((name, index) => {
      const layout = vulkan ? `layout(binding = ${index + 1}) ` : ''
      return `${layout}uniform sampler2D ${name};`
    })
    return `${header}
      ${location}in vec2 uv;
      layout(location = 0) out vec4 result;
      layout(std140${vulkan ? ', binding = 0' : ''}) uniform Light {
        vec4 lamp;
        vec4 sky;
        vec4 weather;
        vec4 tuning;
        uvec4 flags;
        vec4 lampTint;
        vec4 rearWall;
        vec4 air;
        vec4 celestial;
      } light;
      ${samplers.join('\n')}
      ${room}
      ${parts.join('\n')}
    `
  }
  const crop = `
    void main() {
      vec2 coord = ${vulkan ? 'uv' : 'vec2(uv.x, 1. - uv.y)'};
      ivec2 pixel = min(ivec2(coord * vec2(146, 90)), ivec2(145, 89)) + ivec2(light.tuning.zw);
      result = lightRoom(pixel);
    }
  `
  return {
    vertex,
    shadow: fragment(4, occlusion),
    direct: fragment(5, packing, direct),
    bounce: fragment(6, packing, bounce),
    final: fragment(7, packing, gather, weather, atmosphere, composite, crop),
  }
}
