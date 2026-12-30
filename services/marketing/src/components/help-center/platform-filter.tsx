'use client'
import { useEffect, useState } from 'react'
import type { HelpPlatform } from '@/lib/help-center/types'

export type PlatformChoice = HelpPlatform | 'all'

const STORAGE_KEY = 'ww-help-platform'

function currentPlatform(): PlatformChoice {
  if (typeof document === 'undefined') return 'all'
  const value = document.documentElement.getAttribute('data-ww-platform')
  return value === 'ios' || value === 'android' || value === 'web'
    ? value
    : 'all'
}

export type DeviceLabels = {
  label: string
  allLabel: string
  webLabel: string
}

export default function PlatformFilter({
  label,
  allLabel,
  webLabel,
  onChange,
}: DeviceLabels & { onChange?: (platform: PlatformChoice) => void }) {
  const [platform, setPlatform] = useState<PlatformChoice | null>(null)
  useEffect(() => {
    const choice = currentPlatform()
    setPlatform(choice)
    onChange?.(choice)
  }, [onChange])

  const choose = (choice: PlatformChoice) => {
    setPlatform(choice)
    onChange?.(choice)
    document.documentElement.setAttribute('data-ww-platform', choice)
    try {
      localStorage.setItem(STORAGE_KEY, choice)
    } catch {}
  }

  const options: { value: PlatformChoice; label: string }[] = [
    { value: 'all', label: allLabel },
    { value: 'ios', label: 'iOS' },
    { value: 'android', label: 'Android' },
    { value: 'web', label: webLabel },
  ]

  return (
    <div className='flex max-w-full items-center justify-center gap-3'>
      <span className='hidden text-sm text-[var(--ww-muted)] sm:block'>
        {label}
      </span>
      <div
        role='radiogroup'
        aria-label={label}
        className='ww-segmented ww-platform'
      >
        {options.map((option) => (
          <label key={option.value} data-platform-option={option.value}>
            <input
              className='sr-only'
              type='radio'
              name='platform'
              value={option.value}
              checked={platform === option.value}
              onChange={() => choose(option.value)}
            />
            {option.label}
          </label>
        ))}
      </div>
    </div>
  )
}
