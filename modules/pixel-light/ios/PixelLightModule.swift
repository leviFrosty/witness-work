import ExpoModulesCore
import MetalKit

public final class PixelLightModule: Module {
  public func definition() -> ModuleDefinition {
    Name("PixelLight")
    OnCreate {
      DispatchQueue.global(qos: .userInitiated).async { _ = RoomPipelines.load() }
    }
    View(PixelRoom.self) {
      Events("onStats", "onUnavailable")
      Prop("settings") { (view: PixelRoom, settings: RoomSettings) in view.configure(settings) }
      AsyncFunction("submit") { (view: PixelRoom, pixels: Data, mask: Data, relief: Data, optics: Data) in
        view.submit(pixels, mask: mask, relief: relief, optics: optics)
      }
    }
  }
}

private enum RoomClock {
  private static let origin = CACurrentMediaTime() - 10.0

  static func now(_ time: Double = CACurrentMediaTime()) -> Double {
    max(0.001, time - origin)
  }
}

struct RoomSettings: Record {
  @Field var active = false
  @Field var still = false
  @Field var diagnostics = false
  @Field var profile = "auto"
  @Field var limit = 0
  @Field var weather = "auto"
  @Field var season = "summer"
  @Field var time = "day"
  @Field var lampX = 0.0
  @Field var lampY = 0.0
  @Field var lampHeight = 0.0
  @Field var sourceRadius = 2.0
  @Field var beam = 0.0
  @Field var pulse = 1.0
  @Field var flame = 0.0
  @Field var openFlame = false
  @Field var effects = 8191
  @Field var tracing = true
  @Field var debug = 0
}

final class PixelRoom: ExpoView, MTKViewDelegate {
  private static var sharedAutoTier = 2
  let onStats = EventDispatcher()
  let onUnavailable = EventDispatcher()
  private let canvas = MTKView(frame: .zero)
  private var pipeline: RoomPipelines?
  private var queue: MTLCommandQueue?
  private var art: MTLTexture?
  private var surfaces: MTLTexture?
  private var optics: MTLTexture?
  private var roomTarget: MTLTexture?
  private var opticalMap = RoomOptics(Data())
  private var shadows: RoomShadows?
  private var transport: RoomTransport?
  private var occlusion: RoomOcclusion?
  private let history = RoomHistory()
  private var relief = Data()
  private var pixels = Data()
  private var surfaceBytes = Data()
  private var settings = RoomSettings()
  private var quality = RoomQuality(tier: PixelRoom.sharedAutoTier)
  private var meter = FrameMeter()
  private var lastTick = 0.0
  private var qualityWarmupUntil = 0.0
  private var lastMinute = -1
  private var hour: Float = 12
  private var climate: RoomClimate?
  private var transition: (from: RoomClimate, start: Double)?
  private var nextSample = 0.0
  private var failed = false
  private var inFlight = 0
  private var drawn = false
  private var oneShotDraw = false
  private var needsImmediateFrame = false

  required init(appContext: AppContext? = nil) {
    super.init(appContext: appContext)
    canvas.isPaused = true
    canvas.framebufferOnly = true
    canvas.autoResizeDrawable = false
    canvas.isOpaque = false
    canvas.backgroundColor = .clear
    canvas.layer.magnificationFilter = .nearest
    canvas.layer.minificationFilter = .nearest
    canvas.delegate = self
    canvas.isUserInteractionEnabled = false
    addSubview(canvas)
    if RoomPipelines.isReady {
      prepare(RoomPipelines.cached)
    } else {
      DispatchQueue.global(qos: .userInitiated).async { [weak self] in
        let compiled = RoomPipelines.load()
        DispatchQueue.main.async { [weak self] in self?.prepare(compiled) }
      }
    }
  }

  private func prepare(_ compiled: RoomPipelines?) {
    guard let compiled, let commands = compiled.device.makeCommandQueue() else { fail(); return }
    pipeline = compiled
    queue = commands
    canvas.device = compiled.device
    shadows = RoomShadows(device: compiled.device)
    guard shadows != nil else { fail(); return }
    refresh(drawIfUpdated: true)
  }

