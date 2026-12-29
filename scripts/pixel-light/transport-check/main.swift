import Foundation
import Metal

let pipeline = RoomPipelines.shared!
let device = pipeline.device
let queue = device.makeCommandQueue()!
let width = 180, height = 100
let pixels = width * height
let visibility = pipeline.texture(.rg8Unorm, bytes: Data(count: pixels * 2))!
var opticalBytes = Data(count: pixels * 4)
opticalBytes[(20 * width + 30) * 4] = 255
let optics = pipeline.texture(.rgba8Unorm, bytes: opticalBytes)!
let single = RoomTransport(device: device, secondBounce: false)!
let double = RoomTransport(device: device)!

struct Scene {
  let art: MTLTexture
  let surface: MTLTexture
  var light: RoomUniforms

  init(pane: Bool = true, lamp: Float = 0, sealed: Bool = false, tier: UInt32 = 2,
       reflector: SIMD4<UInt8> = SIMD4(255, 32, 32, 255)) {
    var paint = Array(repeating: SIMD4<UInt8>(0, 0, 0, 255), count: pixels)
    var mask = Data(count: pixels)
    for row in 0..<height {
      for column in 0..<width {
        let index = row * width + column
        if pane && row < 4 && (10..<55).contains(column) { mask[index] = 2 }
        if (8..<40).contains(row) && column == 64 {
          mask[index] = 81
          paint[index] = reflector
        }
        if row == 40 && (sealed || column < 55) {
          mask[index] = 80
          paint[index] = SIMD4(repeating: 255)
        }
      }
    }
    art = pipeline.texture(.rgba8Unorm, bytes: paint.withUnsafeBytes { Data($0) })!
    surface = pipeline.texture(.r8Uint, bytes: mask)!
    light = RoomUniforms(lamp: SIMD4(29, 24, lamp, 0), sky: SIMD4(pane ? 1 : 0, 0, 0, 83),
                         weather: .zero, tuning: SIMD4(0, 16, 0, 0), flags: SIMD4(tier, 4, 0, 0))
  }

  func encode(_ transport: RoomTransport, command: MTLCommandBuffer) {
    precondition(transport.update(light, pipeline: pipeline, command: command, art: art,
                                  surface: surface, visibility: visibility, optics: optics))
  }

  func read(_ transport: RoomTransport, field: KeyPath<RoomTransport, MTLTexture> = \.window,
            invalidate: Bool = true) -> [SIMD3<Float>] {
    if invalidate { transport.invalidate() }
    let command = queue.makeCommandBuffer()!
    encode(transport, command: command)
    let stride = MemoryLayout<SIMD4<Float16>>.stride
    let buffer = device.makeBuffer(length: pixels * stride, options: .storageModeShared)!
    let copy = command.makeBlitCommandEncoder()!
    copy.copy(from: transport[keyPath: field], sourceSlice: 0, sourceLevel: 0,
              sourceOrigin: MTLOrigin(), sourceSize: MTLSize(width: width, height: height, depth: 1),
              to: buffer, destinationOffset: 0, destinationBytesPerRow: width * stride,
              destinationBytesPerImage: pixels * stride)
    copy.endEncoding()
    finish(command)
    let samples = buffer.contents().bindMemory(to: SIMD4<Float16>.self, capacity: pixels)
    return (0..<pixels).map { index in
      let value = samples[index]
      return SIMD3(Float(value.x), Float(value.y), Float(value.z))
    }
  }
}

func finish(_ command: MTLCommandBuffer) {
  command.commit()
  command.waitUntilCompleted()
  precondition(command.status == .completed, String(describing: command.error))
}

