import Foundation
import Metal

struct Shot: Decodable {
  let fps: Int
  let viewport: SIMD4<Int>
  let season: String
  let hour: Float
  let mode: String
  let lamp: SIMD4<Float>
  let openFlame: Bool
  let start: Double
  let sourceRadius: Float
  let beam: Float
  let pulse: Float
  let tier: Int?
  let effects: Int?
  let debug: UInt32?
  let still: Bool?
  let firstFrame: Int?

  func climate(_ seconds: Double) -> RoomClimate {
    RoomClimate.sample(seconds: seconds, hour: hour, time: "live", season: season, mode: mode, still: still ?? false)
  }

  func epoch() -> Double {
    let anchor = 1_767_225_600.0 + Double(hour) * 3600
    guard mode == "thunder", still != true else { return anchor }
    var peak: Float = 0
    var strike = anchor
    for frame in 0..<(60 * fps) {
      let seconds = anchor + Double(frame) / Double(fps)
      let flash = climate(seconds).weather.w
      if flash > peak { peak = flash; strike = seconds }
    }
    precondition(peak > 0, "No lightning found in the sampled minute")
    return strike - 1
  }
}

let shot = try JSONDecoder().decode(Shot.self, from: Data(CommandLine.arguments[1].utf8))
let epoch = shot.epoch()
let tier = shot.tier ?? 2
precondition((0...2).contains(tier) && shot.fps > 0)
let scale = tier == 2 ? 2 : 1
let width = shot.viewport.z * scale, height = shot.viewport.w * scale
let layers = FileHandle.standardInput.readDataToEndOfFile()
let pixels = 180 * 100
let channelsPerFrame = 11
let frameCount = layers.count / (pixels * channelsPerFrame)
precondition(frameCount > 0 && layers.count == frameCount * pixels * channelsPerFrame)

guard let pipeline = RoomPipelines.shared, pipeline.shadows != nil else {
  fatalError("Capture requires the production Metal pipelines and hardware ray tracing")
}
let device = pipeline.device
let queue = device.makeCommandQueue()!
let shadows = RoomShadows(device: device)!
let ambient = RoomOcclusion(device: device)!
let transport = RoomTransport(device: device)!
let history = RoomHistory()
var previous: (art: Data, mask: Data, relief: Data, optics: Data)?
let descriptor = MTLTextureDescriptor.texture2DDescriptor(
  pixelFormat: .bgra8Unorm, width: width, height: height, mipmapped: false)
descriptor.storageMode = .shared
descriptor.usage = .renderTarget
let target = device.makeTexture(descriptor: descriptor)!
let pass = MTLRenderPassDescriptor()
pass.colorAttachments[0].texture = target
pass.colorAttachments[0].loadAction = .dontCare
pass.colorAttachments[0].storeAction = .store

func render(_ frame: Int) {
  let base = frame * channelsPerFrame
  func layer(_ channels: Range<Int>) -> Data {
    layers.subdata(in: ((base + channels.lowerBound) * pixels)..<((base + channels.upperBound) * pixels))
  }
  let mask = layer(4..<5), relief = layer(5..<6), bytes = layer(6..<10)
  let combined = mask + layer(10..<11)
  let colors = layer(0..<4)
  let art = pipeline.texture(.rgba8Unorm, bytes: colors)!
  let surface = pipeline.surfaceTexture(mask: combined)!
  let optics = pipeline.texture(.rgba8Unorm, bytes: bytes)!
  let material = RoomOptics(bytes)
  let still = shot.still ?? false
  let elapsed = Double((shot.firstFrame ?? 0) + (still ? 0 : frame)) / Double(shot.fps)
  let climate = shot.climate(epoch + elapsed)
  let effects = material.effects(shot.effects ?? 8191, tier: tier)
  var light = RoomUniforms(
    lamp: SIMD4(shot.lamp.x, shot.lamp.y, shot.lamp.z, still ? 0 : Float(shot.start + elapsed)),
    sky: climate.sky, weather: climate.weather,
    tuning: SIMD4(still ? 0 : tier == 2 ? 0.64 : 0.35, shot.lamp.w, Float(shot.viewport.x), Float(shot.viewport.y)),
    flags: SIMD4(UInt32(tier), effects, 0, shot.debug ?? 0), lampTint: material.lampTint)
  light.lampTint.w = shot.openFlame ? 1 : 0
  light.air = climate.air
  light.celestial = climate.celestial
  light.sourceRadius = shot.sourceRadius
  light.beam = shot.beam
  light.pulse = shot.pulse
  light.renderScale = UInt32(scale)

  let command = queue.makeCommandBuffer()!
  let maskChanged = previous?.mask != combined
  let artChanged = previous?.art != colors
  let opticsChanged = previous?.optics != bytes
  if maskChanged || artChanged || opticsChanged || previous?.relief != relief { history.invalidate() }
  if maskChanged { shadows.invalidate() }
  if maskChanged || (artChanged && RoomTransport.reflectanceChanged(previous?.art ?? Data(), colors, mask: mask)) {
    transport.invalidate()
  } else if opticsChanged {
    transport.invalidateEmission()
  }
  previous = (colors, combined, relief, bytes)
  precondition(ambient.update(relief, tier: light.flags.x, pipeline: pipeline,
                              command: command, optics: optics, opticsBytes: bytes, surface: surface, mask: mask))
  precondition(shadows.update(&light, tracing: true, pipeline: pipeline,
                              command: command, mask: combined, surface: surface))
  precondition(light.flags.z == (tier == 2 && effects & 1 != 0 ? 1 : 0), "Unexpected shadow backend")
  let bounce = effects & 4 != 0
  if bounce {
    precondition(transport.update(light, pipeline: pipeline, command: command, art: art,
                                  surface: surface, visibility: shadows.visibility, optics: optics))
  }
  let encoder = command.makeRenderCommandEncoder(descriptor: pass)!
  encoder.setRenderPipelineState(pipeline.color)
  let textures = [art, surface, shadows.visibility, bounce ? transport.window : art, bounce ? transport.candle : art,
                  ambient.field, optics, bounce ? transport.emission : art]
  for (index, texture) in textures.enumerated() {
    encoder.setFragmentTexture(texture, index: index)
  }
  encoder.setFragmentTexture(ambient.geometry ?? surface, index: 9)
  history.bind(&light, target: target, fallback: art, encoder: encoder)
  encoder.setFragmentBytes(&light, length: MemoryLayout<RoomUniforms>.stride, index: 0)
  encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
  encoder.endEncoding()
  precondition(history.capture(target, command: command))
  command.commit()
  command.waitUntilCompleted()
  precondition(command.status == .completed, String(describing: command.error))
  var output = Data(count: width * height * 4)
  output.withUnsafeMutableBytes {
    target.getBytes($0.baseAddress!, bytesPerRow: width * 4,
                    from: MTLRegionMake2D(0, 0, width, height), mipmapLevel: 0)
  }
  FileHandle.standardOutput.write(output)
}

for frame in 0..<frameCount {
  autoreleasepool { render(frame) }
}
