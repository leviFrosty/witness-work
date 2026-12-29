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
    vec3 incident = (1. - blocked) * (1.35 * sky + 2.8 * lamp + 1.15 * sqrt(emitted));
    vec3 lift = incident * inversesqrt(1. + dot(incident, incident));
    return 0.435 * (1. - pupil) * lift;
  }

  vec3 edgeLighting(ivec2 pixel, int tag, vec3 albedo,
                      vec3 skyLight, vec3 lampLight, vec3 emitted) {
    int material = tag & 7;
    bool rim = enabled(64u);
    bool scatter = enabled(128u) && (material == Fur || material == Soft || material == Hat);
    if (!shadeableObject(material) || (!rim && !scatter)) return vec3(0.);
    if (material == PrimaryLamp) lampLight = vec3(0.);
    vec2 point = vec2(pixel) + .5;
    vec2 toWindow = vec2(37, 27) - point, toLamp = light.lamp.xy - point;
    toWindow /= max(1., length(toWindow));
    toLamp /= max(1., length(toLamp));
    float highlight = material == Fur ? .13 : (material == Hard || material == PrimaryLamp) ? .064 : .095;
    float transmission = material == Fur ? .065 : material == Hat ? .028 : .045;
    int reach = scatter ? 1 + int(light.flags.x) : 1;
    vec3 reflection = vec3(0.), diffusion = vec3(0.);
    for (int face = 0; face < 4; ++face) {
      ivec2 normal = faces[face];
      for (int step = 1; step <= reach; ++step) {
        ivec2 neighbor = pixel + normal * step;
        if (!inside(neighbor)) break;
        vec4 adjacent = opticalAt(neighbor);
        if (opticalTag(adjacent) == tag) continue;
        int other = opticalMaterial(adjacent);
        bool exposed = other == Backdrop || other == Glass;
        vec2 facing = clamp(vec2(dot(vec2(normal), toWindow), dot(vec2(normal), toLamp)), 0., 1.);
        vec3 incident = exposed ? skyLight * facing.x : vec3(0.);
        if (exposed || other == PrimaryLamp) incident += lampLight * facing.y;
        if (exposed || (other != PrimaryLamp && any(greaterThan(adjacent.rgb, vec3(0.))))) {
          ivec2 boundary = neighbor - normal;
          incident += step == 1 ? emitted : emittedAt(boundary);
        }
        if (rim && step == 1) reflection = max(reflection, incident);
        if (scatter) {
          vec3 attenuation = exp2(-float(step - 1) * vec3(1.05, 1.55, 2.1));
          diffusion = max(diffusion, incident * attenuation);
        }
        break;
      }
    }
    return highlight * reflection + transmission * diffusion * (.48 + .52 * albedo);
  }

  vec4 lightRoom(ivec2 pixel) {
    vec2 point = vec2(pixel) + .5;
    int layer = layerAt(pixel);
    vec4 optical = opticalAt(pixel);
    int tag = opticalTag(optical);
    bool eye = (byteValue(optical.a) & 7) == EyeGlint;
    int anchorWidth = 0;
    vec3 albedo = eye ? pupilColor(pixel, optical.a, anchorWidth) : texelFetch(art, pixel, 0).rgb;
    vec3 color = albedo;
    bool atmosphere = light.celestial.w > 0.;
    Air air = roomAir();
    float clock = atmosphere ? air.clock : light.lamp.w;
    float wet = atmosphere ? air.wet : light.weather.x;
    float flash = atmosphere ? air.flash : light.weather.w;
    int material = tag & 7;
    bool pane = layer == 2 && material == Glass;
    bool background = layer == 0 && material == Backdrop;
    bool luminousLamp = material == PrimaryLamp && any(greaterThan(optical.rgb, vec3(0.)));
    float blocked = enabled(32u) && !luminousLamp ? texelFetch(shadows, pixel, 0).b : 0.;
    if (int(light.flags.w) == 3) return vec4(vec3(saturate(1. - 3. * blocked)), 1.);
    if (int(light.flags.w) == 4) return vec4(optical.rgb, 1.);
    vec3 diffuse = (1. - blocked) * (.58 + .42 * albedo);
    float sun = light.sky.x * (1. - .54 * wet);
    vec3 sunlight = mix(vec3(.52, .66, 1.), vec3(1., .83, .52), light.sky.z);
    float shade = atmosphere ? cloudShade(point, air) : 0.;
    if (atmosphere) {
      sunlight = skyTint(sunlight, air);
      sun *= 1. - .38 * shade;
    }
    vec3 tint = light.lampTint.rgb;
    float flame = light.lamp.z * (1. + .038 * sin(clock * 4.3) + .021 * sin(clock * 7.1));
    if (atmosphere && !air.moving) flame = light.lamp.z;
    float lampDistance = distance(point, light.lamp.xy);
    float lamp = flame * exp2(-lampDistance * .054);
    vec3 bounceLight, emitted;
    gatherLight(pixel, layer, mix(1.15, .18, light.sky.z) * (sun + flash) * sunlight,
                .32 * flame * tint, bounceLight, emitted);
    if (luminousLamp) emitted = vec3(0.);
    vec3 emittedGI = .30 * diffuse * emitted;
    vec3 edges = vec3(0.);
    vec2 contact = vec2(0.);
    if (pane) {
      if (atmosphere) {
        color = windowWeather(point, color, air, shade, flame);
      } else {
        color = precipitation(point, color);
        color += flash * vec3(.16, .18, .22);
      }
    } else {
      contact = enabled(1u) ? texelFetch(shadows, pixel, 0).rg : vec2(0.);
      bool pet = layer == 1 || tag >= 8;
      vec2 power = vec2(sun + flash, flame);
      float shadow = dot(contact, power) * (.18 + .18 * max(power.x, power.y)) / max(.12, power.x + power.y);
      float volume = 0.;
      if (enabled(2u)) {
        if (!atmosphere) volume = shafts(point);
        else if (background) volume = scatteredShafts(point);
      }
      float sunbeam = volume * (sun + flash) * (pet ? .29 : 1.) * (1. - contact.x);
      vec3 catchLight = vec3(0.);
      if (anchorWidth > 0 || (enabled(192u) && !luminousLamp)) {
        vec3 skyLight = (sun + flash) * (1. - contact.x) * sunlight;
        vec3 lampLight = lamp * (1. - contact.y) * tint;
        if (anchorWidth > 0) {
          vec2 center = point + vec2(anchorWidth == 1 ? 0. : .5, .5);
          vec2 visible = enabled(1u) ? 1. - texelFetch(shadows, ivec2(center), 0).rg : vec2(1.);
          float skyPower = (sun + flash) * visible.x * exp2(-distance(center, vec2(37, 27)) * .012);
          float steadyFlame = mix(light.lamp.z, flame, .25);
          float lampPower = steadyFlame * visible.y * exp2(-distance(center, light.lamp.xy) * .054);
          catchLight = eyeReflection(albedo, skyPower * sunlight, lampPower * tint, emitted, blocked);
        }
        edges = (1. - blocked) * edgeLighting(pixel, tag, albedo,
                                              skyLight, lampLight, emitted);
      }
      lamp *= 1. - contact.y;
      color *= (1. - .035 * wet) * (1. - shadow) * (1. - min(.16, .38 * blocked));
      color += edges + emittedGI + catchLight;
      color += (.22 * sunbeam + .008 * sun * (1. - contact.x)) * sunlight + .086 * lamp * tint;
      color += (1. - contact.x) * flash * exp2(-distance(point, vec2(37,27)) * .018) * vec3(.11,.14,.19);
      color += diffuse * bounceLight;
      if (atmosphere && !eye && !luminousLamp) {
        vec3 skyRadiance = sunlight * (sun + flash) * (1. - contact.x);
        vec3 lampRadiance = lamp * tint;
        vec3 bounce = (1. - blocked) * emitted;
        color *= 1. - .074 * shade * light.sky.z * (1. - contact.x);
        if (background) {
          if (enabled(512u)) {
            float mist = suspendedMist(point, air) * (1. - blocked);
            float glow = exp2(-.032 * distance(point, vec2(37, 27)));
            color += mist * (.33 * sunbeam * sunlight + .11 * skyRadiance * glow + .13 * lampRadiance + .17 * bounce);
          }
          if (enabled(8u) && air.moving && light.tuning.x > 0.) {
            color += dancingDust(point, air, sunbeam * sunlight, lampRadiance, bounce);
          }
          if (enabled(4096u) && air.moving && light.lampTint.w > .5 && flame > 0.) {
            color += flame * (1. - contact.y) * candlePlume(point, air, albedo);
          }
        } else {
          if (shadeableObject(material)) {
            float response = material == Hard ? .18 : .11;
            color += response * bounce * (.36 + .64 * albedo);
            float falloff = exp2(-.016 * distance(point, vec2(37, 27)));
            vec3 skyFill = skyRadiance * (.06 * light.celestial.z + .11 * flash + .048 * air.fog);
            vec3 tintShift = sunlight - dot(sunlight, vec3(.21, .72, .07));
            color += diffuse * falloff * (skyFill + .14 * tintShift * sun * (1. - contact.x));
          }
          if (enabled(2048u)) {
            color += reflectedLight(point, layer, material, skyRadiance, lampRadiance, bounce, air);
          }
        }
      } else if (!atmosphere && enabled(8u) && layer == 0 && light.tuning.x > 0.) {
        vec2 drift = vec2(sin(clock * .71 + point.y * .08) * 1.8 + clock * .54, -clock * 1.12);
        float dust = particle(point - drift, 12., vec2(.86), 27., light.tuning.x);
        color += dust * (.046 + .65 * sunbeam + .27 * lamp) * vec3(1.,.90,.68);
      }
    }
    if (int(light.flags.w) == 5) return vec4(4. * edges, 1.);
    if (int(light.flags.w) == 6) return vec4(4. * emittedGI, 1.);
    if (enabled(16u) && !eye) {
      float halo = exp2(-lampDistance * lampDistance * .017);
      float windowDistance = length(max(abs(point - vec2(37, 27)) - vec2(21,17), 0.));
      bool windowVisible = pane || background;
      float windowGlow = windowVisible ? exp2(-windowDistance * .24) : 0.;
      float lampGlow = flame;
      if (atmosphere) {
        float response = background || material == PrimaryLamp ? 1. : material == Glass ? .47 : 0.;
        lampGlow *= response * (1. - contact.y);
        windowGlow *= 1. - contact.x;
      }
      color += tint * lampGlow * (.12 * halo + .045 * exp2(-lampDistance * .10));
      color += sunlight * (sun + flash) * .046 * windowGlow;
      if (int(light.flags.x) > 0 && (lampDistance < 13. || (windowVisible && windowDistance < 8.))) {
        vec3 bloom = vec3(0.);
        int taps = 4 * int(light.flags.x);
        for (int tap = 0; tap < taps; ++tap) {
          float angle = float(tap) * 2.39996;
          vec2 coord = point + vec2(cos(angle), sin(angle)) * (1. + float(tap) * .65);
          ivec2 tapPixel = ivec2(clamp(coord, vec2(0), vec2(179,99)));
          int tapTag = byteValue(opticalAt(tapPixel).a);
          if ((tapTag & 7) == EyeGlint || (atmosphere && tapTag >= 8)) continue;
          vec3 neighbor = texelFetch(art, tapPixel, 0).rgb;
          bloom += neighbor * smoothstep(.78, .98, dot(neighbor, vec3(.21, .72, .07)));
        }
        color += .12 * bloom / float(taps) * (lampGlow * halo * tint + (sun + flash) * windowGlow * sunlight);
      }
    }
    if (atmosphere && !eye && !luminousLamp) color = exposedColor(color, light.sky.z, flash, lamp, pane);
    if (int(light.flags.w) == 1) color = materialColor(tag >= 8 ? 1 : layer, color);
    if (int(light.flags.w) == 2) color = .25 + 3. * (color - albedo);
    return vec4(clamp(color, 0., 1.), 1.);
  }
`
