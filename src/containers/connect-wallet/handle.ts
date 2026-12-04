import { POLICY_IDS } from '@/constants/common'
import { splitTokenId } from '@/functions/splitTokenId'

const REFERENCE_TOKEN = '100'

/** The shortest ADA Handle among the wallet's assets (`$name`), or '' when it holds none. */
export const resolveAdaHandle = (assets: { unit: string }[] = []): string => {
  const names = assets
    .filter(({ unit }) => unit.startsWith(POLICY_IDS['ADA_HANDLE']))
    .map(({ unit }) => splitTokenId(unit, POLICY_IDS['ADA_HANDLE']))
    .filter(({ tokenName, tokenType }) => !!tokenName && tokenType !== REFERENCE_TOKEN)
    .map(({ tokenName }) => tokenName)
    .sort((a, b) => a.length - b.length || a.localeCompare(b))

  return names.length ? `$${names[0]}` : ''
}
