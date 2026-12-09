import { safeJsonParse } from './safeJsonParse'

export interface ExtractedError {
  statusCode: number
  message: string
}

/** A CIP-30 wallet error (`{ code, info }`), or anything carrying one in its `cause` chain. */
const walletInfo = (error: unknown): { code?: number; info?: string } => {
  let current: unknown = error
  for (let depth = 0; current && typeof current === 'object' && depth < 6; depth += 1) {
    const e = current as { code?: unknown; info?: unknown; cause?: unknown }
    if (typeof e.info === 'string' && e.info) return { info: e.info, ...(typeof e.code === 'number' ? { code: e.code } : {}) }
    current = e.cause
  }
  const code = (error as { code?: unknown } | null)?.code
  return typeof code === 'number' ? { code } : {}
}

/** A readable message for any thrown value: an HTTP error, an Error, a raw CIP-30 `{ code, info }`, or a string. */
export const extractError = (error: any): ExtractedError => {
  if (error?.response) {
    const data = error.response.data
    return {
      statusCode: error.response.status,
      message: (typeof data === 'string' ? data : data?.message) || error.message || 'unknown error',
    }
  }

  const wallet = walletInfo(error)
  const own = typeof error === 'string' ? error : typeof error?.message === 'string' ? error.message : ''
  // a wallet's `info` says more than a wrapper's "Failed to sign: [object Object]"
  let message: string =
    wallet.info ?? (own && !own.includes('[object Object]') ? own : wallet.code !== undefined ? `Wallet error ${wallet.code}` : own || 'unknown error')

  if (message.indexOf('[') === 0 && message.indexOf(':') !== -1) {
    // "[Context]: {json}" errors (wallet libraries): keep the part after the label, and its `info` if it is JSON
    const splitted = message.split(':')
    splitted.shift()

    message = splitted.join(':').trim()
    if (message.charAt(message.length - 1) === '.') {
      message = message.slice(0, -1)
    }

    const parsed = message.startsWith('{') ? safeJsonParse<{ info?: unknown }>(message, {}) : {}
    if (typeof parsed.info === 'string' && parsed.info) message = parsed.info
  }

  return {
    statusCode: 500,
    message,
  }
}
