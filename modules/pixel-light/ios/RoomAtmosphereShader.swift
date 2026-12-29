extension RoomShader {
  static let roomAtmosphere = """

  float scatteredShafts(float2 point, constant Light& light, texture2d<uint, access::read> surface) {
    float2 slope = float2(light.sky.y, 1.);
    float nearDepth = max(0., point.y - 44.);
    float farDepth = min(80., point.y - 10.);
    if (farDepth <= nearDepth || point.x - slope.x * farDepth > 58. || point.x - slope.x * nearDepth < 16.) return 0.;
    uint steps = 4 + 3 * light.flags.x;
    float stride = (farDepth - nearDepth) / float(steps);
    float integral = 0.;
    for (uint index = 0; index < steps; ++index) {
      float depth = nearDepth + (float(index) + .5) * stride;
      float2 source = point - slope * depth;
      float2 aperture = abs(source - float2(37, 27));
      if (aperture.x >= 21. || surface.read(uint2(source)).r != 2) continue;
      float2 lightLeak = smoothstep(.7, 3.6, aperture) * (1. - smoothstep(float2(17, 13), float2(21, 17), aperture));
      integral += lightLeak.x * lightLeak.y * exp2(-.014 * depth);
    }
    if (integral == 0.) return 0.;
    float transmission = 1.;
    float step = light.flags.x == 2 ? 3. : 5.;
    for (float depth = 1.; depth < nearDepth; depth += step) {
      uint layer = surface.read(uint2(point - slope * depth)).r;
      if (layer == 0 || layer == 2) continue;
      float height = point.y - depth;
      float shade = layer >= 128 && layer < 144 ? .22 : .87;
      if (layer >= 4 && layer < 128) shade *= smoothstep(0., 9., casterDepth(layer) - height);
      transmission = min(transmission, 1. - shade);
      if (transmission < .15) break;
    }
    float floor = smoothstep(60., 68., point.y);
    float2 projected = point - slope * (point.y - 29. + (point.y - 75.) * .46);
    float2 pane = abs(projected - float2(37, 27));
    float imprint = 0.;
    if (floor > 0. && pane.x < 21. && surface.read(uint2(projected)).r == 2) {
      float2 bars = smoothstep(1., 4., pane) * (1. - smoothstep(float2(17, 13), float2(21, 17), pane));
      imprint = bars.x * bars.y;
    }
    return transmission * (integral * stride / 60. + .24 * floor * imprint);
  }

  float suspendedMist(float2 point, Air air, constant Light& light) {
    float2 breeze = float2(air.clock * .84 + air.wind * 3.4, -.38 * air.clock);
    float2 field = (point - breeze) * float2(.049, .092);
    float density = airNoise(field);
    if (light.flags.x > 1) density = .67 * density + .33 * airNoise(field * 2.1 + breeze * .06);
    float depth = 1. - .74 * smoothstep(52., 98., point.y);
    return depth * (.18 + .82 * air.fog) * (.28 + .72 * density);
  }

  float3 dancingDust(float2 point, Air air, constant Light& light, float3 sky, float3 lamp, float3 emitted) {
    float3 radiance = .87 * sky + .45 * lamp + .41 * emitted;
    float brightness = max(max(radiance.r, radiance.g), radiance.b);
    if (brightness < .008) return 0.;
    float grains = 0.;
    for (uint layer = 0; layer < light.flags.x; ++layer) {
      float depth = float(layer);
      float phase = air.clock * (.58 + depth * .22) + depth * 5.;
      float2 drift = float2(air.wind * (1.8 + depth) + sin(phase + point.y * .11) * 1.66,
                            cos(phase * 1.24 + point.x * .12) * 1.32);
      drift += air.clock * float2(.41 + .22 * depth, -.83 - .45 * depth);
      float grain = particle(point - drift, 12. + 4. * depth, float2(.76 + .19 * depth), 27. + depth * 12., light.tuning.x);
      grains += grain * (.65 + .35 * sin(phase * 2.7 + dot(point, float2(.26, .11))));
    }
    return grains * (.026 + radiance) * float3(1., .93, .81);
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

  float3 reflectedLight(float2 point, uint layer, uint material, float3 sky, float3 lamp,
                        float3 emitted, Air air, constant Light& light, texture2d<float, access::read> optics,
                        texture2d<uint, access::read> surface, texture2d<float, access::read> art) {
    if (material != Glass && material != Hard) return 0.;
    bool sill = layer == 134 && point.y >= 44. && point.y < 47. && point.x >= 12. && point.x < 62.;
    if (!sill && material != Glass) return 0.;
    float ripple = airNoise(float2(point.x * .31, point.y + .78 * air.clock));
    if (sill) {
      float streak = (.27 + .73 * ripple) * (47. - point.y) * .33;
      return air.wet * streak * (.22 * sky + .21 * lamp + .064 * float3(.52, .68, 1.));
    }
    if (layer == 0 && point.y >= \(RoomUniforms.floorTop).) {
      float wave = sin(point.y * 2.4 + air.clock + .22 * point.x);
      float2 reflection = float2(point.x + 2.3 * wave + 4. * (ripple - .5), 105. - point.y + ripple);
      float3 glimmer = .12 * emitted;
      uint2 tap = uint2(reflection);
      if (surface.read(tap).r == 2) glimmer += .16 * (sky + .42 * art.read(tap).rgb);
      float lateral = reflection.x - light.lamp.x;
      float falloff = smoothstep(-3., 2., point.y - light.lamp.y - light.tuning.y);
      glimmer += 1.32 * lamp * falloff * exp2(-.042 * lateral * lateral);
      return glimmer * (.24 + .76 * ripple) * (.77 + .23 * wave);
    }
    uint2 above = uint2(point - float2(1, 1));
    float fresnel = opticalMaterial(optics.read(above)) == Glass ? .15 * ripple : 1.;
    return fresnel * (.11 * sky + .19 * lamp + .23 * emitted);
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
