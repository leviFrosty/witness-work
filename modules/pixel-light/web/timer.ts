type TimerExtension = {
  TIME_ELAPSED_EXT: number
  GPU_DISJOINT_EXT: number
  QUERY_COUNTER_BITS_EXT: number
}

export function gpuTimer(gl: WebGL2RenderingContext) {
  const extension: TimerExtension | null = gl.getExtension(
    'EXT_disjoint_timer_query_webgl2'
  )
  if (!extension) return
  const { TIME_ELAPSED_EXT, GPU_DISJOINT_EXT, QUERY_COUNTER_BITS_EXT } =
    extension
  if (!gl.getQuery(TIME_ELAPSED_EXT, QUERY_COUNTER_BITS_EXT)) return
  const query = gl.createQuery()
  if (!query) return
  let pending = false
  return {
    begin() {
      let elapsed: number | undefined
      if (pending) {
        if (!gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE)) return
        if (!gl.getParameter(GPU_DISJOINT_EXT)) {
          const nanoseconds = gl.getQueryParameter(query, gl.QUERY_RESULT)
          if (nanoseconds > 0) elapsed = nanoseconds / 1e6
        }
      }
      pending = false
      gl.beginQuery(TIME_ELAPSED_EXT, query)
      return elapsed
    },
    end() {
      if (!pending) gl.endQuery(TIME_ELAPSED_EXT)
      pending = true
    },
    dispose() {
      gl.deleteQuery(query)
    },
  }
}