  private func syncDrawableSize() {
    let scale = max(1, window?.windowScene?.screen.scale ?? traitCollection.displayScale)
    if canvas.contentScaleFactor != scale { canvas.contentScaleFactor = scale }
    guard !bounds.isEmpty else { return }
    let pixelSize = CGSize(
      width: max(1, (bounds.width * scale).rounded()),
      height: max(1, (bounds.height * scale).rounded())
    )
    if canvas.drawableSize != pixelSize { canvas.drawableSize = pixelSize }
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    canvas.frame = bounds
    syncDrawableSize()
    refresh(drawIfUpdated: !drawn)
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    if window == nil {
      transport = nil
      occlusion = nil
      roomTarget = nil
    } else {
      syncDrawableSize()
    }
    refresh(drawIfUpdated: !drawn)
  }

  func configure(_ next: RoomSettings) {
    let climateChanged = settings.time != next.time || settings.season != next.season || settings.still != next.still
    let appearanceChanged = climateChanged || settings.weather != next.weather ||
      settings.lampX != next.lampX || settings.lampY != next.lampY || settings.lampHeight != next.lampHeight ||
      settings.sourceRadius != next.sourceRadius || settings.beam != next.beam ||
      settings.flame != next.flame || settings.openFlame != next.openFlame ||
      settings.effects != next.effects || settings.debug != next.debug ||
      settings.profile != next.profile
    if climateChanged || settings.weather != next.weather { history.invalidate() }
    if climateChanged || next.weather == "off" {
      transition = nil
      climate = nil
    } else if settings.weather != next.weather {
      if let climate, !next.still, lastTick > 0, settings.weather != "off" {
        transition = (climate, CACurrentMediaTime())
      }
      climate = nil
    }
    if settings.profile != next.profile || settings.limit != next.limit {
      history.invalidate()
      quality = RoomQuality(tier: next.profile == "auto" ? Self.sharedAutoTier : 2)
      meter = FrameMeter()
      lastTick = 0
    }
    let resumed = !settings.active && next.active
    settings = next
    refresh(drawIfUpdated: appearanceChanged || resumed || !drawn)
  }

  private var canDraw: Bool {
    !failed && queue != nil && window != nil && !bounds.isEmpty && !pixels.isEmpty
  }

  private func drawImmediately() {
    guard canDraw else { return }
    if inFlight >= 2 {
      needsImmediateFrame = true
      return
    }
    oneShotDraw = true
    canvas.draw()
  }

  private func refresh(drawIfUpdated: Bool = false) {
    let screenRate = window?.windowScene?.screen.maximumFramesPerSecond ?? 60
    let rate = settings.limit > 0 ? min(settings.limit, screenRate) : screenRate
    let activeReady = canDraw && settings.active
    if canvas.preferredFramesPerSecond != rate { canvas.preferredFramesPerSecond = rate }
    let wasPaused = canvas.isPaused
    if !activeReady || wasPaused {
      history.invalidate()
      lastTick = 0
      meter = FrameMeter()
    }
    if activeReady && wasPaused {
      if settings.profile == "auto" {
        quality = RoomQuality(tier: Self.sharedAutoTier)
      }
      qualityWarmupUntil = CACurrentMediaTime() + 1.5
    }
    canvas.isPaused = !activeReady || settings.still
    let shouldDrawNow = (activeReady && (settings.still || !drawn || wasPaused)) || (!activeReady && drawIfUpdated && canDraw)
    if shouldDrawNow {
      drawImmediately()
    } else {
      needsImmediateFrame = false
    }
  }

  private func fail() {
    guard !failed else { return }
    failed = true
    canvas.isPaused = true
    transport = nil
    occlusion = nil
    roomTarget = nil
    onUnavailable([:])
  }

