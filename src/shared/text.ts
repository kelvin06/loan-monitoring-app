/**
 * Whether a text has something a person can see: a letter, number, punctuation mark or symbol. Some
 * characters are letters or symbols to Unicode and still draw nothing: the default-ignorable fillers
 * and the blank braille pattern.
 */
export function hasVisible(text: string): boolean {
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(text.replace(/[\p{Default_Ignorable_Code_Point}\u2800]/gu, ''))
}
