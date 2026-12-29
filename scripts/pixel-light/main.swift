import Foundation
import Metal

let directory = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
let columns = Int(CommandLine.arguments[2])!
let rows = Int(CommandLine.arguments[3])!
let pipeline = RoomPipelines.shared!
let device = pipeline.device
let queue = device.makeCommandQueue()!
let descriptor = MTLTextureDescriptor.texture2DDescriptor(
  pixelFormat: .bgra8Unorm, width: 146, height: 90, mipmapped: false)
descriptor.storageMode = .shared
descriptor.usage = .renderTarget
let target = device.makeTexture(descriptor: descriptor)!
let pass = MTLRenderPassDescriptor()
pass.colorAttachments[0].texture = target
pass.colorAttachments[0].loadAction = .dontCare
pass.colorAttachments[0].storeAction = .store

func sample(_ name: String) throws {
  func read(_ layer: String) throws -> Data {
    try Data(contentsOf: directory.appendingPathComponent("\(name).\(layer)"))
  }
  let mask = try read("material")
  let combined = try mask + read("underlay")
  let relief = try read("relief")
  let bytes = try read("optics")
  let art = pipeline.texture(.rgba8Unorm, bytes: try read("art"))!
  let surface = pipeline.surfaceTexture(mask: combined)!
  let optics = pipeline.texture(.rgba8Unorm, bytes: bytes)!
  let material = RoomOptics(bytes)
  let shadows = RoomShadows(device: device)!
  let ambient = RoomOcclusion(device: device)!
  let transport = RoomTransport(device: device)!
  var frames = Data()
  func render(_ left: Float, _ top: Float, lamp: Float, moon: Float, effects: UInt32 = 511) {
    autoreleasepool {
      var light = RoomUniforms(lamp: SIMD4(left + 22, top + 8, lamp, 47),
                               sky: SIMD4(moon, 1.12, 0, 83), weather: .zero,
                               tuning: SIMD4(0.64, 16, 22, 8), flags: SIMD4(2, effects, 0, 0))
      light.flags.y = material.effects(Int(light.flags.y), tier: Int(light.flags.x))
      light.lampTint = material.lampTint
      let command = queue.makeCommandBuffer()!
      precondition(ambient.update(relief, tier: light.flags.x, pipeline: pipeline,
                                  command: command, optics: optics, opticsBytes: bytes, surface: surface, mask: mask))
      precondition(shadows.update(&light, tracing: true, pipeline: pipeline,
                                  command: command, mask: combined, surface: surface))
      precondition(transport.update(light, pipeline: pipeline, command: command, art: art,
                                    surface: surface, visibility: shadows.visibility, optics: optics))
      let encoder = command.makeRenderCommandEncoder(descriptor: pass)!
      encoder.setRenderPipelineState(pipeline.color)
      let textures = [art, surface, shadows.visibility, transport.window, transport.candle,
                      ambient.field, optics, transport.emission, art, ambient.geometry ?? surface]
      for (index, texture) in textures.enumerated() {
        encoder.setFragmentTexture(texture, index: index)
      }
      encoder.setFragmentBytes(&light, length: MemoryLayout<RoomUniforms>.stride, index: 0)
      encoder.drawPrimitives(type: .triangle, vertexStart: 0, vertexCount: 3)
      encoder.endEncoding()
      command.commit()
      command.waitUntilCompleted()
      precondition(command.status == .completed, String(describing: command.error))
      var frame = Data(count: 146 * 90 * 4)
      frame.withUnsafeMutableBytes {
        target.getBytes($0.baseAddress!, bytesPerRow: 146 * 4,
                        from: MTLRegionMake2D(0, 0, 146, 90), mipmapLevel: 0)
      }
      frames.append(frame)
    }
  }
  render(0, 0, lamp: 0, moon: 0)
  render(0, 0, lamp: 0, moon: 1)
  for row in 0..<rows {
    for column in 0..<columns {
      render(145 * Float(column) / Float(columns - 1), 89 * Float(row) / Float(rows - 1),
             lamp: 1, moon: 0)
    }
  }
  render(0, 0, lamp: 0, moon: 0, effects: 511 & ~256)
  render(145 * Float(columns / 2) / Float(columns - 1), 89 * Float(rows / 2) / Float(rows - 1),
         lamp: 1, moon: 1)
  try frames.write(to: directory.appendingPathComponent("\(name).bgra"))
}

for name in CommandLine.arguments.dropFirst(4) { try sample(name) }
print(RoomShader.catchlightGain)
