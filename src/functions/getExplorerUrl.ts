const PATHS = {
  stakeKey: 'stakeKey',
  address: 'address',
  tx: 'transaction',
  pool: 'pool',
  token: 'token',
  policy: 'tokenPolicy',
  drep: 'drep',
} as const

export const getExplorerUrl = (type: keyof typeof PATHS, value: string) => `https://cardanoscan.io/${PATHS[type]}/${value}`
