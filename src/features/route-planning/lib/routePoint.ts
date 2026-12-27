import type { Coordinate } from '@/types/contact'

export const routePoint = ({ latitude, longitude }: Coordinate) => ({
  lat: latitude,
  lng: longitude,
})
