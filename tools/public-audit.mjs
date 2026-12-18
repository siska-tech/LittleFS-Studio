import { createHash } from 'node:crypto'

const forbiddenPatterns = [
  /[a-z]:[\\/](?:Users|Documents and Settings)[\\/]|\/mnt\/[a-z]\/Users\/|\/home\/[^/\s]+\/|\/tmp\/tmp\.[a-z0-9]+\//i,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:ghp_|github_pat_|gho_|AKIA)[a-z0-9_]{16,}/i,
  /\b(?:usb\s+serial|serialNumber|iSerial)\s*[:=]\s*["'`]?[a-f0-9]{12,}\b/i,
]
export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')

export function auditPublicBytes(path, bytes) {
  const text = bytes.toString('latin1')
  if (forbiddenPatterns.some(pattern => pattern.test(text))) throw new Error('Restricted content in ' + path)
}
