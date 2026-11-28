import {
  registerDecorator,
  ValidationOptions,
  ValidationArguments,
} from 'class-validator';

const ALLOWED_RELATIVE_PREFIXES = ['/files/', '/uploads/', '/storage/'];

function getAllowedStorageOrigins(): Set<string> {
  const candidates = [
    process.env.ALLOWED_STORAGE_ORIGINS,
    process.env.FILE_GATEWAY_PUBLIC_URL,
    process.env.FILE_GATEWAY_BASE_URL,
    process.env.STORAGE_PUBLIC_URL,
    process.env.NEXT_PUBLIC_STORAGE_URL,
    process.env.CDN_URL,
    'http://127.0.0.1:9000',
    'http://localhost:9000',
    'http://127.0.0.1:8000',
    'http://localhost:8000',
    'http://127.0.0.1:8001',
    'http://localhost:8001',
    'https://cdn.larisin.com',
    'https://cdn.projectsdeddy.my.id',
  ];

  const origins = new Set<string>();
  for (const item of candidates) {
    if (!item) continue;
    for (const part of item.split(',')) {
      const trimmed = part.trim();
      if (!trimmed) continue;
      try {
        origins.add(new URL(trimmed).origin.toLowerCase());
      } catch {
        // Ignore non-URL values
      }
    }
  }
  return origins;
}

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isValidSafeStorageUrl(
  value: unknown,
  options?: { allowUuid?: boolean },
): boolean {
  if (value === null || value === undefined || value === '') {
    return true;
  }
  if (typeof value !== 'string') {
    return false;
  }

  const trimmed = value.trim();
  if (trimmed === '') {
    return true;
  }

  if (options?.allowUuid && UUID_REGEX.test(trimmed)) {
    return true;
  }

  const lower = trimmed.toLowerCase();
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('vbscript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('file:')
  ) {
    return false;
  }

  if (ALLOWED_RELATIVE_PREFIXES.some((prefix) => trimmed.startsWith(prefix))) {
    return !trimmed.includes('..');
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    const allowedOrigins = getAllowedStorageOrigins();
    return allowedOrigins.has(parsed.origin.toLowerCase());
  } catch {
    return false;
  }
}

export function IsSafeStorageUrl(
  validationOptions?: ValidationOptions & { allowUuid?: boolean },
) {
  const allowUuid = validationOptions?.allowUuid;
  return function (object: object, propertyName: string) {
    registerDecorator({
      name: 'isSafeStorageUrl',
      target: object.constructor,
      propertyName,
      options: {
        message: `${propertyName} harus berupa URL penyimpanan file yang sah`,
        ...validationOptions,
      },
      validator: {
        validate(value: unknown, _args: ValidationArguments) {
          return isValidSafeStorageUrl(value, { allowUuid });
        },
      },
    });
  };
}
