import { createFileRoute } from '@tanstack/react-router'
import { AndroidPage } from '@/components/landing/android'

export const Route = createFileRoute('/android')({
  component: () => <AndroidPage locale='en-US' />,
})
