// Password hashing, keyed throttle keys and random values. Plain JavaScript so that the Worker and the
// owner scripts in scripts/ (run by Node) share one implementation. Web Crypto only. Types: credentials.d.mts.

export const PASSWORD_MIN = 10
export const PASSWORD_MAX = 128
export const SECRET_MIN = 32

/** Names the whole scheme, pepper included: PBKDF2 over HMAC-SHA256(pepper key, password). */
export const HASH_ALGORITHM = 'pbkdf2-sha256+hmac-sha256-pepper-v1'
export const HASH_COST = 100000
export const TEMP_PASSWORD_SECONDS = 7 * 24 * 60 * 60

const encoder = new TextEncoder()

export function toHex(bytes) {
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, '0')).join('')
}

function fromHex(hex) {
  return Uint8Array.from(hex.match(/../g) ?? [], (pair) => Number.parseInt(pair, 16))
}

/** Characters as a person counts them (code points), not UTF-16 units. */
export function passwordLength(password) {
  return [...password].length
}

export function isUsableSecret(secret) {
  return typeof secret === 'string' && secret.length >= SECRET_MIN
}

async function hmac(key, message) {
  const imported = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', imported, encoder.encode(message))
}

/** A separate key per purpose, so the pepper and the lockout keys never share one. */
async function deriveKey(secret, purpose) {
  if (!isUsableSecret(secret)) throw new Error('APP_SECRET is missing or too short')
  return hmac(encoder.encode(secret), `loan-app/${purpose}/v1`)
}

export async function hashPassword(secret, password, saltHex, cost) {
  const peppered = await hmac(await deriveKey(secret, 'password-pepper'), password)
  const material = await crypto.subtle.importKey('raw', peppered, 'PBKDF2', false, ['deriveBits'])
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', hash: 'SHA-256', salt: fromHex(saltHex), iterations: cost },
    material,
    256,
  )
  return toHex(bits)
}

/** The password columns of `accounts` for a new password, with a new random salt. */
export async function newPasswordHash(secret, password) {
  const salt = toHex(crypto.getRandomValues(new Uint8Array(16)))
  return {
    hash: await hashPassword(secret, password, salt, HASH_COST),
    salt,
    algorithm: HASH_ALGORITHM,
    cost: HASH_COST,
  }
}

/** Compares two hex digests without stopping at the first difference. */
export function sameDigest(a, b) {
  let difference = a.length ^ b.length
  for (let i = 0; i < a.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return difference === 0
}

/** The stored key of a lockout counter. `parts` is (lender code, email) or (source address). */
export async function throttleKey(secret, kind, ...parts) {
  return toHex(await hmac(await deriveKey(secret, 'sign-in-throttle'), JSON.stringify([kind, ...parts])))
}

/** The one way a lender code and an email are written before they are keyed or looked up. */
export function normaliseLogin(lenderCode, email) {
  return { code: lenderCode.trim().toUpperCase(), email: email.trim().toLowerCase() }
}

export async function sha256Hex(text) {
  return toHex(await crypto.subtle.digest('SHA-256', encoder.encode(text)))
}

/** A random string over `alphabet`, without favouring any of its characters. */
function randomString(alphabet, length, drawn) {
  const limit = 256 - (256 % alphabet.length) // bytes above this would favour some characters
  let chars = ''
  while (chars.length < length) {
    for (const byte of crypto.getRandomValues(new Uint8Array(drawn))) {
      if (byte < limit && chars.length < length) chars += alphabet[byte % alphabet.length]
    }
  }
  return chars
}

/** A lender code: 6 characters without I, L, O, 0 and 1. The database refuses one already in use. */
export function newLenderCode() {
  return randomString('ABCDEFGHJKMNPQRSTUVWXYZ23456789', 6, 12)
}

/** 16 characters that are hard to misread (about 79 bits), shown once to whoever creates the account. */
export function newTemporaryPassword() {
  const chars = randomString('abcdefghjkmnpqrstuvwxyz23456789', 16, 32)
  return chars.match(/.{4}/g).join('-')
}
