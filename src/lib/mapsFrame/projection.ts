import type {
  EdgePadding,
  LatLng,
  Point,
  Region,
  Size,
  WorldRect,
} from './protocol'

export const MAX_LATITUDE = 85.05112878

const clampLatitude = (latitude: number) =>
  Math.max(-MAX_LATITUDE, Math.min(MAX_LATITUDE, latitude))

export function toWorld({ latitude, longitude }: LatLng): Point {
  const sin = Math.sin((clampLatitude(latitude) * Math.PI) / 180)
  return {
    x: (longitude + 180) / 360,
    y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI),
  }
}

export function fromWorld({ x, y }: Point): LatLng {
  const longitude = x * 360 - 180
  const latitude = (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI

  const wrapped = ((((longitude + 180) % 360) + 360) % 360) - 180
  return { latitude, longitude: wrapped }
}

export function pointFor(
  coordinate: LatLng,
  rect: WorldRect,
  size: Size
): Point {
  const world = toWorld(coordinate)
  let dx = world.x - rect.x
  const offset = dx - rect.width / 2

  if (offset < -0.5 || offset > 0.5) dx -= Math.round(offset)
  return {
    x: (dx / rect.width) * size.width,
    y: ((world.y - rect.y) / rect.height) * size.height,
  }
}

export function coordinateFor(
  point: Point,
  rect: WorldRect,
  size: Size
): LatLng {
  return fromWorld({
    x: rect.x + (point.x / size.width) * rect.width,
    y: rect.y + (point.y / size.height) * rect.height,
  })
}

export function regionFor(rect: WorldRect): Region {
  const center = fromWorld({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  })
  const north = fromWorld({ x: rect.x, y: rect.y }).latitude
  const south = fromWorld({ x: rect.x, y: rect.y + rect.height }).latitude
  return {
    ...center,
    latitudeDelta: north - south,
    longitudeDelta: Math.min(360, rect.width * 360),
  }
}

export function rectFor(region: Region, size: Size): WorldRect {
  const center = toWorld(region)
  const north = toWorld({
    latitude: region.latitude + region.latitudeDelta / 2,
    longitude: region.longitude,
  }).y
  const south = toWorld({
    latitude: region.latitude - region.latitudeDelta / 2,
    longitude: region.longitude,
  }).y
  const spanX = Math.min(1, region.longitudeDelta / 360)
  const spanY = Math.max(south - north, 1e-9)
  const aspect = size.width / Math.max(size.height, 1)

  const width = Math.max(spanX, spanY * aspect)
  const height = width / aspect
  return {
    x: center.x - width / 2,
    y: center.y - height / 2,
    width,
    height,
  }
}

const innerSize = (size: Size, padding: EdgePadding) => ({
  width: size.width - padding.left - padding.right,
  height: size.height - padding.top - padding.bottom,
})

export function viewRect(
  padded: WorldRect,
  size: Size,
  padding: EdgePadding
): WorldRect {
  const inner = innerSize(size, padding)
  if (inner.width <= 0 || inner.height <= 0) return padded
  const scaleX = padded.width / inner.width
  const scaleY = padded.height / inner.height
  return {
    x: padded.x - padding.left * scaleX,
    y: padded.y - padding.top * scaleY,
    width: size.width * scaleX,
    height: size.height * scaleY,
  }
}

export function paddedRect(
  view: WorldRect,
  size: Size,
  padding: EdgePadding
): WorldRect {
  const inner = innerSize(size, padding)
  if (inner.width <= 0 || inner.height <= 0) return view
  const scaleX = view.width / size.width
  const scaleY = view.height / size.height
  return {
    x: view.x + padding.left * scaleX,
    y: view.y + padding.top * scaleY,
    width: inner.width * scaleX,
    height: inner.height * scaleY,
  }
}

export function rectFitting(
  coordinates: LatLng[],
  size: Size,
  padding: EdgePadding,
  minWidth = 1 / 2 ** 19
): WorldRect | null {
  if (coordinates.length === 0) return null
  const points = coordinates.map(toWorld)
  const xs = points.map((p) => p.x)
  const ys = points.map((p) => p.y)
  const minX = Math.min(...xs)
  const maxX = Math.max(...xs)
  const minY = Math.min(...ys)
  const maxY = Math.max(...ys)
  const innerWidth = Math.max(size.width - padding.left - padding.right, 1)
  const innerHeight = Math.max(size.height - padding.top - padding.bottom, 1)

  const scale = Math.max(
    (maxX - minX) / innerWidth,
    (maxY - minY) / innerHeight,
    minWidth / size.width
  )
  const width = scale * size.width
  const height = scale * size.height

  const centerX = (minX + maxX) / 2
  const centerY = (minY + maxY) / 2
  return {
    x: centerX - (padding.left + innerWidth / 2) * scale,
    y: centerY - (padding.top + innerHeight / 2) * scale,
    width,
    height,
  }
}
