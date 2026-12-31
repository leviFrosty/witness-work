import Metal

/// One set of surfaces and lighting caches per consumer. Only the immutable
/// pipelines are shared between the live view and the snapshot queue.
final class RoomRenderer {
  private var art: MTLTexture?
  private var surfaces: MTLTexture?
  private var optics: MTLTexture?
  private var opticalMap = RoomOptics(Data())
  private var shadows: RoomShadows?
  private var transport: RoomTransport?
  private var occlusion: RoomOcclusion?
  let history = RoomHistory()
  private var relief = Data()
  private var pixels = Data()
  private var surfaceBytes = Data()

  var isEmpty: Bool { pixels.isEmpty }

  func releaseEffects() {
    transport = nil
    occlusion = nil
  }

  /// nil for an invalid frame, otherwise whether any layer changed.
  func submit(_ next: Data, mask nextMask: Data, relief nextRelief: Data, optics nextOptics: Data) -> Bool? {
    guard next.count == 72000, nextMask.count == 18000 || nextMask.count == 36000, nextRelief.count == 18000,
          nextOptics.count == 72000 else { return nil }
    let artChanged = pixels != next
    let maskChanged = surfaceBytes != nextMask
    let opticsChanged = opticalMap.bytes != nextOptics
    let reliefChanged = relief != nextRelief
    let changed = artChanged || maskChanged || opticsChanged || reliefChanged
    if changed { history.invalidate() }
    if maskChanged || (artChanged && RoomTransport.reflectanceChanged(pixels, next, mask: nextMask)) {
      transport?.invalidate()
    } else if opticsChanged {
      transport?.invalidateEmission()
    }
    if artChanged { pixels = next; art = nil }
    if maskChanged { surfaceBytes = nextMask; surfaces = nil; shadows?.invalidate() }
    relief = nextRelief
    if opticsChanged {
      opticalMap = RoomOptics(nextOptics)
      optics = nil
    }
    return changed
  }

  private func uniforms(settings: RoomSettings, climate: RoomClimate, elapsed: Double,
                        tier: Int, origin: SIMD2<Float>) -> RoomUniforms {
    let effects = opticalMap.effects(settings.effects, tier: tier)
    var lampTint = opticalMap.lampTint
    lampTint.w = settings.openFlame ? 1 : 0
    return RoomUniforms(
      lamp: SIMD4(Float(settings.lampX), Float(settings.lampY), Float(settings.flame), settings.still ? 0 : Float(elapsed)),
      sky: climate.sky,
      weather: climate.weather,
      tuning: SIMD4(settings.still ? 0 : tier == 2 ? 0.64 : 0.35, Float(settings.lampHeight), origin.x, origin.y),
      flags: SIMD4(UInt32(tier), effects, 0, UInt32(clamping: settings.debug)),
      lampTint: lampTint, sourceRadius: Float(settings.sourceRadius), beam: Float(settings.beam),
      pulse: Float(settings.pulse), air: climate.air, celestial: climate.celestial)
  }

  /// Encodes the same scene for a display texture or a CPU-readable still.
  /// Returns whether hardware tracing was used, or nil on failure.
  func encode(pipeline: RoomPipelines, command: MTLCommandBuffer, target offscreen: MTLTexture,
              settings: RoomSettings, climate: RoomClimate, elapsed: Double,
              tier: Int, origin: SIMD2<Float>) -> Bool? {
    if shadows == nil { shadows = RoomShadows(device: pipeline.device) }
    if art == nil { art = pipeline.texture(.rgba8Unorm, bytes: pixels) }
    if surfaces == nil { surfaces = pipeline.surfaceTexture(mask: surfaceBytes) }
    if optics == nil { optics = pipeline.texture(.rgba8Unorm, bytes: opticalMap.bytes) }
    guard let shadows, let art, let surfaces, let optics else { return nil }
    var light = uniforms(settings: settings, climate: climate, elapsed: elapsed, tier: tier, origin: origin)
    light.renderScale = tier == 2 ? 2 : 1
    if light.flags.y & 32 != 0 {
      if occlusion == nil { occlusion = RoomOcclusion(device: pipeline.device) }
      guard occlusion?.update(relief, tier: light.flags.x, pipeline: pipeline, command: command,
                              optics: optics, opticsBytes: opticalMap.bytes,
                              surface: surfaces, mask: surfaceBytes.prefix(18000)) == true else { return nil }
    } else {
      occlusion = nil
    }
    let size = MemoryLayout<RoomUniforms>.stride
    guard shadows.update(&light, tracing: settings.tracing, pipeline: pipeline, command: command,
                         mask: surfaceBytes, surface: surfaces) else { return nil }
    let visibility = shadows.visibility
    if light.flags.y & 4 != 0 {
      if transport == nil { transport = RoomTransport(device: pipeline.device) }
      guard transport?.update(light, pipeline: pipeline, command: command, art: art,
                              surface: surfaces, visibility: visibility, optics: optics) == true else { return nil }
    } else {
      transport = nil
    }
    let scenePass = MTLRenderPassDescriptor()
    scenePass.colorAttachments[0].texture = offscreen
    scenePass.colorAttachments[0].loadAction = .dontCare
    scenePass.colorAttachments[0].storeAction = .store
    guard let render = command.makeRenderCommandEncoder(descriptor: scenePass) else { return nil }
    render.setRenderPipelineState(pipeline.color)
    render.setFragmentTexture(art, index: 0)
    render.setFragmentTexture(surfaces, index: 1)
    render.setFragmentTexture(visibility, index: 2)
    render.setFragmentTexture(transport?.window ?? art, index: 3)
    render.setFragmentTexture(transport?.candle ?? art, index: 4)
    render.setFragmentTexture(occlusion?.field ?? art, index: 5)
    render.setFragmentTexture(optics, index: 6)
    render.setFragmentTexture(transport?.emission ?? art, index: 7)
    history.bind(&light, target: offscreen, fallback: art, encoder: render)
    render.setFragmentTexture(occlusion?.geometry ?? surfaces, index: 9)
    render.setFragmentBytes(&light, length: size, index: 0)
    render.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    render.endEncoding()
    guard history.capture(offscreen, command: command) else { return nil }

    return light.flags.z == 1
  }
}
