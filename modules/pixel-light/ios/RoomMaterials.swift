extension RoomShader {
  static let materials = """

  bool materialInside(int2 pixel, texture2d<float, access::read> optics) {
    return all(uint2(pixel) < uint2(optics.get_width(), optics.get_height()));
  }

  float3 roomNormal(uint2 pixel, uint tag, constant Light& light,
                    texture2d<uint, access::read> surface, texture2d<uint, access::read> relief,
                    texture2d<float, access::read> optics) {
    float3 front = float3(0., 0., 1.);
    if (!materialInside(int2(pixel), optics)) return front;
    uint layer = surface.read(pixel).r;
    uint material = tag & 7u;
    bool horizontal = layer >= 144 || (layer == 0 && pixel.y >= \(RoomUniforms.floorTop));
    float2 slope = horizontal ? float2(0., -.78) : float2(0.);
    if (material == Backdrop) return normalize(float3(slope, 1.));
    if ((rawOpticalTag(optics.read(pixel)) & 7u) == EyeGlint) return front;
    bool plush = material == Fur || material == Soft || material == Hat;
    int reach = plush ? 1 + int(light.flags.x) : 1;
    const int2 offsets[] = {{1,0}, {0,1}, {-1,0}, {0,-1}};
    for (int side = 0; side < 4; ++side) {
      int2 offset = offsets[side];
      for (int stride = 1; stride <= reach; ++stride) {
        int2 tap = int2(pixel) + offset * stride;
        if (!materialInside(tap, optics)) break;
        bool seam = opticalTag(optics.read(uint2(tap))) != tag;
        uint support = surface.read(uint2(tap)).r;
        if (!seam && support == layer) {
          if (stride == 1 && (light.flags.y & 32u)) {
            float rise = float(relief.read(pixel).r & 15u) - float(relief.read(uint2(tap)).r & 15u);
            slope += float2(offset) * clamp(.056 * rise, -.18, .18);
          }
          continue;
        }
        float rise = seam ? 1. : min(1., abs(casterDepth(layer) - casterDepth(support)) * .21);
        slope += float2(offset) * rise * (plush ? .72 : .56) / float(stride);
        break;
      }
    }
    return normalize(float3(slope, 1.));
  }

  float3 transmittedLight(int2 pixel, uint tag, float2 toward, float3 normal, float3 incident,
                          constant Light& light, texture2d<float, access::read> optics) {
    float extent = max(abs(toward.x), abs(toward.y));
    if (extent < .5 || !any(incident > 0.)) return 0.;
    float2 stepRay = toward / extent;
    float path = length(stepRay);
    for (int stride = 1; stride <= 2 + int(light.flags.x); ++stride) {
      int2 tap = pixel + int2(floor(stepRay * float(stride) + .5));
      if (!materialInside(tap, optics)) break;
      uint neighbor = opticalTag(optics.read(uint2(tap)));
      if (neighbor == tag) continue;
      uint other = neighbor & 7u;
      if (other != Backdrop && other != Glass && other != PrimaryLamp) break;
      float thickness = (float(stride) - .5) * path;
      float wrap = clamp(.68 + dot(normal.xy, stepRay / path), 0., 1.);
      return incident * wrap * exp2(-thickness * float3(.72, 1.04, 1.46));
    }
    return 0.;
  }

  float specularLobe(float3 normal, float2 toward, float roughness) {
    float3 incoming = normalize(float3(toward, 5.));
    float3 halfway = normalize(incoming + float3(0., 0., 1.));
    float alignment = clamp(dot(normal, halfway), 0., 1.);
    float width = .016 + .29 * roughness * roughness;
    return max(0., dot(normal, incoming)) * exp2((alignment - 1.) / width);
  }

  float3 opticalSource(uint2 pixel, float4 optical, float3 sky, float3 lamp, constant Light& light,
                       texture2d<uint, access::read> surface, texture2d<float, access::read> art) {
    uint material = rawOpticalTag(optical) & 7u;
    if (material == EyeGlint) return 0.;
    if (material == Glass && surface.read(pixel).r == 2) {
      return sky * (.18 + .82 * toLinear(art.read(pixel).rgb));
    }
    float energy = max(optical.r, max(optical.g, optical.b));
    if (energy == 0.) return 0.;
    if (material == PrimaryLamp) return lamp * energy;
    return (light.flags.y & 256) ? energy * toLinear(optical.rgb / energy) : float3(0.);
  }

  float3 reflectedScene(float2 projected, float3 sky, float3 lamp, float3 decor, constant Light& light,
                        texture2d<uint, access::read> surface, texture2d<float, access::read> art,
                        texture2d<float, access::read> optics) {
    int2 tap = int2(floor(projected));
    if (!materialInside(tap, optics)) return 0.;
    float4 optical = optics.read(uint2(tap));
    uint material = rawOpticalTag(optical) & 7u;
    float3 emission = opticalSource(uint2(tap), optical, sky, lamp, light, surface, art);
    if (material == EyeGlint || material == Glass) return emission;
    float3 pigment = toLinear(art.read(uint2(tap)).rgb);
    float3 illumination = .34 * sky + lamp * lampField(projected, light) + .45 * decor;
    return emission + pigment * illumination;
  }

  float3 surfaceReflection(float2 point, uint layer, float3 normal, float3 sky, float3 lamp,
                           float3 decor, Air air, constant Light& light,
                           texture2d<uint, access::read> surface, texture2d<float, access::read> art,
                           texture2d<float, access::read> optics) {
    float grazing = 1. - normal.z;
    if (layer == 0 && point.y >= \(RoomUniforms.floorTop).) {
      float ripple = airNoise(float2(.26 * point.x, point.y + .78 * air.clock));
      float wave = sin(2.4 * point.y + air.clock + .22 * point.x);
      float2 distortion = float2(1.8 * wave + 4. * (ripple - .5), 1.6 * (ripple - .5));
      float2 farImage = float2(point.x, 105. - point.y) + distortion;
      float2 nearImage = float2(point.x, 158. - point.y) + .63 * distortion;
      float3 reflected = reflectedScene(farImage, sky, lamp, decor, light, surface, art, optics);
      reflected += .68 * reflectedScene(nearImage, sky, lamp, decor, light, surface, art, optics);
      float lateral = farImage.x - light.lamp.x;
      float trail = smoothstep(-3., 2., point.y - light.lamp.y - light.tuning.y);
      reflected += lamp * trail * exp2(-.047 * lateral * lateral) + .39 * decor;
      return (.07 + .19 * grazing) * (.42 + .86 * ripple) * reflected;
    }
    bool pane = layer == 2;
    float2 image = pane ? float2(90., 60.) + (point - float2(37., 27.)) * float2(-2.6, 1.6)
                        : point + float2(-26., 36.) + 32. * normal.xy;
    float3 reflected = reflectedScene(image, sky, lamp, decor, light, surface, art, optics);
    return (.025 + .31 * grazing) * (reflected + .48 * lamp + .26 * decor);
  }

  float3 materialLight(float2 point, uint layer, uint tag, float3 normal, float3 albedo,
                       float3 sky, float3 lamp, float3 decor, Air air, constant Light& light,
                       texture2d<uint, access::read> surface, texture2d<float, access::read> art,
                       texture2d<float, access::read> optics) {
    uint material = tag & 7u;
    int2 pixel = int2(floor(point));
    if (material == Backdrop || !materialInside(pixel, optics)) return 0.;
    float4 optical = optics.read(uint2(pixel));
    if ((rawOpticalTag(optical) & 7u) == EyeGlint ||
        (material == PrimaryLamp && any(optical.rgb > 0.))) return 0.;
    if (!(light.flags.y & 256)) decor = 0.;
    float2 windowRay = float2(37., 27.) - point;
    float2 lampRay = light.lamp.xy - point;
    float3 response = float3(0.);
    if (material == Fur || material == Soft || material == Hat) {
      if (!(light.flags.y & 128)) return response;
      float3 scatter = transmittedLight(pixel, tag, windowRay, normal, sky, light, optics);
      scatter += transmittedLight(pixel, tag, lampRay, normal, lamp, light, optics);
      scatter += decor * length(normal.xy);
      float transmission = material == Fur ? .105 : material == Soft ? .046 : .026;
      return transmission * scatter * (.24 + .76 * sqrt(albedo));
    }
    if (!(light.flags.y & 2048)) return response;
    bool glass = material == Glass;
    bool sill = layer == 134 && point.y >= 44. && point.y < 47. && point.x >= 12. && point.x < 62.;
    float roughness = glass ? .16 : material == PrimaryLamp ? .29 : .58;
    if (sill) roughness = mix(roughness, .23, air.wet);
    float shine = (1. - roughness) * (.044 + .18 * (1. - normal.z));
    float3 highlight = sky * specularLobe(normal, windowRay, roughness + .15);
    if (material != PrimaryLamp) highlight += lamp * specularLobe(normal, lampRay, roughness);
    response = shine * (highlight + decor * (1. - normal.z));
    if (glass) response += surfaceReflection(point, layer, normal, sky, lamp, decor, air, light, surface, art, optics);
    if (sill && air.wet > 0.) {
      float streak = airNoise(float2(.32 * point.x, point.y + .52 * air.clock));
      float3 image = reflectedScene(float2(point.x, 87. - point.y), sky, lamp, decor, light, surface, art, optics);
      response += air.wet * (.024 + .053 * streak) * (47. - point.y) * image;
    }
    return response;
  }

  float3 emissionBloom(float2 point, float3 sky, float3 lamp, constant Light& light,
                       texture2d<uint, access::read> surface, texture2d<float, access::read> art,
                       texture2d<float, access::read> optics) {
    int2 pixel = int2(floor(point));
    if (!(light.flags.y & 16) || !materialInside(pixel, optics) ||
        (rawOpticalTag(optics.read(uint2(pixel))) & 7u) == EyeGlint) return 0.;
    int radius = light.flags.x == 2u ? 2 : 1;
    float3 core = float3(0.), veil = float3(0.);
    float2 weights = float2(0.);
    for (int row = -radius; row <= radius; ++row) {
      for (int col = -radius; col <= radius; ++col) {
        int2 tap = pixel + int2(col, row);
        if (!materialInside(tap, optics)) continue;
        float2 delta = float2(tap) + .5 - point;
        float squared = dot(delta, delta);
        float2 weight = exp2(-squared * float2(1.82, .36));
        float3 source = opticalSource(uint2(tap), optics.read(uint2(tap)), sky, lamp, light, surface, art);
        core += source * weight.x;
        veil += source * weight.y;
        weights += weight;
      }
    }
    return .093 * core / weights.x + .125 * veil / weights.y;
  }
  """
}
