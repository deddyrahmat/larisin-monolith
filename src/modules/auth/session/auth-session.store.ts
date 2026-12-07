import { Injectable, Logger } from '@nestjs/common';
import { randomBytes } from 'crypto';
import { RedisService } from '../../notification/service/redis.service.js';

export interface PreAuthSession {
  userId: string;
  passwordVerified: boolean;
}

export interface PendingRegistrationSession {
  name: string;
  email: string;
  passwordHash: string;
}

export interface LoginFailureResult {
  attempts: number;
  isLocked: boolean;
  remainingSeconds: number;
}

export interface RegisterRateLimitResult {
  allowed: boolean;
  remainingSeconds: number;
}

export interface AuthSessionMetadata {
  app: 'b2c-storefront' | 'b2b-portal';
  clientType: 'web' | 'mobile';
  createdAt: number;
  ipAddress?: string;
  userAgent?: string;
}

const ROTATE_REFRESH_TOKEN_SCRIPT = `
local oldKey = KEYS[1]
local newKey = KEYS[2]
local userSessionsKey = KEYS[3]
local rotatedKey = KEYS[4]
local rotatedSetKey = KEYS[5]
local predecessorKey = KEYS[6]
local userId = ARGV[1]
local oldJti = ARGV[2]
local newJti = ARGV[3]
local refreshTtl = tonumber(ARGV[4])
local graceTtl = tonumber(ARGV[5])
local rotatedSetTtl = tonumber(ARGV[6])
local fallbackApp = ARGV[7]
local fallbackClientType = ARGV[8]

local function writeRotatedSession(sourceRaw)
  local metadata = {}
  if sourceRaw and sourceRaw ~= '1' then
    local ok, parsed = pcall(cjson.decode, sourceRaw)
    if ok and type(parsed) == 'table' then metadata = parsed end
  end
  metadata.app = metadata.app or fallbackApp
  metadata.clientType = metadata.clientType or fallbackClientType
  metadata.createdAt = metadata.createdAt or tonumber(ARGV[9])
  local appKey = 'auth:user_app_sessions:' .. userId .. ':' .. metadata.app
  redis.call('SET', newKey, cjson.encode(metadata), 'EX', refreshTtl)
  redis.call('SADD', appKey, newJti)
  redis.call('SREM', appKey, oldJti)
  redis.call('EXPIRE', appKey, refreshTtl)
end

local function preserveSessionGroup(sourceJti)
  local groupId = redis.call('GET', 'auth:session:group:' .. userId .. ':' .. sourceJti)
  if groupId then
    local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
    redis.call('SET', 'auth:session:group:' .. userId .. ':' .. newJti, groupId, 'EX', refreshTtl)
    redis.call('SADD', groupKey, newJti)
    redis.call('EXPIRE', groupKey, refreshTtl)
    redis.call('SADD', 'auth:user_groups:' .. userId, groupId)
    redis.call('EXPIRE', 'auth:user_groups:' .. userId, refreshTtl)
  end
end

if redis.call('EXISTS', oldKey) == 1 then
  local sourceRaw = redis.call('GET', oldKey)
  redis.call('DEL', oldKey)
  redis.call('SET', rotatedKey, newJti, 'EX', graceTtl)
  redis.call('SADD', rotatedSetKey, oldJti)
  redis.call('EXPIRE', rotatedSetKey, rotatedSetTtl)
  redis.call('SET', predecessorKey, oldJti, 'EX', graceTtl)
  writeRotatedSession(sourceRaw)
  redis.call('SADD', userSessionsKey, newJti)
  redis.call('SREM', userSessionsKey, oldJti)
  redis.call('EXPIRE', userSessionsKey, refreshTtl)
  preserveSessionGroup(oldJti)
  return 1
end

local mappedJti = redis.call('GET', rotatedKey)
if mappedJti then
  if redis.call('EXISTS', 'auth:session:' .. userId .. ':' .. mappedJti) == 1 then
    local sourceRaw = redis.call('GET', 'auth:session:' .. userId .. ':' .. mappedJti)
    writeRotatedSession(sourceRaw)
    redis.call('SADD', userSessionsKey, newJti)
    redis.call('EXPIRE', userSessionsKey, refreshTtl)
    redis.call('SET', predecessorKey, oldJti, 'EX', graceTtl)
    local groupId = redis.call('GET', 'auth:session:group:' .. userId .. ':' .. oldJti)
      or redis.call('GET', 'auth:session:group:' .. userId .. ':' .. mappedJti)
    if groupId then
      local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
      redis.call('SET', 'auth:session:group:' .. userId .. ':' .. newJti, groupId, 'EX', refreshTtl)
      redis.call('SADD', groupKey, newJti)
      redis.call('EXPIRE', groupKey, refreshTtl)
      redis.call('SADD', 'auth:user_groups:' .. userId, groupId)
      redis.call('EXPIRE', 'auth:user_groups:' .. userId, refreshTtl)
    end
    return 2
  end

  redis.call('DEL', rotatedKey)
  redis.call('SREM', rotatedSetKey, oldJti)
  return 0
end

return -1
`;