  func submit(_ next: Data, mask nextMask: Data, relief nextRelief: Data, optics nextOptics: Data) {
    guard next.count == 72000, nextMask.count == 18000 || nextMask.count == 36000, nextRelief.count == 18000,
          nextOptics.count == 72000 else { fail(); return }
    let first = pixels.isEmpty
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
    if first || settings.still || !drawn || (!settings.active && changed) {
      refresh(drawIfUpdated: true)
    }
  }

  func mtkView(_ view: MTKView, drawableSizeWillChange size: CGSize) {}

  private var constrained: Bool {
    let process = ProcessInfo.processInfo
    return process.isLowPowerModeEnabled || process.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue
  }

  private func currentClimate(at now: Double) -> RoomClimate {
    if let climate, lastTick > 0, now < nextSample { return climate }
    let seconds = Date().timeIntervalSince1970
    let minute = Int(seconds / 60)
    if minute != lastMinute {
      lastMinute = minute
      let local = Calendar.current.dateComponents([.hour, .minute], from: Date(timeIntervalSince1970: seconds))
      hour = Float(local.hour ?? 12) + Float(local.minute ?? 0) / 60
    }
    let localHour = hour + Float(seconds - Double(minute * 60)) / 3600
    var sample = RoomClimate.sample(seconds: seconds, hour: localHour, time: settings.time,
                                    season: settings.season, mode: settings.weather, still: settings.still)
    if let transition {
      let elapsed = now - transition.start
      if elapsed < 4 {
        sample = sample.transitioning(from: transition.from, elapsed: elapsed)
      } else {
        self.transition = nil
      }
    }
    climate = sample
    nextSample = now + (sample.weather.w > 0 ? 0 : settings.weather == "off" ? 1 : 0.05)
    return sample
  }

  private func uniforms(at now: Double, tier: Int) -> RoomUniforms {
    let climate = currentClimate(at: now)
    let elapsed = RoomClock.now(now)
    lastTick = now
    let effects = opticalMap.effects(settings.effects, tier: tier)
    var lampTint = opticalMap.lampTint
    lampTint.w = settings.openFlame ? 1 : 0
    return RoomUniforms(
      lamp: SIMD4(Float(settings.lampX), Float(settings.lampY), Float(settings.flame), settings.still ? 0 : Float(elapsed)),
      sky: climate.sky,
      weather: climate.weather,
      tuning: SIMD4(settings.still ? 0 : tier == 2 ? 0.64 : 0.35, Float(settings.lampHeight), 22, 8),
      flags: SIMD4(UInt32(tier), effects, 0, UInt32(clamping: settings.debug)),
      lampTint: lampTint, sourceRadius: Float(settings.sourceRadius), beam: Float(settings.beam),
      pulse: Float(settings.pulse), air: climate.air, celestial: climate.celestial)
  }

