/**
 * Hardened Client IP Resolution Utility (2026 Cybersecurity Standard)
 *
 * Prevents IP spoofing attacks via client-controlled leftmost X-Forwarded-For,
 * arbitrary True-Client-IP (Cloudflare Enterprise-only), or malformed header strings.
 */

const IPV4_REGEX =
  /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)$/;
const IPV6_REGEX = /^[0-9a-fA-F:]+$/;

export function normalizeIpCandidate(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value || value.length > 64) return null;

  // Strip surrounding IPv6 brackets and optional port: "[::1]:443" -> "::1"
  if (value.startsWith('[')) {
    const endBracket = value.indexOf(']');
    if (endBracket > 1) {
      value = value.slice(1, endBracket);
    }
  } else if (/^\d+\.\d+\.\d+\.\d+:\d+$/.test(value)) {
    // Strip IPv4 port: "203.0.113.10:54321" -> "203.0.113.10"
    value = value.slice(0, value.lastIndexOf(':'));
  }

  // Strip IPv4-mapped IPv6 prefix "::ffff:203.0.113.10" -> "203.0.113.10"
  if (value.toLowerCase().startsWith('::ffff:')) {
    const mapped = value.slice(7);
    if (IPV4_REGEX.test(mapped)) {
      return mapped;
    }
  }

  if (IPV4_REGEX.test(value)) {
    return value;
  }

  // Basic structural IPv6 validation (must contain at least 2 colons, valid hex/colon chars)
  if (value.includes(':') && value.split(':').length >= 3 && IPV6_REGEX.test(value)) {
    return value.toLowerCase();
  }

  return null;
}

function readHeader(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string | undefined {
  if (!headers) return undefined;
  const val = headers[name] ?? headers[name.toLowerCase()];
  if (Array.isArray(val)) return val[0];
  return typeof val === 'string' ? val : undefined;
}

/**
 * Resolve trusted client IP from Fastify/Node request.
 *
 * Precedence:
 * 1. `cf-connecting-ip` (authoritative when deployed behind Cloudflare)
 * 2. `true-client-ip` ONLY if `TRUST_TRUE_CLIENT_IP=true` (Cloudflare Enterprise)
 * 3. `x-real-ip` (set by Nginx / Kong when configured cleanly)
 * 4. Rightmost untrusted hop in `x-forwarded-for` (never leftmost client-controlled hop 0!)
 * 5. Socket/Fastify `request.ip`
 */
export function resolveTrustedClientIp(
  request: {
    headers?: Record<string, string | string[] | undefined>;
    ip?: string;
    socket?: { remoteAddress?: string };
  },
  env: Record<string, string | undefined> = process.env,
): string {
  const cfIp = normalizeIpCandidate(readHeader(request.headers, 'cf-connecting-ip'));
  if (cfIp) return cfIp;

  if (env.TRUST_TRUE_CLIENT_IP === 'true') {
    const trueClientIp = normalizeIpCandidate(
      readHeader(request.headers, 'true-client-ip'),
    );
    if (trueClientIp) return trueClientIp;
  }

  const xRealIp = normalizeIpCandidate(readHeader(request.headers, 'x-real-ip'));
  if (xRealIp) return xRealIp;

  const xff = readHeader(request.headers, 'x-forwarded-for');
  if (xff) {
    const hops = xff
      .split(',')
      .map((part) => normalizeIpCandidate(part))
      .filter((ip): ip is string => Boolean(ip));

    if (hops.length > 0) {
      const trustedHops = Math.max(
        1,
        Number.parseInt(env.TRUSTED_PROXY_HOPS || '1', 10) || 1,
      );
      // Select the IP appended by our outermost trusted reverse proxy (from the right)
      const targetIndex = Math.max(0, hops.length - trustedHops);
      return hops[targetIndex];
    }
  }

  const fastifyIp = normalizeIpCandidate(request.ip);
  if (fastifyIp) return fastifyIp;

  const socketIp = normalizeIpCandidate(request.socket?.remoteAddress);
  if (socketIp) return socketIp;

  return 'unknown';
}
