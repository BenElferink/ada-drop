// Opaque keyset cursors: base64url of a JSON array of strings (the last row's sort key).

export class BadRequestError extends Error {}

export const encodeCursor = (parts: string[]): string => Buffer.from(JSON.stringify(parts), 'utf8').toString('base64url')

export const decodeCursor = (cursor: string, length: number): string[] => {
  let parts: unknown
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
  } catch {
    throw new BadRequestError('Invalid cursor')
  }
  if (!Array.isArray(parts) || parts.length !== length || !parts.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 256)) {
    throw new BadRequestError('Invalid cursor')
  }
  return parts as string[]
}
