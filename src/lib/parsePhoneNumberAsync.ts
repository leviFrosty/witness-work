import type { parsePhoneNumber as ParsePhoneNumber } from 'awesome-phonenumber'

export const parsePhoneNumberAsync = async (
  ...args: Parameters<typeof ParsePhoneNumber>
): Promise<ReturnType<typeof ParsePhoneNumber>> =>
  (await import('awesome-phonenumber')).parsePhoneNumber(...args)
