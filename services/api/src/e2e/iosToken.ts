import { accessTokenKeys, signAccessToken } from '../accounts/tokens'

/** Mints a development-environment iOS access token for an E2E session. */
export const mintIosToken = async (
  accountTokenSecret: string,
  session: { accountId: string; sessionId: string }
): Promise<string> => {
  const keys = await accessTokenKeys({
    ACCOUNT_TOKEN_SECRET: accountTokenSecret,
    APP_ATTEST_ENVIRONMENT: 'development',
  })
  return (
    await signAccessToken(keys!, {
      accountId: session.accountId,
      sessionId: session.sessionId,
      platform: 'ios',
    })
  ).accessToken
}
