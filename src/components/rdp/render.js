// Header is six little-endian u16s: screen size, origin, changed area size.
export function renderDesktop(canvas, api, id, fps, update, fail) {
  let stopped = false,
    timer,
    last = performance.now(),
    painted = 0,
    w = 0,
    h = 0,
    reported = -1
  const ctx = canvas.getContext('2d', { alpha: false })
  const delay = 1000 / Math.max(1, Math.min(fps, 60))
  async function next() {
    const start = performance.now()
    try {
      const buffer = await api.frame(id)
      if (stopped) return
      if (buffer.byteLength) {
        const header = new DataView(buffer)
        const [width, height, x, y, rw, rh] = Array.from({ length: 6 }, (_, i) =>
          header.getUint16(i * 2, true)
        )
        if (buffer.byteLength !== 12 + rw * rh * 4 || x + rw > width || y + rh > height)
          throw Error('画面数据不完整')
        if (canvas.width !== width || canvas.height !== height) {
          canvas.width = width
          canvas.height = height
        }
        ctx.putImageData(new ImageData(new Uint8ClampedArray(buffer, 12), rw, rh), x, y)
        if (w !== width || h !== height) {
          w = width
          h = height
          update(w, h, 0)
        }
        painted++
      }
      const elapsed = performance.now() - last
      if (w && elapsed >= 1000) {
        const actual = Math.round((painted * 1000) / elapsed)
        if (actual !== reported) update(w, h, actual)
        reported = actual
        painted = 0
        last = performance.now()
      }
      timer = setTimeout(next, Math.max(0, delay - (performance.now() - start)))
    } catch (e) {
      if (!stopped) fail(e.message || String(e))
    }
  }
  next()
  return () => {
    stopped = true
    clearTimeout(timer)
  }
}