const REVOKE_SESSION_SCRIPT = `
local userId = ARGV[1]
local jti = ARGV[2]
local previousJti = redis.call('GET', KEYS[5])
local raw = redis.call('GET', KEYS[1])
if raw and raw ~= '1' then
  local ok, metadata = pcall(cjson.decode, raw)
  if ok and metadata.app then
    redis.call('SREM', 'auth:user_app_sessions:' .. userId .. ':' .. metadata.app, jti)
  end
end
redis.call('DEL', KEYS[1], KEYS[3], KEYS[5])
redis.call('SREM', KEYS[2], jti)
redis.call('SREM', KEYS[4], jti)
if previousJti then
  redis.call('DEL', 'auth:session:rotated:' .. userId .. ':' .. previousJti)
  redis.call('SREM', KEYS[4], previousJti)
end
return 1
`;

const REVOKE_ALL_SESSIONS_SCRIPT = `
local userId = ARGV[1]
local revokedBefore = ARGV[2]
local refreshTtl = tonumber(ARGV[3])
local sessionIds = redis.call('SMEMBERS', KEYS[1])
local rotatedIds = redis.call('SMEMBERS', KEYS[2])
local groupIds = redis.call('SMEMBERS', KEYS[5])
for _, groupId in ipairs(groupIds) do
  local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
  local groupMembers = redis.call('SMEMBERS', groupKey)
  for _, jti in ipairs(groupMembers) do
    redis.call('DEL', 'auth:session:group:' .. userId .. ':' .. jti)
  end
  redis.call('DEL', groupKey)
end
for _, jti in ipairs(sessionIds) do
  redis.call('DEL', 'auth:session:' .. userId .. ':' .. jti)
  redis.call('DEL', 'auth:session:prev:' .. userId .. ':' .. jti)
  redis.call('DEL', 'auth:session:group:' .. userId .. ':' .. jti)
end
for _, jti in ipairs(rotatedIds) do
  redis.call('DEL', 'auth:session:rotated:' .. userId .. ':' .. jti)
  redis.call('DEL', 'auth:session:group:' .. userId .. ':' .. jti)
end
redis.call('DEL', KEYS[1], KEYS[2], KEYS[3], KEYS[5])
redis.call('DEL',
  'auth:user_app_sessions:' .. userId .. ':b2c-storefront',
  'auth:user_app_sessions:' .. userId .. ':b2b-portal')
redis.call('SET', KEYS[4], revokedBefore, 'EX', refreshTtl)
return 1
`;

const ENSURE_SESSION_GROUP_SCRIPT = `
local userId = ARGV[1]
local jti = ARGV[2]
local targetJti = jti
if redis.call('EXISTS', KEYS[1]) ~= 1 then
  local mappedJti = redis.call('GET', 'auth:session:rotated:' .. userId .. ':' .. jti)
  if not mappedJti or redis.call('EXISTS', 'auth:session:' .. userId .. ':' .. mappedJti) ~= 1 then
    return false
  end
  targetJti = mappedJti
end
local groupRefKey = 'auth:session:group:' .. userId .. ':' .. targetJti
local groupId = redis.call('GET', groupRefKey)
if not groupId then
  groupId = ARGV[3]
  redis.call('SET', groupRefKey, groupId, 'EX', ARGV[4])
end
local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
redis.call('SADD', groupKey, targetJti)
redis.call('EXPIRE', groupKey, ARGV[4])
redis.call('SADD', KEYS[3], groupId)
redis.call('EXPIRE', KEYS[3], ARGV[4])
return groupId
`;

