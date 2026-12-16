import { randomBytes } from "node:crypto";

/**
 * 32 字符去混淆核销码字母表（排除易混淆的 0 / O / 1 / I，32^6 ≈ 10.7 亿组合）
 */
export const CHECKIN_CODE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ" as const;
export const CHECKIN_CODE_LENGTH = 6 as const;
const CHECKIN_CODE_REGEX = /^[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{6}$/;

/**
 * 使用密码学安全随机数按 byte & 31（256 整除 32，零模偏差）生成 6 位去混淆核销码
 */
export function generateCheckinCode(
  bytesProvider: (size: number) => Uint8Array = (size) => randomBytes(size),
): string {
  const bytes = bytesProvider(CHECKIN_CODE_LENGTH);
  let result = "";
  for (let i = 0; i < CHECKIN_CODE_LENGTH; i += 1) {
    result += CHECKIN_CODE_ALPHABET[bytes[i] & 31];
  }
  return result;
}

export function isValidCheckinCode(code: string): boolean {
  return CHECKIN_CODE_REGEX.test(code);
}
