/** Join class names, skipping falsy values. Later classes do not override earlier ones: avoid conflicting utilities. */
export function cn(...parts: Array<string | false | null | undefined>) {
  return parts.filter(Boolean).join(' ')
}