const REVOKE_SESSION_OR_GROUP_SCRIPT = `
local userId = ARGV[1]
local jti = ARGV[2]
local groupId = redis.call('GET', KEYS[6])
local targets = {}
local seen = {}
local revokedCount = 0

if groupId then
  local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
  local members = redis.call('SMEMBERS', groupKey)
  for _, memberJti in ipairs(members) do
    if not seen[memberJti] then
      table.insert(targets, memberJti)
      seen[memberJti] = true
    end
  end
end
if not seen[jti] then
  table.insert(targets, jti)
end

for _, targetJti in ipairs(targets) do
  local sessionKey = 'auth:session:' .. userId .. ':' .. targetJti
  local rotatedKey = 'auth:session:rotated:' .. userId .. ':' .. targetJti
  local predecessorKey = 'auth:session:prev:' .. userId .. ':' .. targetJti
  local groupRefKey = 'auth:session:group:' .. userId .. ':' .. targetJti
  local previousJti = redis.call('GET', predecessorKey)
  local raw = redis.call('GET', sessionKey)
  if raw and raw ~= '1' then
    local ok, metadata = pcall(cjson.decode, raw)
    if ok and metadata.app then
      redis.call('SREM', 'auth:user_app_sessions:' .. userId .. ':' .. metadata.app, targetJti)
    end
  end
  if redis.call('EXISTS', sessionKey) == 1 then
    revokedCount = revokedCount + 1
  end
  redis.call('DEL', sessionKey, rotatedKey, predecessorKey, groupRefKey)
  redis.call('SREM', KEYS[2], targetJti)
  redis.call('SREM', KEYS[4], targetJti)
  if previousJti then
    redis.call('DEL', 'auth:session:rotated:' .. userId .. ':' .. previousJti)
    redis.call('DEL', 'auth:session:group:' .. userId .. ':' .. previousJti)
    redis.call('SREM', KEYS[4], previousJti)
  end
end

if groupId then
  redis.call('DEL', 'auth:session_group:' .. userId .. ':' .. groupId)
  redis.call('SREM', KEYS[5], groupId)
end
return revokedCount
`;

const ACCESS_SESSION_VALID_SCRIPT = `
local revokedBefore = redis.call('GET', KEYS[1]) or ''
local sessionActive = redis.call('EXISTS', KEYS[2])
local mappedJti = redis.call('GET', KEYS[3])
local rotatedTargetActive = 0
if mappedJti then
  rotatedTargetActive = redis.call('EXISTS', 'auth:session:' .. ARGV[1] .. ':' .. mappedJti)
end
return { revokedBefore, sessionActive, rotatedTargetActive }
`;

