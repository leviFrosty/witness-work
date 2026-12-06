export async function invalidateCustomerInfoCache(): Promise<void> {}

const BROWSER_APP_USER_ID_KEY = 'revenuecat_user_id'

export function forgetBrowserAppUserId(): void {
  try {
    globalThis.localStorage?.removeItem(BROWSER_APP_USER_ID_KEY)
  } catch {}
}
