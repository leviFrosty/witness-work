extension RoomShader {
  static let atmosphereInputs = """

  struct Air {
    float clock;
    float wind;
    float fog;
    float clouds;
    float wet;
    float storm;
    float flash;
    bool moving;
  };

  Air roomAir(constant Light& light) {
    float mode = light.celestial.w;
    bool moving = mode == 2. || mode == 3.;
    bool weather = mode < 3.;
    return Air{moving ? light.lamp.w : 0., weather ? light.air.x : 0.,
               weather && (light.flags.y & 512) ? light.air.y : 0., weather ? light.air.z : 0.,
               weather ? light.weather.x : 0., weather ? light.weather.y : 0.,
               moving && weather ? light.weather.w : 0., moving};
  }

  float airNoise(float2 coord) {
    float2 cell = floor(coord);
    float2 offset = fract(coord);
    float2 blend = offset * offset * (3. - 2. * offset);
    return mix(mix(hashCell(cell), hashCell(cell + float2(1, 0)), blend.x),
               mix(hashCell(cell + float2(0, 1)), hashCell(cell + 1.), blend.x), blend.y);
  }

  float cloudShade(float2 point, Air air, constant Light& light) {
    if (air.clouds == 0.) return 0.;
    if (light.flags.x == 0) return air.clouds;
    float2 sky = point - max(0., point.y - 34.) * float2(light.sky.y, .78);
    sky.x -= 9. * air.wind + 1.2 * air.clock;
    float cloud = airNoise(sky * float2(.037, .079));
    return air.clouds * (.36 + .64 * smoothstep(.19, .76, cloud));
  }

  float3 skyTint(float3 base, constant Light& light, Air air) {
    float3 gold = light.celestial.x < 12. ? float3(1., .73, .55) : float3(1., .58, .36);
    float3 clear = mix(base, gold, light.celestial.z);
    return mix(clear, float3(.64, .77, 1.), saturate(.52 * air.clouds + .36 * air.wet + air.flash));
  }
  """

  static let outdoorSky = """

  float3 lunarDisc(float2 point, float3 color, float phase, bool bloom,
                   texture2d<float, access::read> art, texture2d<uint, access::read> surface) {
    float2 offset = point - float2(48, 17);
    float radius = length(offset);
    float terminator = cos(phase * 6.2831853);
    if (radius <= 3.6 || distance(point, float2(49.5, 16)) <= 3.) {
      uint2 reference = uint2(42, point.y);
      float3 sky = point.y < 17. ? float3(.083, .11, .23) : float3(.10, .13, .28);
      if (surface.read(reference).r == 2 && art.read(reference).r < .32) sky = art.read(reference).rgb;
      float width = sqrt(max(0., 12.96 - offset.y * offset.y));
      float side = phase < .5 ? offset.x : -offset.x;
      float lit = radius <= 3.6 ? smoothstep(-.18, .18, side - terminator * width) : 0.;
      lit *= smoothstep(.0, .08, 1. - terminator);
      float3 shadow = sky + float3(.026, .032, .044) * float(radius <= 3.6) * (1. - terminator) * .5;
      color = mix(shadow, float3(.96, .90, .69) - .08 * radius / 3.6, lit);
    }
    if (bloom) color += float3(.066, .078, .095) * (1. - terminator) * exp2(-.047 * radius * radius);
    return color;
  }

  float3 seasonalSky(float2 point, float3 color, constant Light& light, Air air, bool dark) {
    float season = light.air.w;
    float clock = air.clock;
    if (dark && point.y < 26.) {
      float interval = floor(clock / 83.);
      float seed = hashCell(float2(interval, 7.));
      float age = clock - interval * 83. - 8. - seed * 64.;
      if (age >= 0. && age < 1.) {
        float slope = .21 + .14 * hashCell(float2(interval, 19.));
        float2 delta = point - float2(57. - age * 36., 11. + 3. * seed + age * 36. * slope);
        float trail = abs(delta.y + delta.x * slope);
        float streak = smoothstep(-1., 0., delta.x) * (1. - smoothstep(0., 8., delta.x));
        color += (1. - smoothstep(.2, .9, trail)) * streak * sin(age * 3.14159) * float3(.78, .81, .96);
      }
    }
    if (season == 1. && dark && point.y > 28.) {
      float2 field = point + float2(1.7 * sin(clock * .75) - air.wind, sin(clock * 1.2));
      float pulse = .5 + .5 * sin(clock * 2.1 + 6.28 * hashCell(floor(field / 14.)));
      float firefly = particle(field, 14., float2(.90), 46., .62);
      if (light.flags.y & 16) firefly += .19 * particle(field, 14., float2(2.8), 46., .62);
      color += float3(.82, .94, .32) * firefly * pulse;
    } else if (season == 0. && !dark) {
      float2 field = point - float2(air.wind * 4. + sin(.9 * clock + .15 * point.y), clock * 1.9);
      color += float3(.31, .21, .12) * particle(field, 10., float2(.84), 21., .44);
    } else if (season == 2.) {
      float spin = clock * 1.8 + point.y * .27;
      float2 field = point - float2((point.y - 26.) * air.wind * .55 + 2.1 * sin(spin), clock * 5.);
      float leaf = particle(field, 17., float2(1.6, .72 + .49 * abs(cos(spin))), 33., .52);
      color = mix(color, float3(.93, .39, .10) * (dark ? .52 : 1.), .89 * leaf);
    }
    return color;
  }

  float strikeX(float height, float seed) {
    float row = height * .37;
    float kink = mix(hashCell(float2(floor(row), seed)), hashCell(float2(floor(row) + 1., seed)), fract(row));
    return 36. + 22. * hashCell(float2(seed, 5.)) + kink * 5. - .39 * height;
  }

  float lightning(float2 point, float clock) {
    float seed = floor(clock * .053);
    float height = point.y - 10.;
    float delta = abs(point.x - strikeX(height, seed));
    float bolt = 1. - smoothstep(.23, 1.12, delta) + .28 * exp2(-delta * .78);
    for (int fork = 0; fork < 2; ++fork) {
      float start = 6. + 7. * float(fork);
      float age = height - start;
      if (age < 0. || age > 8.) continue;
      float branch = strikeX(start, seed) + (fork == 0 ? .81 : -1.3) * age;
      branch += 1.9 * (hashCell(float2(floor(age * .67), seed)) - .5);
      bolt += .64 * (1. - smoothstep(.1, 1., abs(point.x - branch))) * (1. - age / 8.);
    }
    return bolt * (1. - smoothstep(16., 23., height));
  }
  """

  static let precipitationShader = """

  float3 rainOnGlass(float2 point, float3 color, Air air, float3 reflected) {
    float height = point.y < 26. ? point.y - 10. : point.y - 28.;
    float column = floor(point.x / 6.);
    float seed = hashCell(float2(column, floor(point.y / 26.)));
    float progress = fract(seed + air.clock * (.14 + .12 * seed));
    float head = 21. * progress * progress;
    float track = 1.8 + seed * 2.4 + .36 * sin(height * .8 + seed * 12.);
    float across = point.x - 6. * column - track;
    float behind = head - height;
    float bead = 5. + seed * 7.;
    float merged = smoothstep(-2., .5, head - bead);
    float2 drop = float2(across, behind * .72);
    float radius = .76 + .37 * merged;
    float runner = length(drop) - radius;
    float waiting = length(float2(across - .42, bead - height)) - .74 + merged * 2.;
    float shape = min(runner, waiting) - .16 * saturate(1. - abs(runner - waiting));
    float trail = (1. - smoothstep(.12, .58, abs(across))) * smoothstep(0., 1., behind)
                  * (1. - smoothstep(1., 8., behind));
    float meniscus = 1. - smoothstep(-.23, .34, shape);
    float glint = saturate(.48 - .55 * across + .77 * (runner < waiting ? behind : bead - height));
    color *= 1. - .24 * meniscus - .07 * trail;
    color += (float3(.32, .38, .45) + reflected) * (meniscus * glint + .19 * trail);
    if (air.moving && height > 12.) {
      float age = fract(seed + air.clock * (1.1 + seed));
      float2 spray = float2(abs(across - age * air.wind) - 2.1 * age, 16. - height - 9. * age * (1. - age));
      color += float3(.36, .42, .5) * (1. - smoothstep(.1, .85, length(spray))) * (1. - age);
    }
    return color;
  }

  float3 precipitationField(float2 point, float3 color, constant Light& light, Air air, float3 reflected) {
    bool snow = light.weather.z > .5;
    float clock = air.clock;
    float gust = air.wind * (snow ? 1.13 : .62);
    float amount = 0.;
    uint layers = 1 + light.flags.x;
    for (uint layer = 0; layer < layers; ++layer) {
      float depth = float(layer) * .5;
      float2 field = point;
      field.x -= gust * (point.y - 24. + depth * 6.);
      field.y -= clock * (snow ? 5. : 32.) * (1. + depth);
      float2 radius = float2(.5 + .18 * depth, 1.55 + .79 * depth);
      if (snow) {
        field.x += (1.6 + depth) * sin(.94 * clock + .17 * point.y + 4.7 * depth);
        field.y += 1.2 * cos(.21 * point.x + clock + 2.4 * depth);
        radius = float2(.68 + .42 * depth);
      }
      float density = (.57 + .4 * air.storm) * (1. - .35 * depth);
      amount += (.53 + .34 * depth) * particle(field, 7. + depth, radius, 13. + 16. * depth, density);
    }
    if (snow) {
      float sill = point.y < 26. ? 26. : 44.;
      float drift = airNoise(float2(point.x * .18, sill));
      float bank = (.4 + 1.85 * drift + .96 * air.storm) * air.wet;
      amount += .86 * smoothstep(-.5, .45, point.y + bank - sill);
      if (air.storm > 0.) {
        float curtain = airNoise(float2((point.x - 13. * air.wind) * .068, point.y * .14 - clock * .77));
        amount += air.storm * (.11 + .42 * curtain * abs(air.wind));
      }
    } else if (light.flags.x > 0) {
      color = rainOnGlass(point, color, air, reflected);
    }
    float3 ice = mix(float3(.66, .76, .94), float3(.93, .97, 1.), light.sky.z);
    return mix(color, ice, saturate(amount * (snow ? 1. : .64)));
  }

  float3 windowWeather(float2 point, float3 color, constant Light& light, Air air, float shade, float flame,
                       texture2d<float, access::read> art, texture2d<uint, access::read> surface) {
    uint effects = light.flags.y;
    uint2 crescent = uint2(45, 17);
    if (surface.read(crescent).r != 2) crescent = uint2(48, 19);
    float3 painted = art.read(crescent).rgb;
    bool night = surface.read(crescent).r == 2 ? painted.r > painted.b && painted.r > .38 : light.sky.z < .1;
    if (night) color = lunarDisc(point, color, light.celestial.y, effects & 16, art, surface);
    float horizon = smoothstep(10., 36., point.y);
    color += light.celestial.z * horizon * float3(.13, .043, .006);
    color *= 1. - (.21 * shade + .12 * air.wet + .12 * air.storm) * float3(1., .91, .72);
    float3 mist = mix(float3(.28, .36, .54), float3(.72, .79, .86), light.sky.z);
    float bank = air.fog;
    if (bank > 0.) bank *= .67 + .62 * airNoise(float2(.08 * point.x - .12 * air.clock - air.wind, .23 * point.y));
    color = mix(color, mist, bank * (.12 + .42 * horizon) + .15 * shade);
    if (light.celestial.w == 2. && (effects & 1024) && air.wet < 1.) {
      color = mix(color, seasonalSky(point, color, light, air, night), 1. - air.wet);
    }
    if (air.flash > .02) color += float3(.77, .85, 1.) * air.flash * (.37 + lightning(point, air.clock));
    float3 reflection = 0.;
    if (effects & 2048) {
      float2 offset = point - (float2(37, 27) + (light.lamp.xy - float2(90, 50)) * .235);
      float glare = exp2(-dot(offset, offset) * .053);
      float edge = abs(fract((point.x + .48 * point.y) / 19.) - .5);
      reflection = flame * light.lampTint.rgb * (.044 + .31 * glare);
      color += (.31 + air.wet * .25) * reflection + .045 * (1. - smoothstep(.02, .12, edge));
    }
    if (air.wet > 0.) color = mix(color, precipitationField(point, color, light, air, reflection), air.wet);
    return color;
  }
  """
}
