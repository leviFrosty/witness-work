import Foundation
import QuartzCore

struct FrameMeter {
  private var frames = [Double]()
  private var last = 0.0
  private var start = 0.0
  private var gpuTotal = 0.0
  private var gpuCount = 0
  private var lastCPU: Double?

  private func cpuTime() -> Double? {
    var usage = rusage()
    guard getrusage(RUSAGE_SELF, &usage) == 0 else { return nil }
    return Double(usage.ru_utime.tv_sec + usage.ru_stime.tv_sec) + Double(usage.ru_utime.tv_usec + usage.ru_stime.tv_usec) / 1e6
  }

  mutating func record(time: Double, gpu: Double, diagnostics: Bool, report: (Double, Double?, [String: Any]) -> Void) {
    defer { last = time }
    guard last > 0, time > last, time - last < 1 else {
      start = time
      frames.removeAll(keepingCapacity: true)
      gpuTotal = 0
      gpuCount = 0
      lastCPU = diagnostics ? cpuTime() : nil
      return
    }
    frames.append((time - last) * 1000)
    if gpu > 0 { gpuTotal += gpu * 1000; gpuCount += 1 }
    let elapsed = time - start
    guard elapsed >= 1 else { return }
    let fps = Double(frames.count) / elapsed
    let gpuMs = gpuCount == 0 ? nil : gpuTotal / Double(gpuCount)
    var values = [String: Any]()
    if diagnostics {
      let ordered = frames.sorted()
      values["fps"] = fps
      values["frame"] = 1000 / fps
      values["p99"] = ordered[Int(ceil(Double(ordered.count) * 0.99)) - 1]
      values["history"] = Array(frames.suffix(48))
      values["gpu"] = gpuMs
      if let current = cpuTime() {
        if let previous = lastCPU { values["cpu"] = (current - previous) / elapsed * 100 }
        lastCPU = current
      }
      var info = task_vm_info_data_t()
      var count = mach_msg_type_number_t(MemoryLayout.size(ofValue: info) / MemoryLayout<integer_t>.size)
      let status = withUnsafeMutablePointer(to: &info) { ptr in
        ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) {
          task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), $0, &count)
        }
      }
      if status == KERN_SUCCESS { values["memory"] = Double(info.phys_footprint) / 1048576 }
      values["thermal"] = ProcessInfo.processInfo.thermalState.rawValue
    }
    report(fps, gpuMs, values)
    frames.removeAll(keepingCapacity: true)
    start = time
    gpuTotal = 0
    gpuCount = 0
  }
}
