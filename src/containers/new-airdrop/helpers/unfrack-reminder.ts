/** "Remember for 30 days" on the Before you start prompt. Browser-only: one localStorage expiry, tied to no wallet. */
export const UNFRACK_REMINDER_KEY = 'ada-drop:skip-unfrack-until'
export const UNFRACK_REMINDER_MS = 30 * 24 * 60 * 60 * 1000

// Storage can be missing or blocked; then the prompt simply keeps showing.
export function isUnfrackPromptSkipped(now = Date.now()): boolean {
  try {
    const until = Number(localStorage.getItem(UNFRACK_REMINDER_KEY))
    // an expiry further out than we ever write is not ours
    return until > now && until <= now + UNFRACK_REMINDER_MS
  } catch {
    return false
  }
}

export function skipUnfrackPrompt(now = Date.now()): void {
  try {
    localStorage.setItem(UNFRACK_REMINDER_KEY, String(now + UNFRACK_REMINDER_MS))
  } catch {
    // not remembered
  }
}
