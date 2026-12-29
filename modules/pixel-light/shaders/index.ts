import { atmosphere, weather } from './atmosphere.mjs'
import { composite } from './composite.mjs'
import { materials } from './materials.mjs'
import { occlusion } from './occlusion.mjs'
import { temporal } from './temporal.mjs'
import { bounce, direct, gather, packing } from './transport.mjs'

const textures = [
  'art',
  'surface',
  'relief',
  'optics',
  'shadows',
  'directMap',
  'bounceMap',
  'historyMap',
]

const room = `
  const ivec2 size = ivec2(180, 100);
  const int Backdrop = 0, Fur = 1, Soft = 2, Hard = 3, PrimaryLamp = 4, Glass = 5, Hat = 6, EyeGlint = 7;
  const ivec2 faces[4] = ivec2[4](ivec2(1,0), ivec2(0,1), ivec2(-1,0), ivec2(0,-1));

  bool enabled(uint mask) { return (light.flags.y & mask) != 0u; }
  vec3 toLinear(vec3 color) {
    return mix(pow((color + .055) / 1.055, vec3(2.4)), color / 12.92, lessThanEqual(color, vec3(.04045)));
  }
  float lampField(vec2 point) {
    vec2 delta = point - light.lamp.xy;
    float radius = max(.5, light.rearWall.y);
    float distance2 = dot(delta, delta);
    float axis = light.rearWall.z < 0. ? abs(delta.x) : delta.y;
    float cone = smoothstep(.52, .96, axis * inversesqrt(distance2 + radius * radius));
    float profile = mix(1., .23 + 1.22 * cone, abs(light.rearWall.z) * smoothstep(0., radius * 2., sqrt(distance2)));
    float reach = 16. + radius;
    return profile / (1. + distance2 / (reach * reach));
  }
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

export function roomShaders(vulkan: boolean, floatTransport = false) {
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
      ${floatTransport ? '#define ROOM_FLOAT_TRANSPORT 1' : ''}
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
      vec2 point = coord * vec2(146, 90) + light.tuning.zw;
      result = accumulate(lightRoom(ivec2(point), point));
    }
  `
  return {
    vertex,
    shadow: fragment(4, occlusion),
    direct: fragment(5, packing, direct),
    bounce: fragment(6, packing, bounce),
    final: fragment(
      8,
      packing,
      gather,
      weather,
      atmosphere,
      materials,
      composite,
      temporal,
      crop
    ),
  }
}
