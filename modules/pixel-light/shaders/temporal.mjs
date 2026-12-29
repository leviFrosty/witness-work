export const temporal = `
  vec4 accumulate(vec4 current) {
    if (light.flags.z == 0u) return current;
    vec3 previous = texelFetch(historyMap, ivec2(gl_FragCoord.xy), 0).rgb;
    vec3 difference = abs(current.rgb - previous);
    float change = max(difference.r, max(difference.g, difference.b));
    float weight = .68 * (1. - smoothstep(.012, .065, change));
    return vec4(mix(current.rgb, previous, weight), current.a);
  }
`
