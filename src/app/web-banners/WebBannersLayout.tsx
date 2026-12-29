import type { PropsWithChildren } from 'react'
import OfflineUpdateLayout from '@/app/update-required/OfflineUpdateLayout'

export default function WebBannersLayout({ children }: PropsWithChildren) {
  return <OfflineUpdateLayout>{children}</OfflineUpdateLayout>
}
