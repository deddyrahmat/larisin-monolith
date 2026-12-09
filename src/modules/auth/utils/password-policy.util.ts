import { BadRequestAppException } from '../../../core/exceptions/app.exception.js';
import { ErrorCode } from '../../../core/exceptions/error-codes.js';

export const PASSWORD_POLICY = {
  MIN_LENGTH: 8,
  MAX_LENGTH: 72,
  MAX_UTF8_BYTES: 72,
  COMPLEXITY_REGEX: /((?=.*\d)|(?=.*\W+))(?![.\n])(?=.*[A-Z])(?=.*[a-z]).*$/,
} as const;

export interface PasswordPolicyEvaluation {
  valid: boolean;
  minLength: boolean;
  maxLength: boolean;
  withinUtf8ByteLimit: boolean;
  hasUppercase: boolean;
  hasLowercase: boolean;
  hasNumberOrSymbol: boolean;
}

export function evaluatePasswordPolicy(password: string): PasswordPolicyEvaluation {
  const minLength = password.length >= PASSWORD_POLICY.MIN_LENGTH;
  const maxLength = password.length <= PASSWORD_POLICY.MAX_LENGTH;
  const withinUtf8ByteLimit =
    Buffer.byteLength(password, 'utf8') <= PASSWORD_POLICY.MAX_UTF8_BYTES;
  const hasUppercase = /[A-Z]/.test(password);
  const hasLowercase = /[a-z]/.test(password);
  const hasNumberOrSymbol = /[\d\W]/.test(password);

  return {
    valid:
      minLength &&
      maxLength &&
      withinUtf8ByteLimit &&
      hasUppercase &&
      hasLowercase &&
      hasNumberOrSymbol,
    minLength,
    maxLength,
    withinUtf8ByteLimit,
    hasUppercase,
    hasLowercase,
    hasNumberOrSymbol,
  };
}

export function assertStrongPassword(
  password: string,
  errorMessage = 'Kata sandi harus 8-72 karakter, maksimal 72 byte, dan mengandung huruf besar, huruf kecil, serta angka atau simbol.',
): void {
  if (!evaluatePasswordPolicy(password).valid) {
    throw new BadRequestAppException(errorMessage, ErrorCode.BAD_REQUEST);
  }
}
