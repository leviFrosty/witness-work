import Foundation
import Metal

if RoomPipelines.shared == nil {
  let source = RoomShader.raster + RoomShader.transport + RoomShader.ambient
  _ = try MTLCreateSystemDefaultDevice()!.makeLibrary(source: source, options: nil)
  fatalError("Could not create room pipelines")
}
let pipeline = RoomPipelines.shared!
let device = pipeline.device
if device.supportsFamily(.apple9) && device.supportsRaytracing && pipeline.shadows == nil {
  _ = try device.makeLibrary(source: RoomShader.contact, options: nil)
  fatalError("Could not create hardware shadow pipeline")
}
let queue = device.makeCommandQueue()!
let width = 180, height = 100, receiverRow = 52
let pixels = width * height

struct ShadowScene {
  let shadows = RoomShadows(device: device)!
  let mask: Data
  let surface: MTLTexture

  init(gap: UInt8, covered: Bool) {
    var visible = Data(count: pixels)
    var hidden = Data(count: pixels)
    for column in 0..<width { visible[receiverRow * width + column] = 4 + 90 }
    for row in 20..<receiverRow {
      for column in 0..<90 {
        let index = row * width + column
        visible[index] = covered ? 4 + 98 : 4 + 90 - gap
        if covered { hidden[index] = 4 + 90 - gap }
      }
    }
    mask = covered ? visible + hidden : visible
    surface = pipeline.surfaceTexture(mask: mask)!
  }

  func row(radius: Float, tracing: Bool, tier: UInt32 = 2) -> [SIMD2<UInt8>] {
    var light = RoomUniforms(lamp: SIMD4(90.5, 32.5, 1, 0), sky: SIMD4(1, 0, 0, 83),
                             weather: .zero, tuning: SIMD4(0, 27.5, 0, 0), flags: SIMD4(tier, 1, 0, 0),
                             sourceRadius: radius)
    let command = queue.makeCommandBuffer()!
    precondition(shadows.update(&light, tracing: tracing, pipeline: pipeline, command: command,
                                mask: mask, surface: surface))
    precondition(light.flags.z == (tracing && tier == 2 ? 1 : 0))
    let buffer = device.makeBuffer(length: width * 2, options: .storageModeShared)!
    let copy = command.makeBlitCommandEncoder()!
    copy.copy(from: shadows.visibility, sourceSlice: 0, sourceLevel: 0,
              sourceOrigin: MTLOrigin(x: 0, y: receiverRow, z: 0), sourceSize: MTLSize(width: width, height: 1, depth: 1),
              to: buffer, destinationOffset: 0, destinationBytesPerRow: width * 2, destinationBytesPerImage: width * 2)
    copy.endEncoding()
    command.commit()
    command.waitUntilCompleted()
    precondition(command.status == .completed, String(describing: command.error))
    let values = buffer.contents().bindMemory(to: SIMD2<UInt8>.self, capacity: width)
    return Array(UnsafeBufferPointer(start: values, count: width))
  }
}

func penumbra(_ row: [SIMD2<UInt8>]) -> Int {
  let edge = row[60..<120].map(\.y)
  let umbra = edge.max()!
  precondition(umbra > 0 && edge.min() == 0)
  return edge.filter { $0 > 0 && $0 < umbra }.count
}

let far = ShadowScene(gap: 20, covered: true)
let near = ShadowScene(gap: 3, covered: true)
let legacy = ShadowScene(gap: 20, covered: false)
for tracing in pipeline.shadows == nil ? [false] : [false, true] {
  let point = far.row(radius: 0, tracing: tracing)
  let candle = far.row(radius: 1.6, tracing: tracing)
  let area = far.row(radius: 6, tracing: tracing)
  let contact = near.row(radius: 6, tracing: tracing)
  precondition(point[60].x > 0 && point[60].y > 0)
  precondition(point.map(\.x) == area.map(\.x))
  precondition(penumbra(point) == 0 && penumbra(area) > penumbra(contact))
  precondition(penumbra(candle) > 0 && penumbra(candle) < penumbra(area))
  precondition(area == legacy.row(radius: 6, tracing: tracing))
  precondition(area == far.row(radius: 6, tracing: tracing))
  precondition(area != far.row(radius: 6, tracing: tracing, tier: 1))
  precondition(penumbra(far.row(radius: 6, tracing: tracing, tier: 0)) == 0)
  print("\(tracing ? "Hardware" : "Projected"): contact \(penumbra(contact)) px, far \(penumbra(area)) px")
}
