export const packing = `
  const float lampRange = 1.5;
  #ifdef ROOM_FLOAT_TRANSPORT
  const int colorBits = 7, splitBits = 4;
  const float transportScale = 2048.;
  #else
  const int colorBits = 5, splitBits = 3;
  const float transportScale = 255.;
  #endif
  const int colorMask = (1 << colorBits) - 1, splitMask = (1 << splitBits) - 1;
  const vec3 transportLevels = vec3(colorMask, (1 << (2 * splitBits)) - 1, colorMask);

  vec2 encodeRadiance(vec3 color) {
    ivec3 rgb = ivec3(round(pow(clamp(color, 0., 1.), vec3(1. / 3.)) * transportLevels));
    return vec2((rgb.r << splitBits) | (rgb.g >> splitBits),
                ((rgb.g & splitMask) << colorBits) | rgb.b) / transportScale;
  }

  vec3 decodeRadiance(vec2 channels) {
    ivec2 words = ivec2(round(channels * transportScale));
    vec3 rgb = vec3(words.x >> splitBits, ((words.x & splitMask) << splitBits) | (words.y >> colorBits),
                    words.y & colorMask) / transportLevels;
    return rgb * rgb * rgb;
  }

  vec3 reflectance(ivec2 pixel) {
    return toLinear(texelFetch(art, pixel, 0).rgb);
  }

  int emissionLayer(int layer, int kind) {
    return layer == 0 && (kind == Fur || kind == Hat) ? 1 : layer;
  }
`

const rays = `
  vec2 rayDirection(int index, int count) {
    float angle = 6.2831853 * float(index) / float(count);
    vec2 direction = vec2(cos(angle), sin(angle));
    return direction / max(abs(direction.x), abs(direction.y));
  }

  vec2 rayStart(ivec2 pixel, vec2 direction) {
    float major = abs(direction.x) >= abs(direction.y) ? float(pixel.x) : float(pixel.y);
    vec2 offset = direction * (abs(direction.x) >= abs(direction.y) ? sign(direction.x) : sign(direction.y));
    return vec2(pixel) + fract(offset * major + .5);
  }
`

export const direct = `${rays}
  float fromWindow(vec2 point) {
    vec2 slope = vec2(light.sky.y, 1.) / max(1., abs(light.sky.y));
    vec2 position = point;
    for (int index = 1; index < 180; ++index) {
      position -= slope;
      if (position.x < 0. || position.x >= 180. || position.y < 0.) break;
      int layer = layerAt(ivec2(position));
      if (layer == 2) return exp2(-distance(point, position) / 85.);
      if (layer != 0) break;
    }
    return 0.;
  }

  float fromLamp(vec2 point) {
    float energy = lampField(point);
    if (energy <= 0.) return 0.;
    vec2 delta = light.lamp.xy - point;
    float steps = max(abs(delta.x), abs(delta.y));
    vec2 slope = delta / max(1., steps);
    for (int index = 1; index < 180; ++index) {
      if (float(index) >= steps) break;
      ivec2 tap = ivec2(floor(point + float(index) * slope));
      if (!inside(tap)) break;
      int layer = layerAt(tap);
      if (layer != 0 && layer != 3) return 0.;
    }
    return energy;
  }

  bool opaque(int layer) { return layer != 0 && layer != 2; }

  bool blocksEmission(ivec2 pixel) {
    return opaque(emissionLayer(layerAt(pixel), opticalMaterial(opticalAt(pixel))));
  }

  vec3 emittedLight(ivec2 pixel, int receiver) {
    int count = light.flags.x == 2u ? 32 : 16;
    vec3 sum = vec3(0.);
    receiver = emissionLayer(receiver, opticalMaterial(opticalAt(pixel)));
    for (int angle = 0; angle < count; ++angle) {
      vec2 direction = rayDirection(angle, count);
      vec2 position = rayStart(pixel, direction);
      ivec2 last = pixel;
      float transmission = exp2(-length(direction) / 14.);
      float weight = transmission;
      vec3 incoming = vec3(0.);
      bool rim = opaque(receiver);
      for (int index = 1; index <= 56; ++index) {
        position += direction;
        ivec2 tap = ivec2(floor(position));
        if (!inside(tap)) break;
        vec4 optical = opticalAt(tap);
        int kind = opticalMaterial(optical);
        int layer = emissionLayer(layerAt(tap), kind);
        bool interior = rim && receiver == layer;
        if (!interior && all(notEqual(last, tap)) && blocksEmission(ivec2(last.x, tap.y))
            && blocksEmission(ivec2(tap.x, last.y))) break;
        float peak = max(optical.r, max(optical.g, optical.b));
        if (peak > 0. && kind != PrimaryLamp && layer != 3) {
          incoming += weight * peak * toLinear(optical.rgb / peak);
          weight *= 1. - peak;
        }
        if (opaque(layer) && !interior) break;
        rim = interior;
        weight *= rim ? .62 : transmission;
        if (weight < .001) break;
        last = tap;
      }
      sum += incoming;
    }
    return sum / float(count);
  }

  void main() {
    result = vec4(0.);
    if (!indirect()) return;
    ivec2 pixel = ivec2(uv * vec2(size));
    int layer = layerAt(pixel);
    vec2 point = vec2(pixel) + .5;
    vec2 energy = vec2(0.);
    if (layer != 2) {
      energy.x = fromWindow(point);
      if (light.lamp.z > 0. && layer != 3) energy.y = fromLamp(point) / lampRange;
      if (enabled(1u) && layer != 3) energy *= 1. - texelFetch(shadows, pixel, 0).rg;
    }
    result = vec4(sqrt(energy), enabled(256u) ? encodeRadiance(emittedLight(pixel, layer)) : vec2(0.));
  }
`

