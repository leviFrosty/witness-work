import { Address } from '@/types/contact'

export const addressToString = (address?: Address) => {
  if (!address) {
    return ''
  }

  return Object.values(address)
    .map((line) =>
      typeof line === 'string' ? line.replace(/(\r\n|\n|\r)/gm, '') : ''
    )
    .filter((line) => line.length > 0)
    .join(' ')
}
