import { clsx, type ClassValue } from "clsx"
import { twMerge } from "tailwind-merge"

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

const EMAIL_LIKE_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** True when the string looks like an email address (accounts sometimes use
 *  the raw email as the display name). */
export function isEmailLike(value?: string | null): boolean {
  return Boolean(value && EMAIL_LIKE_RE.test(value))
}

/**
 * Privacy-safe display: raw email addresses are masked
 * ("monkfatai@gmail.com" → "mo••••@gm•••.com") so screenshots and shared
 * screens never leak the personal address. Non-email names pass through.
 */
export function maskEmail(value?: string | null): string | undefined {
  if (!value) return undefined
  if (!EMAIL_LIKE_RE.test(value)) return value
  const [local, domain] = value.split('@')
  const [domainName, ...tldParts] = domain.split('.')
  const maskedLocal = `${local.slice(0, 2)}••••`
  const maskedDomain = `${domainName.slice(0, 2)}•••${tldParts.length ? `.${tldParts.join('.')}` : ''}`
  return `${maskedLocal}@${maskedDomain}`
}
