import type { ComponentProps } from 'react'
import TakeoverHosts from '@/app/takeover/TakeoverHosts'

export default function DeferredTakeoverHosts(
  props: ComponentProps<typeof TakeoverHosts>
) {
  return <TakeoverHosts {...props} />
}
