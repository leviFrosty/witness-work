export const materials = `
  vec3 roomNormal(ivec2 pixel, int tag) {
    vec3 front = vec3(0., 0., 1.);
    if (!inside(pixel)) return front;
    int layer = layerAt(pixel);
    int material = tag & 7;
    bool horizontal = layer >= 144 || (layer == 0 && pixel.y >= 62);
    vec2 slope = horizontal ? vec2(0., -.78) : vec2(0.);
    if (material == Backdrop) return normalize(vec3(slope, 1.));
    if ((byteValue(opticalAt(pixel).a) & 7) == EyeGlint) return front;
    bool plush = material == Fur || material == Soft || material == Hat;
    int reach = plush ? 1 + int(light.flags.x) : 1;
    for (int side = 0; side < 4; ++side) {
      ivec2 offset = faces[side];
      for (int stride = 1; stride <= reach; ++stride) {
        ivec2 tap = pixel + offset * stride;
        if (!inside(tap)) break;
        bool seam = opticalTag(opticalAt(tap)) != tag;
        int support = layerAt(tap);
        if (!seam && support == layer) {
          if (stride == 1 && enabled(32u)) {
            float rise = float(byteValue(texelFetch(relief, pixel, 0).r) & 15) - float(byteValue(texelFetch(relief, tap, 0).r) & 15);
            slope += vec2(offset) * clamp(.056 * rise, -.18, .18);
          }
          continue;
        }
        float rise = seam ? 1. : min(1., abs(casterDepth(layer) - casterDepth(support)) * .21);
        slope += vec2(offset) * rise * (plush ? .72 : .56) / float(stride);
        break;
      }
    }
    return normalize(vec3(slope, 1.));
  }

  vec3 transmittedLight(ivec2 pixel, int tag, vec2 toward, vec3 normal, vec3 incident) {
    float extent = max(abs(toward.x), abs(toward.y));
    if (extent < .5 || !any(greaterThan(incident, vec3(0.)))) return vec3(0.);
    vec2 stepRay = toward / extent;
    float path = length(stepRay);
    for (int stride = 1; stride <= 2 + int(light.flags.x); ++stride) {
      ivec2 tap = pixel + ivec2(floor(stepRay * float(stride) + .5));
      if (!inside(tap)) break;
      int neighbor = opticalTag(opticalAt(tap));
      if (neighbor == tag) continue;
      int other = neighbor & 7;
      if (other != Backdrop && other != Glass && other != PrimaryLamp) break;
      float thickness = (float(stride) - .5) * path;
      float wrap = clamp(.68 + dot(normal.xy, stepRay / path), 0., 1.);
      return incident * wrap * exp2(-thickness * vec3(.72, 1.04, 1.46));
    }
    return vec3(0.);
  }

  float specularLobe(vec3 normal, vec2 toward, float roughness) {
    vec3 incoming = normalize(vec3(toward, 5.));
    vec3 halfway = normalize(incoming + vec3(0., 0., 1.));
    float alignment = clamp(dot(normal, halfway), 0., 1.);
    float width = .016 + .29 * roughness * roughness;
    return max(0., dot(normal, incoming)) * exp2((alignment - 1.) / width);
  }

  vec3 opticalSource(ivec2 pixel, vec4 optical, vec3 sky, vec3 lamp) {
    int material = byteValue(optical.a) & 7;
    if (material == EyeGlint) return vec3(0.);
    if (material == Glass && layerAt(pixel) == 2) {
      return sky * (.18 + .82 * toLinear(texelFetch(art, pixel, 0).rgb));
    }
    float energy = max(optical.r, max(optical.g, optical.b));
    if (energy == 0.) return vec3(0.);
    if (material == PrimaryLamp) return lamp * energy;
    return enabled(256u) ? energy * toLinear(optical.rgb / energy) : vec3(0.);
  }

  vec3 reflectedScene(vec2 projected, vec3 sky, vec3 lamp, vec3 decor) {
    ivec2 tap = ivec2(floor(projected));
    if (!inside(tap)) return vec3(0.);
    vec4 optical = opticalAt(tap);
    int material = byteValue(optical.a) & 7;
    vec3 emission = opticalSource(tap, optical, sky, lamp);
    if (material == EyeGlint || material == Glass) return emission;
    vec3 pigment = toLinear(texelFetch(art, tap, 0).rgb);
    vec3 illumination = .34 * sky + lamp * lampField(projected) + .45 * decor;
    return emission + pigment * illumination;
  }

  vec3 surfaceReflection(vec2 point, int layer, vec3 normal, vec3 sky, vec3 lamp,
                         vec3 decor, Air air) {
    float grazing = 1. - normal.z;
    if (layer == 0 && point.y >= 62.) {
      float ripple = airNoise(vec2(.26 * point.x, point.y + .78 * air.clock));
      float wave = sin(2.4 * point.y + air.clock + .22 * point.x);
      vec2 distortion = vec2(1.8 * wave + 4. * (ripple - .5), 1.6 * (ripple - .5));
      vec2 farImage = vec2(point.x, 105. - point.y) + distortion;
      vec2 nearImage = vec2(point.x, 158. - point.y) + .63 * distortion;
      vec3 reflected = reflectedScene(farImage, sky, lamp, decor);
      reflected += .68 * reflectedScene(nearImage, sky, lamp, decor);
      float lateral = farImage.x - light.lamp.x;
      float trail = smoothstep(-3., 2., point.y - light.lamp.y - light.tuning.y);
      reflected += lamp * trail * exp2(-.047 * lateral * lateral) + .39 * decor;
      return (.07 + .19 * grazing) * (.42 + .86 * ripple) * reflected;
    }
    bool pane = layer == 2;
    vec2 image = pane ? vec2(90., 60.) + (point - vec2(37., 27.)) * vec2(-2.6, 1.6)
                      : point + vec2(-26., 36.) + 32. * normal.xy;
    vec3 reflected = reflectedScene(image, sky, lamp, decor);
    return (.025 + .31 * grazing) * (reflected + .48 * lamp + .26 * decor);
  }

  vec3 materialLight(vec2 point, int layer, int tag, vec3 normal, vec3 albedo,
                     vec3 sky, vec3 lamp, vec3 decor, Air air) {
    int material = tag & 7;
    ivec2 pixel = ivec2(floor(point));
    if (material == Backdrop || !inside(pixel)) return vec3(0.);
    vec4 optical = opticalAt(pixel);
    if ((byteValue(optical.a) & 7) == EyeGlint ||
        (material == PrimaryLamp && any(greaterThan(optical.rgb, vec3(0.))))) return vec3(0.);
    if (!enabled(256u)) decor = vec3(0.);
    vec2 windowRay = vec2(37., 27.) - point;
    vec2 lampRay = light.lamp.xy - point;
    vec3 response = vec3(0.);
    if (material == Fur || material == Soft || material == Hat) {
      if (!enabled(128u)) return response;
      vec3 scatter = transmittedLight(pixel, tag, windowRay, normal, sky);
      scatter += transmittedLight(pixel, tag, lampRay, normal, lamp);
      scatter += decor * length(normal.xy);
      float transmission = material == Fur ? .105 : material == Soft ? .046 : .026;
      return transmission * scatter * (.24 + .76 * sqrt(albedo));
    }
    if (!enabled(2048u)) return response;
    bool glass = material == Glass;
    bool sill = layer == 134 && point.y >= 44. && point.y < 47. && point.x >= 12. && point.x < 62.;
    float roughness = glass ? .16 : material == PrimaryLamp ? .29 : .58;
    if (sill) roughness = mix(roughness, .23, air.wet);
    float shine = (1. - roughness) * (.044 + .18 * (1. - normal.z));
    vec3 highlight = sky * specularLobe(normal, windowRay, roughness + .15);
    if (material != PrimaryLamp) highlight += lamp * specularLobe(normal, lampRay, roughness);
    response = shine * (highlight + decor * (1. - normal.z));
    if (glass) response += surfaceReflection(point, layer, normal, sky, lamp, decor, air);
    if (sill && air.wet > 0.) {
      float streak = airNoise(vec2(.32 * point.x, point.y + .52 * air.clock));
      vec3 image = reflectedScene(vec2(point.x, 87. - point.y), sky, lamp, decor);
      response += air.wet * (.024 + .053 * streak) * (47. - point.y) * image;
    }
    return response;
  }

  vec3 emissionBloom(vec2 point, vec3 sky, vec3 lamp) {
    ivec2 pixel = ivec2(floor(point));
    if (!enabled(16u) || !inside(pixel) || (byteValue(opticalAt(pixel).a) & 7) == EyeGlint) return vec3(0.);
    int radius = light.flags.x == 2u ? 2 : 1;
    vec3 core = vec3(0.), veil = vec3(0.);
    vec2 weights = vec2(0.);
    for (int row = -radius; row <= radius; ++row) {
      for (int col = -radius; col <= radius; ++col) {
        ivec2 tap = pixel + ivec2(col, row);
        if (!inside(tap)) continue;
        vec2 delta = vec2(tap) + .5 - point;
        float squared = dot(delta, delta);
        vec2 weight = exp2(-squared * vec2(1.82, .36));
        vec3 source = opticalSource(tap, opticalAt(tap), sky, lamp);
        core += source * weight.x;
        veil += source * weight.y;
        weights += weight;
      }
    }
    return .093 * core / weights.x + .125 * veil / weights.y;
  }
`