export const bounce = `${rays}
  void main() {
    result = vec4(0.);
    if (!indirect()) return;
    ivec2 pixel = ivec2(uv * vec2(size));
    int receiver = layerAt(pixel);
    if (receiver == 2) return;
    int count = light.flags.x == 2u ? 16 : 8;
    vec3 sky = vec3(0.), lamp = vec3(0.);
    for (int angle = 0; angle < count; ++angle) {
      vec2 direction = rayDirection(angle, count);
      vec2 position = rayStart(pixel, direction);
      float transmission = exp2(-length(direction) / 10.);
      float weight = 1.;
      ivec2 last = pixel;
      for (int index = 1; index <= 56; ++index) {
        position += direction;
        ivec2 tap = ivec2(floor(position));
        if (!inside(tap)) break;
        int layer = layerAt(tap);
        if (layer == 2 || (layer != 0 && index == 1 && layer == receiver)) break;
        if (all(notEqual(last, tap)) && layerAt(ivec2(last.x, tap.y)) != 0 && layerAt(ivec2(tap.x, last.y)) != 0) break;
        vec2 energy = texelFetch(directMap, tap, 0).rg;
        energy *= energy;
        if (any(greaterThan(energy, vec2(0.)))) {
          if (layer != 0) {
            float tangent = texelFetch(shadows, tap, 0).a;
            vec2 outgoing = -direction * vec2(tangent < .75, tangent > .25);
            if (dot(outgoing, vec2(light.sky.y, 1.)) > 0.) energy.x = 0.;
            if (dot(outgoing, vec2(tap) + .5 - light.lamp.xy) > 0.) energy.y = 0.;
          }
          vec3 reflected = reflectance(tap) * weight * (layer == 0 ? 1. - transmission : 1.);
          sky += reflected * energy.x;
          lamp += reflected * energy.y;
        }
        if (layer != 0) break;
        weight *= transmission;
        last = tap;
      }
    }
    result = vec4(encodeRadiance(sky / float(count)), encodeRadiance(lamp / float(count)));
  }
`

export const gather = `
  vec3 emittedAt(ivec2 pixel) {
    if (!indirect() || !enabled(256u)) return vec3(0.);
    return decodeRadiance(texelFetch(directMap, pixel, 0).ba);
  }

  vec3 diffuseAt(ivec2 pixel, vec3 sky, vec3 lamp) {
    vec4 response = texelFetch(bounceMap, pixel, 0);
    return sky * decodeRadiance(response.rg) + lamp * lampRange * decodeRadiance(response.ba);
  }

  void gatherLight(ivec2 pixel, int layer, vec3 sky, vec3 lamp, out vec3 diffuse, out vec3 emitted) {
    diffuse = vec3(0.);
    emitted = vec3(0.);
    if (!indirect() || layer == 2) return;
    diffuse = diffuseAt(pixel, sky, lamp);
    emitted = emittedAt(pixel);
    bool high = light.flags.x == 2u;
    bool decor = enabled(256u);
    if (!high && !decor) return;
    vec3 reflected = vec3(0.), glow = vec3(0.);
    for (int angle = 0; angle < 8; ++angle) {
      ivec2 direction = faces[angle & 3];
      if (angle >= 4) direction += faces[(angle + 1) & 3];
      float transmission = angle < 4 ? exp2(-1. / 7.) : exp2(-sqrt(2.) / 7.);
      float scatter = 1. - pow(transmission, 4.);
      float weight = 1.;
      ivec2 last = pixel;
      bool gatherDecor = decor;
      for (int stride = 1; stride <= 12; ++stride) {
        ivec2 tap = last + direction;
        if (!inside(tap)) break;
        if (angle >= 4 && layerAt(ivec2(last.x, tap.y)) != 0 && layerAt(ivec2(tap.x, last.y)) != 0) break;
        int neighbor = layerAt(tap);
        if (neighbor == 2) break;
        if (gatherDecor && emissionLayer(neighbor, opticalMaterial(opticalAt(tap))) != 0) {
          if (stride > 1 || layer == 0) {
            glow += weight * reflectance(tap) * min(emittedAt(last), 2. * emittedAt(tap));
          }
          gatherDecor = false;
          if (!high) break;
        }
        if (neighbor != 0) {
          if (stride == 1 && layer != 0) break;
          if (high) reflected += weight * reflectance(tap) * min(diffuseAt(last, sky, lamp), 2. * diffuseAt(tap, sky, lamp));
          break;
        }
        if (stride % 4 == 2) {
          vec3 albedo = reflectance(tap) * weight * scatter;
          if (high) reflected += albedo * diffuseAt(tap, sky, lamp);
          if (gatherDecor) glow += albedo * emittedAt(tap);
        }
        weight *= transmission;
        last = tap;
      }
    }
    diffuse += (.45 / 8.) * reflected;
    emitted += glow / 8.;
  }
`