const REVOKE_APP_SESSIONS_SCRIPT = `
local userId = ARGV[1]
local app = ARGV[2]
local filterClientType = ARGV[3]
local indexKey = KEYS[1]
local jtis = redis.call('SMEMBERS', indexKey)
local revoked = {}
for _, jti in ipairs(jtis) do
  local sessionKey = 'auth:session:' .. userId .. ':' .. jti
  local raw = redis.call('GET', sessionKey)
  if not raw then
    redis.call('SREM', indexKey, jti)
  else
    local metadata = {}
    if raw ~= '1' then
      local ok, parsed = pcall(cjson.decode, raw)
      if ok and type(parsed) == 'table' then metadata = parsed end
    end
    local isMobile = metadata.clientType == 'mobile'
    if filterClientType == '' or
      (filterClientType == 'web' and not isMobile) or
      (filterClientType == 'mobile' and isMobile) then
      table.insert(revoked, jti)
      local predecessorKey = 'auth:session:prev:' .. userId .. ':' .. jti
      local previousJti = redis.call('GET', predecessorKey)
      local groupRefKey = 'auth:session:group:' .. userId .. ':' .. jti
      local groupId = redis.call('GET', groupRefKey)
      redis.call('DEL', sessionKey, predecessorKey, groupRefKey,
        'auth:session:rotated:' .. userId .. ':' .. jti)
      redis.call('SREM', 'auth:user_sessions:' .. userId, jti)
      redis.call('SREM', 'auth:user_rotated:' .. userId, jti)
      if previousJti then
        redis.call('DEL', 'auth:session:rotated:' .. userId .. ':' .. previousJti)
        redis.call('SREM', 'auth:user_rotated:' .. userId, previousJti)
      end
      if groupId then
        local groupKey = 'auth:session_group:' .. userId .. ':' .. groupId
        redis.call('SREM', groupKey, jti)
        if redis.call('SCARD', groupKey) == 0 then
          redis.call('DEL', groupKey)
          redis.call('SREM', 'auth:user_groups:' .. userId, groupId)
        end
      end
      redis.call('SREM', indexKey, jti)
    end
  end
end
return revoked
`;

@Injectable()
export class AuthSessionStore {
  private readonly logger = new Logger(AuthSessionStore.name);
  public static readonly MAX_LOGIN_ATTEMPTS = 5;
  public static readonly ATTEMPT_TTL = 15 * 60; // 15 menit
  public static readonly LOCKOUT_TTL = 15 * 60; // 15 menit
  public static readonly REFRESH_TTL = 30 * 24 * 60 * 60; // 30 hari
  public static readonly PREAUTH_TTL = 300; // 5 menit
  public static readonly PENDING_REG_TTL = 600; // 10 menit
  public static readonly REGISTER_RATE_LIMIT_TTL = 60; // 60 detik
  public static readonly DEFAULT_MAX_REGISTER_PER_MINUTE = 5;
  public static readonly ROTATION_GRACE_TTL = 30; // 30 detik toleransi race condition multi-tab

  constructor(private readonly redis: RedisService) {}

  private attemptKey(email: string): string {
    return `auth:attempts:${email.toLowerCase().trim()}`;
  }

  private lockoutKey(email: string): string {
    return `auth:lockout:${email.toLowerCase().trim()}`;
  }

  private sessionKey(userId: string, jti: string): string {
    return `auth:session:${userId}:${jti}`;
  }

  private userSessionsKey(userId: string): string {
    return `auth:user_sessions:${userId}`;
  }

  private userAppSessionsKey(userId: string, app: string): string {
    return `auth:user_app_sessions:${userId}:${app}`;
  }

  private rotatedSetKey(userId: string): string {
    return `auth:user_rotated:${userId}`;
  }

  private revokedAllBeforeKey(userId: string): string {
    return `auth:revoked_before:${userId}`;
  }

  private rotatedKey(userId: string, oldJti: string): string {
    return `auth:session:rotated:${userId}:${oldJti}`;
  }

  private sessionPredecessorKey(userId: string, newJti: string): string {
    return `auth:session:prev:${userId}:${newJti}`;
  }

  private sessionGroupRefKey(userId: string, jti: string): string {
    return `auth:session:group:${userId}:${jti}`;
  }

  private sessionGroupMembersKey(userId: string, groupId: string): string {
    return `auth:session_group:${userId}:${groupId}`;
  }

  private userGroupsKey(userId: string): string {
    return `auth:user_groups:${userId}`;
  }

  private preAuthKey(email: string): string {
    return `preAuth:${email.toLowerCase().trim()}`;
  }

  private pendingRegKey(email: string): string {
    return `otp:reg:${email.toLowerCase().trim()}`;
  }

  private registerRateLimitKey(ip: string): string {
    return `ratelimit:register:ip:${ip.trim()}`;
  }

