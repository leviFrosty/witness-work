export const composite = `
  vec3 materialColor(int layer, vec3 color) {
    if (layer == 0) return color * .18;
    if (layer == 1) return vec3(1., .59, .24);
    if (layer == 2) return vec3(.31, .69, 1.);
    if (layer == 3) return vec3(1., .95, .32);
    if (layer >= 144) return vec3(.67, .49, 1.);
    if (layer >= 128) return vec3(1., .39, .65);
    return vec3(.25, .87, .60);
  }

  vec3 pupilColor(ivec2 pixel, float tag, inout int anchorWidth) {
    ivec2 right = pixel + ivec2(1, 0);
    bool hasRight = opticalAt(right).a == tag;
    ivec2 other = hasRight ? right : pixel - ivec2(1, 0);
    ivec2 below = pixel + ivec2(0, 1);
    bool hasBelow = opticalAt(below).a == tag;
    vec3 pupil = texelFetch(art, pixel, 0).rgb;
    if (!hasRight && opticalAt(other).a != tag) {
      ivec2 vertical = hasBelow ? below : pixel - ivec2(0, 1);
      if (opticalAt(vertical).a != tag || texelFetch(art, vertical, 0).rgb != pupil)
        return min(pupil, vec3(.11, .09, .12));
      if (hasBelow) anchorWidth = 1;
      return pupil;
    }
    if (hasRight && hasBelow && opticalAt(pixel + ivec2(1, 1)).a == tag) anchorWidth = 2;
    return min(pupil, texelFetch(art, other, 0).rgb);
  }

  vec3 eyeReflection(vec3 pupil, vec3 sky, vec3 lamp, vec3 emitted, float blocked) {
    vec3 incident = (1. - blocked) * (1.35 * sky + 2.8 * lamp + .72 * sqrt(emitted));
    vec3 lift = incident * inversesqrt(1. + dot(incident, incident));
    return 0.435 * (1. - pupil) * lift;
  }

  vec3 displayColor(vec3 linear) {
    vec3 color = max(linear, vec3(0.));
    return mix(1.055 * pow(color, vec3(1. / 2.4)) - .055, 12.92 * color, lessThanEqual(color, vec3(.0031308)));
  }

  float lampPower(float power, float pulse, Air air) {
    if (!air.moving || pulse == 0.) return power;
    float clock = air.clock;
    float wave = pulse < 0. ? .064 * sin(clock * 1.7) :
      .039 * sin(clock * 4.3) + .022 * sin(clock * 7.1) + .038 * (airNoise(vec2(clock * 8., 8.4)) - .5);
    return power * (1. + abs(pulse) * wave);
  }

  vec4 lightRoom(ivec2 pixel, vec2 point) {
    vec2 center = vec2(pixel) + .5;
    int layer = layerAt(pixel);
    vec4 optical = opticalAt(pixel);
    int tag = opticalTag(optical);
    int material = tag & 7;
    bool eye = (byteValue(optical.a) & 7) == EyeGlint;
    int anchorWidth = 0;
    vec3 painted = eye ? pupilColor(pixel, optical.a, anchorWidth) : texelFetch(art, pixel, 0).rgb;
    vec3 albedo = toLinear(painted);
    bool pane = layer == 2 && material == Glass;
    bool luminousLamp = material == PrimaryLamp && any(greaterThan(optical.rgb, vec3(0.)));
    bool pet = layer == 1 || tag >= 8;
    float blocked = enabled(32u) && !luminousLamp ? texelFetch(shadows, pixel, 0).b : 0.;
    int pass = int(light.flags.w);
    if (pass == 1) return vec4(materialColor(pet ? 1 : layer, painted), 1.);
    if (pass == 3) return vec4(vec3(saturate(1. - 3. * blocked)), 1.);
    if (pass == 4) return vec4(optical.rgb, 1.);
    if (pass == 10) {
      int behind = volumeLayers(point).y;
      float depth = volumeDepth(layer, point.y);
      float hidden = behind == 0 ? 0. : volumeDepth(behind, point.y);
      return vec4(depth / frontDepth, hidden / frontDepth, behind == 0 ? 0. : .8, 1.);
    }
    vec3 normal = roomNormal(pixel, tag);
    if (pass == 11) return vec4(.5 + .5 * normal, 1.);
    Air air = roomAir();
    float daylight = light.sky.z;
    float shade = cloudShade(point, air);
    float sun = light.sky.x * (1. - .54 * air.wet) * (1. - .38 * shade);
    vec3 sunlight = skyTint(mix(vec3(.50, .65, 1.), vec3(1., .88, .66), daylight), air);
    float flame = lampPower(light.lamp.z, light.rearWall.w, air);
    vec3 sky = sunlight * (sun + air.flash);
    vec3 lamp = light.lampTint.rgb * (flame * (1. + .72 * (1. - light.lamp.z)));
    float pulseScale = light.lamp.z > 0. ? flame / light.lamp.z : 1.;
    vec2 contact = enabled(1u) ? texelFetch(shadows, pixel, 0).rg : vec2(0.);
    vec3 bounceLight, emitted;
    gatherLight(pixel, layer, .65 * sky, .56 * lamp, bounceLight, emitted);
    if (luminousLamp) emitted = vec3(0.);
    vec3 decor = (1. - blocked) * emitted;
    vec2 fromPane = vec2(37, 27) - point;
    vec2 towardLamp = light.lamp.xy - point;
    float paneFalloff = exp2(-length(fromPane) * .014);
    float travel = 34. + .57 * (point.y - 62.);
    vec2 projected = point - vec2(light.sky.y, 1.) * travel;
    float pool = smoothstep(56., 65., point.y) * volumePane(projected);
    vec3 skyLight = sky * (1. - contact.x) * (.78 * paneFalloff + .72 * pool);
    vec2 samplePoint = light.lamp.xy - towardLamp / mix(1., pulseScale, .6);
    vec3 lampLight = lamp * (1. - contact.y) * lampField(samplePoint);
    vec3 windowDir = normalize(vec3(fromPane, 46.));
    vec3 lampDir = normalize(vec3(towardLamp, 24.));
    float skyFacing = .6 + .4 * saturate(dot(normal, windowDir));
    float lampFacing = .5 + .5 * saturate(dot(normal, lampDir));
    vec3 direct = .73 * skyFacing * skyLight + 1.56 * lampFacing * lampLight;
    vec3 fill = mix(vec3(.096, .105, .19), vec3(.62, .64, .70), daylight);
    fill *= 1. - .19 * shade - .09 * air.wet;
    fill += flame * vec3(.26, .20, .15) * (1. - .76 * daylight);
    if (pet) fill = mix(fill, vec3(.77, .77, .82), .43);
    float ambientVisibility = 1. - min(.58, 1.55 * blocked);
    vec3 color = albedo * (fill * ambientVisibility + direct * (1. - .55 * blocked));
    color += (.045 + .92 * albedo) * (ambientVisibility * bounceLight + .83 * decor);
    vec3 edges = vec3(0.);
    vec4 volume = vec4(0., 0., 0., 1.);
    vec3 bloom = eye ? vec3(0.) : emissionBloom(point, sky, lamp);
    if (enabled(16u) && !eye && flame > 0.) {
      float width = (4.8 + .68 * light.rearWall.y) * pulseScale;
      float halo = exp2(-dot(towardLamp, towardLamp) / (width * width));
      bloom += (.13 + .12 * (1. - light.lamp.z)) * lamp * halo * (1. - contact.y);
    }
    if (pane) {
      color = toLinear(windowWeather(center, painted, air, shade, flame));
      color += materialLight(point, layer, tag, normal, albedo, skyLight, lampLight, decor, air);
    } else if (luminousLamp) {
      color = albedo * (1. + .42 * flame) + .36 * lamp + .28 * sqrt(flame) * vec3(1., .84, .52);
    } else if (!eye) {
      if (enabled(64u) && shadeableObject(material)) {
        float rim = smoothstep(.08, .34, 1. - normal.z);
        vec3 incident = skyLight * max(0., dot(normal.xy, windowDir.xy)) + decor;
        if (material != PrimaryLamp) incident += lampLight * max(0., dot(normal.xy, lampDir.xy));
        edges = (material == Fur ? .19 : .085) * rim * incident * (1. - blocked);
        color += edges;
      }
      vec3 response = materialLight(point, layer, tag, normal, albedo, skyLight, lampLight, decor, air);
      if (material == Fur || material == Hat || material == Soft) edges += response;
      color += response;
      if (enabled(256u) && material != PrimaryLamp) color += optical.rgb * (.08 + .44 * albedo);
      if (layer == 0 && material == Backdrop && enabled(4096u) && air.moving && light.lampTint.w > .5 && flame > 0.) {
        color += flame * (1. - contact.y) * candlePlume(point, air, painted);
      }
      volume = roomVolume(point, layer, sky, lamp, decor, contact, air);
      color = color * volume.a + volume.rgb;
    }
    if (pass == 5) return vec4(displayColor(4. * edges), 1.);
    if (pass == 6) return vec4(displayColor(decor), 1.);
    if (pass == 7) return vec4(displayColor(.56 * direct), 1.);
    if (pass == 8) return vec4(vec3(6. * (1. - volume.a)), 1.);
    if (pass == 9) return vec4(displayColor(3. * volume.rgb), 1.);
    if (pass == 12) return vec4(displayColor(3. * bloom), 1.);
    if (pass == 13) return vec4(displayColor(skyLight), 1.);
    if (pass == 14) return vec4(displayColor(lampLight), 1.);
    if (pass == 15) return vec4(displayColor(2. * bounceLight), 1.);
    color = displayColor(exposedColor(color + bloom, daylight, air.flash, flame, pane));
    if (anchorWidth > 0) {
      vec2 anchor = center + vec2(anchorWidth == 1 ? 0. : .5, .5);
      vec2 visible = enabled(1u) ? 1. - texelFetch(shadows, ivec2(anchor), 0).rg : vec2(1.);
      vec3 highlight = visible.x * sky * exp2(-distance(anchor, vec2(37, 27)) * .012);
      color += eyeReflection(painted, highlight, visible.y * lamp * lampField(anchor), emitted, blocked);
    }
    if (pass == 2) color = .25 + 3. * (color - painted);
    return vec4(clamp(color, 0., 1.), 1.);
  }
`
