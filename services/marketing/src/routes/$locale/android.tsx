import { createFileRoute } from '@tanstack/react-router'
import { AndroidPage } from '@/components/landing/android'
import { localeParam } from '@/lib/route-params'

export const Route = createFileRoute('/$locale/android')({
  loader: ({ params }) => ({ locale: localeParam(params.locale) }),
  component: function LocalizedAndroid() {
    return <AndroidPage locale={Route.useLoaderData().locale} />
  },
})