  async getLockoutTtl(email: string): Promise<number> {
    try {
      const ttl = await this.redis.ttl(this.lockoutKey(email));
      return ttl > 0 ? ttl : 0;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to check lockout TTL for ${email}: ${message}`);
      return 0;
    }
  }

  async recordFailure(email: string): Promise<LoginFailureResult> {
    const key = this.attemptKey(email);
    const lockoutKey = this.lockoutKey(email);
    try {
      const client = this.redis.getClient();
      const count = await client.incr(key);
      if (count === 1) {
        await client.expire(key, AuthSessionStore.ATTEMPT_TTL);
      }

      if (count >= AuthSessionStore.MAX_LOGIN_ATTEMPTS) {
        await client.set(lockoutKey, '1', 'EX', AuthSessionStore.LOCKOUT_TTL);
        await client.del(key);
        return {
          attempts: count,
          isLocked: true,
          remainingSeconds: AuthSessionStore.LOCKOUT_TTL,
        };
      }

      return {
        attempts: count,
        isLocked: false,
        remainingSeconds: 0,
      };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to record login failure for ${email}: ${message}`);
      return {
        attempts: 1,
        isLocked: false,
        remainingSeconds: 0,
      };
    }
  }

  async clearFailures(email: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      await client
        .pipeline()
        .del(this.attemptKey(email))
        .del(this.lockoutKey(email))
        .exec();
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear login attempts for ${email}: ${message}`);
    }
  }

  async storeRefreshToken(
    userId: string,
    jti: string,
    ttlSeconds: number = AuthSessionStore.REFRESH_TTL,
    sessionGroupId?: string,
    metadata?: AuthSessionMetadata,
  ): Promise<void> {
    try {
      const client = this.redis.getClient();
      const sKey = this.sessionKey(userId, jti);
      const uKey = this.userSessionsKey(userId);
      const sessionMetadata: AuthSessionMetadata = metadata || {
        app: 'b2c-storefront',
        clientType: 'web',
        createdAt: Date.now(),
      };
      const appSessionsKey = this.userAppSessionsKey(userId, sessionMetadata.app);
      const pipeline = client
        .pipeline()
        .set(sKey, JSON.stringify(sessionMetadata), 'EX', ttlSeconds)
        .sadd(uKey, jti)
        .expire(uKey, ttlSeconds)
        .sadd(appSessionsKey, jti)
        .expire(appSessionsKey, ttlSeconds);
      if (sessionGroupId) {
        const groupKey = this.sessionGroupMembersKey(userId, sessionGroupId);
        const groupsKey = this.userGroupsKey(userId);
        pipeline
          .set(this.sessionGroupRefKey(userId, jti), sessionGroupId, 'EX', ttlSeconds)
          .sadd(groupKey, jti)
          .expire(groupKey, ttlSeconds)
          .sadd(groupsKey, sessionGroupId)
          .expire(groupsKey, ttlSeconds);
      }
      const results = await pipeline.exec();
      const pipelineError = results?.find(([error]) => error)?.[0];
      if (pipelineError) throw pipelineError;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to store refresh token for user ${userId}: ${message}`);
      throw err;
    }
  }

  async ensureSessionGroup(
    userId: string,
    sourceJti: string,
    ttlSeconds: number = AuthSessionStore.REFRESH_TTL,
  ): Promise<string | null> {
    try {
      const groupId = randomBytes(16).toString('hex');
      const result = await this.redis.getClient().eval(
        ENSURE_SESSION_GROUP_SCRIPT,
        3,
        this.sessionKey(userId, sourceJti),
        this.sessionGroupRefKey(userId, sourceJti),
        this.userGroupsKey(userId),
        userId,
        sourceJti,
        groupId,
        String(ttlSeconds),
      );
      return typeof result === 'string' && result ? result : null;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to ensure session group for user ${userId}: ${message}`);
      throw err;
    }
  }

  async hasActiveSession(userId: string, jti: string): Promise<boolean> {
    try {
      return (await this.redis.getClient().exists(this.sessionKey(userId, jti))) === 1;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(
        `Failed to verify active session ${jti} for user ${userId}: ${message}`,
      );
      return false;
    }
  }

  async validateAndRotateRefreshToken(
    userId: string,
    oldJti: string,
    newJti: string,
    ttlSeconds: number = AuthSessionStore.REFRESH_TTL,
    app: 'b2c-storefront' | 'b2b-portal' = 'b2c-storefront',
    clientType: 'web' | 'mobile' = 'web',
  ): Promise<boolean> {
    try {
      const client = this.redis.getClient();
      const result = Number(
        await client.eval(
          ROTATE_REFRESH_TOKEN_SCRIPT,
          6,
          this.sessionKey(userId, oldJti),
          this.sessionKey(userId, newJti),
          this.userSessionsKey(userId),
          this.rotatedKey(userId, oldJti),
          this.rotatedSetKey(userId),
          this.sessionPredecessorKey(userId, newJti),
          userId,
          oldJti,
          newJti,
          String(ttlSeconds),
          String(AuthSessionStore.ROTATION_GRACE_TTL),
          String(AuthSessionStore.ROTATION_GRACE_TTL + 5),
          app,
          clientType,
          String(Date.now()),
        ),
      );

      if (result === 1 || result === 2) {
        if (result === 2) {
          this.logger.debug(
            `[TOKEN ROTATION GRACE] Token ${oldJti} diterima dalam grace period untuk user ${userId}; newJti=${newJti} disimpan.`,
          );
        }
        return true;
      }

      if (result === -1) {
        this.logger.warn(
          `[TOKEN THEFT DETECTION] Old refresh token jti=${oldJti} for user=${userId} was already revoked or reused outside grace period. Revoking all sessions.`,
        );
        await this.revokeAllUserSessions(userId);
      }
      return false;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to rotate refresh token for user ${userId}: ${message}`);
      return false;
    }
  }

  async revokeSession(userId: string, jti: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      await client.eval(
        REVOKE_SESSION_SCRIPT,
        5,
        this.sessionKey(userId, jti),
        this.userSessionsKey(userId),
        this.rotatedKey(userId, jti),
        this.rotatedSetKey(userId),
        this.sessionPredecessorKey(userId, jti),
        userId,
        jti,
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to revoke session ${jti} for user ${userId}: ${message}`);
      throw err;
    }
  }

  async revokeSessionOrGroup(userId: string, jti: string): Promise<number> {
    try {
      const client = this.redis.getClient();
      return Number(await client.eval(
        REVOKE_SESSION_OR_GROUP_SCRIPT,
        6,
        this.sessionKey(userId, jti),
        this.userSessionsKey(userId),
        this.rotatedKey(userId, jti),
        this.rotatedSetKey(userId),
        this.userGroupsKey(userId),
        this.sessionGroupRefKey(userId, jti),
        userId,
        jti,
      ));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to revoke session group for user ${userId}: ${message}`);
      throw err;
    }
  }

  async revokeAppSessions(
    userId: string,
    app: 'b2c-storefront' | 'b2b-portal',
    options?: { clientType?: 'web' | 'mobile' },
  ): Promise<string[]> {
    try {
      const result = await this.redis.getClient().eval(
        REVOKE_APP_SESSIONS_SCRIPT,
        1,
        this.userAppSessionsKey(userId, app),
        userId,
        app,
        options?.clientType || '',
      );
      return Array.isArray(result) ? result.map(String) : [];
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to revoke ${app} sessions for user ${userId}: ${message}`);
      throw err;
    }
  }

  async revokeAllUserSessions(userId: string): Promise<void> {
    try {
      const client = this.redis.getClient();
      await client.eval(
        REVOKE_ALL_SESSIONS_SCRIPT,
        5,
        this.userSessionsKey(userId),
        this.rotatedSetKey(userId),
        `refresh:${userId}`,
        this.revokedAllBeforeKey(userId),
        this.userGroupsKey(userId),
        userId,
        String(Math.floor(Date.now() / 1000)),
        String(AuthSessionStore.REFRESH_TTL),
      );
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to revoke all sessions for user ${userId}: ${message}`);
      throw err;
    }
  }

  async isAccessSessionValid(
    userId: string,
    sid?: string,
    iatSec?: number,
  ): Promise<boolean> {
    if (!userId) return false;

    try {
      const client = this.redis.getClient();
      const result = sid
        ? ((await client.eval(
            ACCESS_SESSION_VALID_SCRIPT,
            3,
            this.revokedAllBeforeKey(userId),
            this.sessionKey(userId, sid),
            this.rotatedKey(userId, sid),
            userId,
          )) as [string | null, number | string, number | string])
        : [await client.get(this.revokedAllBeforeKey(userId)), 0, 0];

      const [rawRevokedBefore, rawSessionActive, rawRotatedTargetActive] = result;
      if (sid) {
        return Number(rawSessionActive) === 1 || Number(rawRotatedTargetActive) === 1;
      }
      const revokedBeforeSec = rawRevokedBefore ? Number(rawRevokedBefore) : undefined;
      if (
        typeof revokedBeforeSec === 'number' &&
        Number.isFinite(revokedBeforeSec) &&
        typeof iatSec === 'number' &&
        iatSec <= revokedBeforeSec
      ) {
        return false;
      }

      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to verify access session for user ${userId}: ${message}`);
      return false;
    }
  }

  async setPreAuth(
    email: string,
    payload: PreAuthSession,
    ttlSeconds: number = AuthSessionStore.PREAUTH_TTL,
  ): Promise<void> {
    try {
      await this.redis.set(this.preAuthKey(email), JSON.stringify(payload), ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to set preAuth for ${email}: ${message}`);
    }
  }

  async getPreAuth(email: string): Promise<PreAuthSession | null> {
    try {
      const raw = await this.redis.get(this.preAuthKey(email));
      if (!raw) return null;
      return JSON.parse(raw) as PreAuthSession;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to parse preAuth for ${email}: ${message}`);
      return null;
    }
  }

  async clearPreAuth(email: string): Promise<void> {
    try {
      await this.redis.del(this.preAuthKey(email));
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear preAuth for ${email}: ${message}`);
    }
  }

  // ==========================================
  // Registration Rate Limiting & Pending State
  // ==========================================

  async checkRegisterRateLimit(
    ipAddress?: string,
    maxRequests: number = AuthSessionStore.DEFAULT_MAX_REGISTER_PER_MINUTE,
  ): Promise<RegisterRateLimitResult> {
    const rawIp = ipAddress?.trim();
    if (!rawIp || rawIp === 'unknown' || rawIp === '127.0.0.1' || rawIp === '::1') {
      return { allowed: true, remainingSeconds: 0 };
    }

    const key = this.registerRateLimitKey(rawIp);
    try {
      const client = this.redis.getClient();
      const count = await client.incr(key);
      if (count === 1) {
        await client.expire(key, AuthSessionStore.REGISTER_RATE_LIMIT_TTL);
      }

      if (count > maxRequests) {
        const ttl = await this.redis.ttl(key);
        return {
          allowed: false,
          remainingSeconds: ttl > 0 ? ttl : AuthSessionStore.REGISTER_RATE_LIMIT_TTL,
        };
      }

      return { allowed: true, remainingSeconds: 0 };
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to check register rate limit for IP ${rawIp}: ${message}`);
      return { allowed: true, remainingSeconds: 0 };
    }
  }

  async setPendingRegistration(
    email: string,
    payload: PendingRegistrationSession,
    ttlSeconds: number = AuthSessionStore.PENDING_REG_TTL,
  ): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      await this.redis.set(key, JSON.stringify(payload), ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`Failed to set pending registration for ${email}: ${message}`);
    }
  }

  async getPendingRegistration(email: string): Promise<PendingRegistrationSession | null> {
    const key = this.pendingRegKey(email);
    try {
      const raw = await this.redis.get(key);
      if (!raw) return null;
      return JSON.parse(raw) as PendingRegistrationSession;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to parse pending registration for ${email}: ${message}`);
      return null;
    }
  }

  async refreshPendingRegistrationTtl(
    email: string,
    ttlSeconds: number = AuthSessionStore.PENDING_REG_TTL,
  ): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      const client = this.redis.getClient();
      await client.expire(key, ttlSeconds);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to refresh pending registration TTL for ${email}: ${message}`);
    }
  }

  async clearPendingRegistration(email: string): Promise<void> {
    const key = this.pendingRegKey(email);
    try {
      await this.redis.del(key);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Failed to clear pending registration for ${email}: ${message}`);
    }
  }
}
