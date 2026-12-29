extension RoomShader {
  static let roomAtmosphere = """

  constant float backDepth = 46.;
  constant float frontDepth = 102.;

  float volumeDepth(uint layer, float row, constant Light& light) {
    if (layer == 0) return mix(backDepth, row, smoothstep(\(RoomUniforms.floorTop)., 78., row));
    if (layer == 3) return light.lamp.y + light.tuning.y;
    if (layer >= 144) return row;
    if (layer >= 128) return backDepth - casterDepth(layer);
    return max(backDepth, casterDepth(layer));
  }

  uint2 volumeLayers(float2 point, texture2d<uint, access::read> surface) {
    uint2 pixel = uint2(clamp(point, float2(0), float2(179, 99)));
    return surface.read(pixel).rg;
  }

  float volumeBlock(uint layer, float row, float depth, float width, bool local, constant Light& light) {
    if (layer == 0 || layer == 2 || (local && layer == 3)) return 0.;
    float offset = abs(volumeDepth(layer, row, light) - depth);
    return 1. - smoothstep(.45 * width, 1.3 * width, offset);
  }

  float volumeVisibility(float2 point, float depth, float2 source, float sourceDepth, int taps, bool local,
                         constant Light& light, texture2d<uint, access::read> surface) {
    float stride = 1. / float(taps);
    float width = 1.6 + .55 * abs(depth - sourceDepth) * stride;
    float loss = 0.;
    for (int index = 0; index < taps; ++index) {
      float fraction = (float(index) + .5) * stride;
      float2 hit = mix(point, source, fraction);
      float plane = mix(depth, sourceDepth, fraction);
      uint2 layers = volumeLayers(hit, surface);
      loss = max(loss, volumeBlock(layers.x, hit.y, plane, width, local, light));
      loss = max(loss, volumeBlock(layers.y, hit.y, plane, width, local, light));
      if (loss >= .99) break;
    }
    return 1. - .91 * loss;
  }

  float volumePane(float2 point, texture2d<uint, access::read> surface) {
    float2 offset = abs(point - float2(37, 27));
    float2 bars = smoothstep(1., 4., offset) * (1. - smoothstep(float2(17, 13), float2(21, 17), offset));
    uint2 layers = volumeLayers(point, surface);
    return layers.x == 2 || layers.y == 2 ? bars.x * bars.y : 0.;
  }

  float volumePhase(float cosine) {
    float lobe = 1. - .46 * cosine;
    return .7884 / (lobe * lobe);
  }

  float volumeDust(float2 point, float depth, float seed, Air air, constant Light& light) {
    float phase = air.clock * (.54 + .35 * depth) + seed;
    float2 drift = float2(air.wind * (1.8 + depth) + sin(phase + point.y * .11) * 1.66,
                      cos(phase * 1.24 + point.x * .12) * 1.32);
    drift += air.clock * float2(.41 + .31 * depth, -.83 - .68 * depth);
    float grain = particle(point - drift, 11. + 6. * depth, float2(.53 + .42 * depth), seed, light.tuning.x);
    return grain * (.65 + .35 * sin(phase * 2.7 + dot(point, float2(.26, .11))));
  }

  float4 roomVolume(float2 point, uint layer, float3 sky, float3 lamp, float3 decor, float2 contact, Air air,
                    constant Light& light, texture2d<uint, access::read> surface) {
    bool shaftsOn = (light.flags.y & 2) != 0;
    bool mistOn = (light.flags.y & 512) != 0;
    bool dustOn = (light.flags.y & 8) != 0 && air.moving && light.tuning.x > 0. && layer != 1 && layer != 3;
    if (!shaftsOn && !mistOn && !dustOn) return float4(0., 0., 0., 1.);
    int tier = int(light.flags.x);
    int slices = tier == 2 ? 8 : tier == 1 ? 5 : 3;
    int taps = 1 + 2 * tier;
    float span = (frontDepth - backDepth) / float(slices);
    float stop = volumeDepth(layer, point.y, light);
    float coverage = layer == 0 ? 1. : layer == 1 || layer == 3 ? .22 : .54;
    float2 slope = float2(light.sky.y, 1.);
    float enter = point.y - 44.;
    float leave = point.y - 10.;
    if (abs(slope.x) > .0001) {
      float2 edges = (point.x - float2(16, 58)) / slope.x;
      enter = max(enter, min(edges.x, edges.y));
      leave = min(leave, max(edges.x, edges.y));
    }
    float projection = 1.45;
    float skyPhase = volumePhase(rsqrt(1. + projection * projection * dot(slope, slope)));
    float3 skylight = sky * exp2(-.032 * distance(point, float2(37, 27)));
    float lampDepth = light.lamp.y + light.tuning.y;
    float lampWidth = 15. + max(0., light.sourceRadius);
    float beam = abs(light.beam);
    float2 lampDelta = point - light.lamp.xy;
    float lampRange2 = dot(lampDelta, lampDelta) + lampWidth * lampWidth;
    float3 lamplight = lamp * lampField(point, light);
    bool localOn = any(lamplight > .008) && (mistOn || dustOn || (shaftsOn && beam > 0.));
    float2 drift = float2(.73 * air.clock + 3.4 * air.wind, -.32 * air.clock);
    float2 field = (point - drift) * float2(.047, .081);
    float detail = tier == 0 ? .5 : airNoise(field * 2.45 + drift * .052);
    float extinction = coverage * (.112 + .145 * air.fog) / (frontDepth - backDepth);
    float through = 1.;
    float3 radiance = float3(0.);
    for (int index = 0; index < slices; ++index) {
      float front = frontDepth - float(index) * span;
      if (front <= stop) break;
      float back = max(stop, front - span);
      float depth = .5 * (front + back);
      float path = depth - stop;
      float2 visible = 1. - contact * exp2(-.094 * path);
      float density = tier == 0 ? 1. : .35 + .89 * airNoise(field + depth * float2(.041, -.027)) + .41 * detail;
      float transmission = exp2(-extinction * density * (front - back));
      float3 ambient = .29 * skylight * visible.x + 1.35 * decor * exp2(-.044 * path);
      float3 direct = float3(0.);
      float start = max(enter, (back - backDepth) * projection);
      float end = min(leave, (front - backDepth) * projection);
      if ((shaftsOn || dustOn) && end > start) {
        float travel = .5 * (start + end);
        float2 source = point - slope * travel;
        float2 spread = slope * (.25 * (end - start));
        float pane = tier == 0 ? volumePane(source, surface) : .5 * (volumePane(source - spread, surface) + volumePane(source + spread, surface));
        if (pane > 0.) {
          float shadow = volumeVisibility(point, backDepth + travel / projection, source, backDepth, taps, false, light, surface);
          float aperture = pane * (end - start) / ((front - back) * projection);
          float shaft = airNoise(float2(.19 * (point.x - slope.x * point.y), .032 * air.clock));
          direct = sky * ((4.5 + 5.5 * shaft) * skyPhase * aperture * visible.x * shadow * exp2(-.011 * travel));
        }
      }
      if (localOn) {
        float offset = depth - lampDepth;
        float falloff = lampWidth * lampWidth / (lampWidth * lampWidth + offset * offset);
        float phase = volumePhase(offset * rsqrt(lampRange2 + offset * offset));
        float shadow = volumeVisibility(point, depth, light.lamp.xy, lampDepth, taps, true, light, surface);
        float3 localLight = lamplight * (falloff * phase * visible.y * shadow);
        ambient += 5.2 * localLight;
        direct += 1.65 * beam * localLight;
      }
      float3 scatter = (mistOn ? ambient : float3(0.)) + (shaftsOn ? direct : float3(0.));
      radiance += through * (1. - transmission) * scatter;
      if (dustOn && index % 3 == 1 && front - .5 * span > stop) {
        float fraction = (front - .5 * span - backDepth) / (frontDepth - backDepth);
        float dust = volumeDust(point, fraction, 27. + 4. * float(index), air, light);
        radiance += through * coverage * dust * (.44 * ambient + .19 * direct) * float3(1., .93, .81);
      }
      through *= transmission;
    }
    return float4(max(radiance, float3(0.)), mistOn ? through : 1.);
  }

  float3 candlePlume(float2 point, Air air, constant Light& light, float3 albedo,
                     texture2d<float, access::read> art, texture2d<float, access::read> optics,
                     texture2d<uint, access::read> surface) {
    float rise = light.lamp.y - point.y;
    float lateral = point.x - light.lamp.x;
    if (rise < 1. || rise > 23. || abs(lateral) > 11.) return 0.;
    float age = air.clock * 1.77 - rise * .45;
    float curl = .10 * rise * (sin(age) + .55 * sin(.6 * age + 3.)) + air.wind * .23 * rise;
    float offset = lateral - curl;
    float envelope = smoothstep(1., 6., rise) * (1. - smoothstep(7., 23., rise));
    float smoke = exp2(-offset * offset / (.49 + .26 * rise)) * envelope * (.68 + .32 * cos(age));
    float3 tint = light.lampTint.rgb;
    float3 plume = smoke * mix(.12 * tint, float3(.065, .059, .068), rise / 23.);
    if (light.flags.x > 1 && abs(offset) < 3. && rise < 12.) {
      float wave = sin(age * 2.6 + offset * .66);
      uint2 tap = uint2(clamp(point + float2(sign(wave), 0.), float2(0), float2(179, 99)));
      if (surface.read(tap).r == 0 && opticalMaterial(optics.read(tap)) == Backdrop) {
        plume += (art.read(tap).rgb - albedo) * (.39 * abs(wave) * envelope);
      }
    }
    float spark = fract(.24 * air.clock);
    float2 delta = float2(offset - 1.55 * sin(age), rise - 2. - 13. * spark);
    plume += .78 * tint * (1. - smoothstep(.15, .89, length(delta))) * (1. - spark);
    return plume;
  }

  float3 exposedColor(float3 color, float daylight, float flash, float lamp, bool pane) {
    float exposure = 1. - .055 * flash - .033 * daylight * daylight;
    if (!pane) exposure += .019 * lamp * (1. - daylight);
    color *= exposure;
    float peak = max(color.r, max(color.g, color.b));
    float excess = max(0., peak - .84);
    if (excess == 0.) return color;
    return color * ((.84 + .16 * excess / (.16 + excess)) / peak);
  }
  """
}