func checkContact() {
  let occlusion = RoomOcclusion(device: device)!
  let index = 50 * width + 90
  let relief = Data(repeating: 128, count: pixels)
  var tags = Data(count: pixels * 4)
  tags[index * 4 + 3] = 1
  tags[(index + 1) * 4 + 3] = 3
  let materials = pipeline.texture(.rgba8Unorm, bytes: tags)!
  var mask = Data(count: pixels)
  mask[index] = 1

  func contact(at baseline: UInt8, tier: UInt32) -> UInt8 {
    mask[index + 1] = baseline + 4
    let command = queue.makeCommandBuffer()!
    let surface = pipeline.texture(.r8Uint, bytes: mask)!
    precondition(occlusion.update(relief, tier: tier, pipeline: pipeline, command: command,
                                  optics: materials, opticsBytes: tags, surface: surface, mask: mask))
    let buffer = device.makeBuffer(length: pixels, options: .storageModeShared)!
    let copy = command.makeBlitCommandEncoder()!
    copy.copy(from: occlusion.field, sourceSlice: 0, sourceLevel: 0, sourceOrigin: MTLOrigin(),
              sourceSize: MTLSize(width: width, height: height, depth: 1), to: buffer,
              destinationOffset: 0, destinationBytesPerRow: width, destinationBytesPerImage: pixels)
    copy.endEncoding()
    finish(command)
    return buffer.contents().load(fromByteOffset: index, as: UInt8.self)
  }

  for tier: UInt32 in 0...2 {
    let near = contact(at: 83, tier: tier)
    let middle = contact(at: 76, tier: tier)
    precondition(near > middle && middle > 0)
    precondition(contact(at: 64, tier: tier) == 0)
    precondition(contact(at: 83, tier: tier) == near)
  }
}

checkContact()

func receiver(_ field: [SIMD3<Float>]) -> SIMD3<Float> {
  var sum = SIMD3<Float>.zero
  for row in 41..<49 {
    for column in 55..<63 { sum += field[row * width + column] }
  }
  return sum / 64
}

let open = Scene()
let firstBounce = open.read(single)
let red = open.read(double)
let blue = Scene(reflector: SIMD4(32, 32, 255, 255)).read(double)
print("Window around corner: first \(receiver(firstBounce)), second red \(receiver(red)), blue \(receiver(blue))")
precondition(receiver(firstBounce) == .zero)
precondition(receiver(red).x > 0.0001 && receiver(red).x > 4 * receiver(red).z)
precondition(receiver(blue).z > 0.0001 && receiver(blue).z > 4 * receiver(blue).x)
precondition(open.read(double) == red)
let dark = Scene(pane: false)
let sealed = Scene(lamp: 1, sealed: true)
let mixed = Scene(lamp: 1)
var medium = mixed
medium.light.flags.x = 1
precondition(mixed.read(double) == red)
for (name, field) in [("Window", \RoomTransport.window), ("Lamp", \RoomTransport.candle)] {
  precondition(dark.read(single, field: field).allSatisfy { $0 == .zero })
  precondition(dark.read(double, field: field).allSatisfy { $0 == .zero })
  let blocked = sealed.read(double, field: field)
  precondition(blocked.prefix(40 * width).contains { $0.max() > 0.01 })
  precondition(blocked.dropFirst(41 * width).allSatisfy { $0 == .zero })
  precondition(mixed.read(double, field: field).contains { $0.max() > 0.01 })
  precondition(medium.read(single, field: field) == medium.read(double, field: field, invalidate: false))
  let first = mixed.read(single, field: field)
  let second = mixed.read(double, field: field, invalidate: false)
  let delta = zip(first, second).map { $1 - $0 }
  let peak = delta.map { $0.max() }.max()!
  print("\(name) peak added radiance: \(peak)")
  precondition(peak > 0.001 && peak <= 0.451 && delta.allSatisfy { $0.min() >= 0 })
}

var emitting = mixed
emitting.light.flags.y |= 256
let emitted = emitting.read(single, field: \.emission)
precondition(emitted.contains { $0.x > 0.01 })
precondition(emitting.read(double, field: \.emission) == emitted)
emitting.light.lamp.x += 10
precondition(emitting.read(double, field: \.emission, invalidate: false) == emitted)

func measure(_ transport: RoomTransport, cached: Bool) -> Double {
  let samples = (0..<25).map { _ in
    let command = queue.makeCommandBuffer()!
    for _ in 0..<8 {
      if !cached { transport.invalidate() }
      mixed.encode(transport, command: command)
    }
    finish(command)
    return (command.gpuEndTime - command.gpuStartTime) * 1000 / 8
  }
  return samples.sorted()[samples.count / 2]
}

print("\(device.name) median GPU ms per solve: first \(measure(single, cached: false)), second \(measure(double, cached: false)), cached \(measure(double, cached: true))")
