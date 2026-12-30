// Types of credentials.mjs.
export const PASSWORD_MIN: number
export const PASSWORD_MAX: number
export const SECRET_MIN: number
export const HASH_ALGORITHM: string
export const HASH_COST: number
export const TEMP_PASSWORD_SECONDS: number

export interface PasswordHash {
  hash: string
  salt: string
  algorithm: string
  cost: number
}

export function toHex(bytes: ArrayBuffer | Uint8Array): string
export function passwordLength(password: string): number
export function isUsableSecret(secret: unknown): secret is string
export function hashPassword(secret: string, password: string, saltHex: string, cost: number): Promise<string>
export function newPasswordHash(secret: string, password: string): Promise<PasswordHash>
export function sameDigest(a: string, b: string): boolean
export function throttleKey(secret: string, kind: 'account' | 'source', ...parts: string[]): Promise<string>
export function normaliseLogin(lenderCode: string, email: string): { code: string; email: string }
export function sha256Hex(text: string): Promise<string>
export function newTemporaryPassword(): string
export function newLenderCode(): string