  private func offscreenTarget(device: MTLDevice, scale: Int) -> MTLTexture? {
    let width = 146 * scale
    let height = 90 * scale
    if let roomTarget, roomTarget.width == width, roomTarget.height == height { return roomTarget }
    let descriptor = MTLTextureDescriptor.texture2DDescriptor(
      pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
    descriptor.storageMode = .private
    descriptor.usage = [.renderTarget, .shaderRead]
    roomTarget = device.makeTexture(descriptor: descriptor)
    return roomTarget
  }

  func draw(in view: MTKView) {
    let isOneShot = oneShotDraw
    oneShotDraw = false
    guard (settings.active || isOneShot), !failed, inFlight < 2, !pixels.isEmpty,
          let pipeline, let shadows, let command = queue?.makeCommandBuffer() else { return }
    if art == nil { art = pipeline.texture(.rgba8Unorm, bytes: pixels) }
    if surfaces == nil { surfaces = pipeline.surfaceTexture(mask: surfaceBytes) }
    if optics == nil { optics = pipeline.texture(.rgba8Unorm, bytes: opticalMap.bytes) }
    guard let art, let surfaces, let optics else { fail(); return }
    let targetFps = view.preferredFramesPerSecond
    if lastTick == 0 {
      if settings.profile == "auto" {
        quality = RoomQuality(tier: constrained ? 0 : Self.sharedAutoTier)
      } else {
        quality.update(profile: settings.profile, constrained: constrained, fps: Double(targetFps), target: targetFps, gpuMs: nil)
      }
    }
    let tier = quality.tier
    let scale = tier == 2 ? 2 : 1
    guard let offscreen = offscreenTarget(device: pipeline.device, scale: scale),
          let presentPass = view.currentRenderPassDescriptor,
          let drawable = view.currentDrawable,
          drawable.texture.width > 0, drawable.texture.height > 0 else { return }
    let now = CACurrentMediaTime()
    if lastTick == 0 || now - lastTick > 0.11 { history.invalidate() }
    var light = uniforms(at: now, tier: tier)
    light.renderScale = UInt32(scale)
    if light.flags.y & 32 != 0 {
      if occlusion == nil { occlusion = RoomOcclusion(device: pipeline.device) }
      guard occlusion?.update(relief, tier: light.flags.x, pipeline: pipeline, command: command,
                              optics: optics, opticsBytes: opticalMap.bytes,
                              surface: surfaces, mask: surfaceBytes.prefix(18000)) == true else { fail(); return }
    } else {
      occlusion = nil
    }
    let size = MemoryLayout<RoomUniforms>.stride
    guard shadows.update(&light, tracing: settings.tracing, pipeline: pipeline, command: command,
                         mask: surfaceBytes, surface: surfaces) else { fail(); return }
    let visibility = shadows.visibility
    if light.flags.y & 4 != 0 {
      if transport == nil { transport = RoomTransport(device: pipeline.device) }
      guard transport?.update(light, pipeline: pipeline, command: command, art: art,
                              surface: surfaces, visibility: visibility, optics: optics) == true else { fail(); return }
    } else {
      transport = nil
    }
    let scenePass = MTLRenderPassDescriptor()
    scenePass.colorAttachments[0].texture = offscreen
    scenePass.colorAttachments[0].loadAction = .dontCare
    scenePass.colorAttachments[0].storeAction = .store
    guard let render = command.makeRenderCommandEncoder(descriptor: scenePass) else { fail(); return }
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
    guard history.capture(offscreen, command: command) else { fail(); return }

    presentPass.colorAttachments[0].loadAction = .dontCare
    presentPass.colorAttachments[0].storeAction = .store
    guard let present = command.makeRenderCommandEncoder(descriptor: presentPass) else { fail(); return }
    var viewport = SIMD2<Float>(Float(drawable.texture.width), Float(drawable.texture.height))
    present.setRenderPipelineState(pipeline.present)
    present.setFragmentTexture(offscreen, index: 0)
    present.setFragmentBytes(&viewport, length: MemoryLayout<SIMD2<Float>>.stride, index: 0)
    present.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
    present.endEncoding()

    drawn = true
    let traced = light.flags.z == 1
    inFlight += 1
    command.addCompletedHandler { [weak self] finished in
      let gpu = finished.gpuEndTime - finished.gpuStartTime
      let error = finished.status == .error
      let time = CACurrentMediaTime()
      DispatchQueue.main.async { [weak self] in
        guard let self else { return }
        self.inFlight -= 1
        if error { self.fail(); return }
        if self.needsImmediateFrame {
          self.needsImmediateFrame = false
          self.drawImmediately()
        }
        guard !self.canvas.isPaused else { return }
        self.meter.record(time: time, gpu: gpu, diagnostics: self.settings.diagnostics) { fps, gpuMs, stats in
          if self.settings.profile != "auto" || time >= self.qualityWarmupUntil || self.constrained {
            self.quality.update(profile: self.settings.profile, constrained: self.constrained, fps: fps, target: targetFps, gpuMs: gpuMs)
            if self.settings.profile == "auto" && !self.constrained {
              Self.sharedAutoTier = self.quality.tier
            }
          }
          if !stats.isEmpty {
            self.onStats(stats.merging(["tier": tier, "targetFps": targetFps, "traced": traced]) { value, _ in value })
          }
        }
      }
    }
    command.present(drawable)
    command.commit()
  }
}
