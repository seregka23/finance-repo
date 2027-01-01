import { HttpException, Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { validateRequest } from '../validation/request-dto.js';
import {
  CredentialsDto,
  EmailDto,
  ConfirmDto,
  RecoverDto,
} from './auth.dto.js';
import { PrismaService } from '../database/prisma.service.js';
import type { Identity } from './auth.types.js';
import {
  apiError,
  unauthenticated,
  unavailable,
  invalidCredentials,
} from './auth.errors.js';
import {
  algorithm,
  legacyAlgorithm,
  lifetime,
  randomHex,
  digest,
  passwordHash,
  equal,
} from './auth.crypto.js';

function credentials(body: unknown): {
  email: string;
  password: string;
} {
  const b = validateRequest(CredentialsDto, body);
  if (
    typeof b.email !== 'string' ||
    b.email.length > 254 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(
      b.email,
    ) ||
    typeof b.password !== 'string' ||
    b.password.length < 12 ||
    b.password.length > 128
  )
    throw apiError(400, 'INVALID_INPUT', 'Invalid input');
  return { email: b.email.toLowerCase(), password: b.password };
}
function emailInput(body: unknown): string {
  const b = validateRequest(EmailDto, body);
  if (
    b.email.length > 254 ||
    !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(
      b.email,
    )
  )
    throw apiError(400, 'INVALID_INPUT', 'Invalid input');
  return b.email.toLowerCase();
}
const invalidLink = () => apiError(401, 'INVALID_LINK', 'Invalid link');
interface UserRow {
  id: string;
  email: string;
  passwordAlgorithm: string;
  passwordSalt: string;
  passwordHash: string;
  emailVerifiedAt: number | null;
  registrationPendingSince: number | null;
  tokenHash: string | null;
}
export const AUTH_EMAIL_CONFIG = Symbol('AUTH_EMAIL_CONFIG');
export interface AuthEmailConfig {
  apiKey: string | null;
  from: string | null;
}
@Injectable()
export class AuthService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly prisma: PrismaService,
    @Inject(AUTH_EMAIL_CONFIG)
    private readonly emailConfig: AuthEmailConfig = {
      apiKey: null,
      from: null,
    },
  ) {}
  async verify(token: string): Promise<Identity> {
    if (!/^[a-f0-9]{64}$/.test(token)) throw unauthenticated();
    try {
      const user = await this.prisma.authUser.findFirst({
        where: {
          emailVerifiedAt: { not: null },
          sessions: {
            some: {
              tokenHash: await digest(token),
              expiresAt: { gt: Math.floor(Date.now() / 1000) },
            },
          },
        },
        select: { id: true, email: true },
      });
      if (!user) throw unauthenticated();
      return { subject: `user:${user.id}`, email: user.email };
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  async throttle(email: string, ip: string): Promise<void> {
    if (!ip || ip.length > 128) throw unavailable();
    const now = Math.floor(Date.now() / 1000);
    const keys = [`ip:${await digest(ip)}`, `email:${await digest(email)}`];
    try {
      const update = (key: string) =>
        this.db
          .prepare(
            'INSERT INTO auth_throttles (key, window_start, attempts) VALUES (?, ?, 1) ON CONFLICT(key) DO UPDATE SET attempts=CASE WHEN window_start<=? THEN 1 ELSE attempts+1 END, window_start=CASE WHEN window_start<=? THEN ? ELSE window_start END',
          )
          .bind(key, now, now - 900, now - 900, now);
      const results = await this.db.batch([
        ...keys.map(update),
        ...keys.map((key) =>
          this.db
            .prepare('SELECT attempts FROM auth_throttles WHERE key=?')
            .bind(key),
        ),
        this.db
          .prepare(
            'DELETE FROM auth_throttles WHERE key IN (SELECT key FROM auth_throttles WHERE window_start<=? LIMIT 100)',
          )
          .bind(now - 900),
        this.db
          .prepare(
            'DELETE FROM auth_sessions WHERE token_hash IN (SELECT token_hash FROM auth_sessions WHERE expires_at<=? LIMIT 100)',
          )
          .bind(now),
      ]);
      if (
        results
          .slice(2, 4)
          .some(
            (r, index) =>
              Number(
                (r.results?.[0] as { attempts?: number } | undefined)
                  ?.attempts ?? 999,
              ) > (index === 0 ? 100 : 10),
          )
      )
        throw apiError(429, 'RATE_LIMITED', 'Too many attempts');
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  private async issue(
    email: string,
    purpose: 'register' | 'verify' | 'recover',
    base: string,
    salt: string | null,
    hash: string | null,
    expectedHash: string | null = hash,
    expectedToken: string | null = null,
  ): Promise<string | null> {
    if (!this.emailConfig.apiKey || !this.emailConfig.from)
      throw apiError(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    const token = randomHex(32);
    const tokenHash = await digest(token);
    const browser = purpose === 'recover' ? null : randomHex(32);
    const browserHash = browser ? await digest(browser) : null;
    const now = Math.floor(Date.now() / 1000);
    try {
      const result =
        purpose === 'register' && salt && hash
          ? await this.db
              .prepare(
                `INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,registration_pending_since,token_hash,token_purpose,token_expires_at,browser_hash)
             VALUES (?,?,?,?,?,?,?,?,?,?,?)
             ON CONFLICT(email) DO UPDATE SET password_algorithm=excluded.password_algorithm,password_salt=excluded.password_salt,password_hash=excluded.password_hash,created_at=excluded.created_at,registration_pending_since=excluded.registration_pending_since,token_hash=excluded.token_hash,token_purpose=excluded.token_purpose,token_expires_at=excluded.token_expires_at,browser_hash=excluded.browser_hash
             WHERE auth_users.email_verified_at IS NULL AND auth_users.registration_pending_since IS NOT NULL AND auth_users.password_hash=? AND auth_users.token_hash IS ?`,
              )
              .bind(
                crypto.randomUUID(),
                email,
                algorithm,
                salt,
                hash,
                now,
                now,
                tokenHash,
                purpose,
                now + 900,
                browserHash,
                expectedHash,
                expectedToken,
              )
              .run()
          : await this.db
              .prepare(
                `UPDATE auth_users SET token_hash=?,token_purpose=?,token_expires_at=?,browser_hash=?
             WHERE email=? AND password_hash=? AND token_hash IS ? AND ((?='register' AND email_verified_at IS NULL AND registration_pending_since>? ) OR (?='verify' AND email_verified_at IS NULL AND registration_pending_since IS NULL) OR (?='recover' AND email_verified_at IS NOT NULL AND registration_pending_since IS NULL))`,
              )
              .bind(
                tokenHash,
                purpose,
                now + 900,
                browserHash,
                email,
                expectedHash,
                expectedToken,
                purpose,
                now - 86400,
                purpose,
                purpose,
              )
              .run();
      if (Number(result.meta?.changes ?? 0) !== 1) return null;
      const url = `${base}/#auth=${purpose}&token=${token}`;
      const safeUrl = url
        .replace(/&/g, '&amp;')
        .replace(/"/g, '&quot;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;');
      const action =
        purpose === 'recover' ? 'Reset your password' : 'Confirm your email';
      const response = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${this.emailConfig.apiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: this.emailConfig.from,
          to: [email],
          subject: `Family Finance: ${action}`,
          text: `${action} for Family Finance:\n${url}\n\nIt expires in 15 minutes. If you did not request this, ignore this email.`,
          html: `<p>${action} for Family Finance:</p><p><a href="${safeUrl}" style="display:inline-block;padding:12px 20px;background:#222;color:#fff;text-decoration:none">${action}</a></p><p>${safeUrl}</p><p>It expires in 15 minutes. If you did not request this, ignore this email.</p>`,
        }),
      });
      if (!response.ok) throw new Error('Delivery failed');
      return browser;
    } catch {
      try {
        await this.db
          .prepare(
            'UPDATE auth_users SET token_hash=NULL,token_purpose=NULL,token_expires_at=NULL,browser_hash=NULL WHERE email=? AND token_hash=?',
          )
          .bind(email, tokenHash)
          .run();
      } catch {
        /* fail closed */
      }
      return null;
    }
  }
  private async user(email: string): Promise<UserRow | null> {
    return this.prisma.authUser.findUnique({
      where: { email },
      select: {
        id: true,
        email: true,
        passwordAlgorithm: true,
        passwordSalt: true,
        passwordHash: true,
        emailVerifiedAt: true,
        registrationPendingSince: true,
        tokenHash: true,
      },
    });
  }
  private async checkedCredentials(body: unknown, ip: string) {
    let parsed: { email: string; password: string };
    try {
      parsed = credentials(body);
    } catch (e) {
      await this.throttle('', ip);
      throw e;
    }
    await this.throttle(parsed.email, ip);
    return parsed;
  }
  async register(
    body: unknown,
    ip: string,
    base: string,
  ): Promise<string | null> {
    const { email, password } = await this.checkedCredentials(body, ip);
    if (!this.emailConfig.apiKey || !this.emailConfig.from)
      throw apiError(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    try {
      const user = await this.user(email);
      if (
        user &&
        (user.emailVerifiedAt !== null ||
          user.registrationPendingSince === null)
      )
        return randomHex(32);
      const salt = randomHex(16);
      return (
        (await this.issue(
          email,
          'register',
          base,
          salt,
          await passwordHash(password, salt, algorithm),
          user?.passwordHash ?? null,
          user?.tokenHash ?? null,
        )) ?? randomHex(32)
      );
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  async login(
    body: unknown,
    ip: string,
    base: string,
  ): Promise<
    { email: string; token: string } | { pending: true; browser: string | null }
  > {
    const { email, password } = await this.checkedCredentials(body, ip);
    try {
      const user = await this.user(email);
      const computed = await passwordHash(
        password,
        user?.passwordSalt ?? '00000000000000000000000000000000',
        user?.passwordAlgorithm ?? algorithm,
      );
      if (
        !user ||
        ![algorithm, legacyAlgorithm].includes(user.passwordAlgorithm) ||
        !equal(computed, user.passwordHash)
      )
        throw invalidCredentials();
      if (user.emailVerifiedAt === null) {
        if (
          user.registrationPendingSince !== null &&
          user.registrationPendingSince <= Math.floor(Date.now() / 1000) - 86400
        )
          throw invalidCredentials();
        return {
          pending: true,
          browser: await this.issue(
            email,
            user.registrationPendingSince === null ? 'verify' : 'register',
            base,
            null,
            user.passwordHash,
            user.passwordHash,
            user.tokenHash,
          ),
        };
      }
      const token = randomHex(32);
      const now = Math.floor(Date.now() / 1000);
      const result = await this.db
        .prepare(
          'INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_at) SELECT ?,id,?,? FROM auth_users WHERE id=? AND password_hash=? AND email_verified_at IS NOT NULL',
        )
        .bind(
          await digest(token),
          now + lifetime,
          now,
          user.id,
          user.passwordHash,
        )
        .run();
      if (Number(result.meta?.changes ?? 0) !== 1) throw invalidCredentials();
      await this.db
        .prepare('DELETE FROM auth_throttles WHERE key=?')
        .bind(`email:${await digest(email)}`)
        .run();
      return { email, token };
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  async requestRecovery(
    body: unknown,
    ip: string,
    base: string,
  ): Promise<void> {
    let email: string;
    try {
      email = emailInput(body);
    } catch (e) {
      await this.throttle('', ip);
      throw e;
    }
    await this.throttle(email, ip);
    if (!this.emailConfig.apiKey || !this.emailConfig.from)
      throw apiError(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    try {
      const user = await this.user(email);
      if (user?.emailVerifiedAt != null)
        await this.issue(
          email,
          'recover',
          base,
          null,
          user.passwordHash,
          user.passwordHash,
          user.tokenHash,
        );
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  async confirm(
    body: unknown,
    ip: string,
    browser: string,
  ): Promise<{ email: string; token: string }> {
    const input = validateRequest(ConfirmDto, body);
    if (
      input.password !== undefined &&
      (typeof input.password !== 'string' ||
        input.password.length < 12 ||
        input.password.length > 128)
    )
      throw apiError(400, 'INVALID_INPUT', 'Invalid input');
    if (
      !['register', 'verify'].includes(input.purpose) ||
      !/^[a-f0-9]{64}$/.test(input.token)
    )
      throw invalidLink();
    await this.throttle(`link:${await digest(input.token)}`, ip);
    try {
      const now = Math.floor(Date.now() / 1000);
      const hash = await digest(input.token);
      const challenge = await this.db
        .prepare(
          `SELECT id,email,browser_hash,password_salt,password_hash,password_algorithm FROM auth_users
         WHERE token_hash=? AND token_purpose=? AND token_expires_at>? AND email_verified_at IS NULL
           AND ((?='register' AND registration_pending_since>?) OR (?='verify' AND registration_pending_since IS NULL))`,
        )
        .bind(
          hash,
          input.purpose,
          now,
          input.purpose,
          now - 86400,
          input.purpose,
        )
        .first<{
          id: string;
          email: string;
          browser_hash: string | null;
          password_salt: string;
          password_hash: string;
          password_algorithm: string;
        }>();
      if (!challenge) throw invalidLink();
      const browserMatches =
        /^[a-f0-9]{64}$/.test(browser) &&
        !!challenge.browser_hash &&
        equal(await digest(browser), challenge.browser_hash);
      if (!browserMatches) {
        if (input.password === undefined)
          throw apiError(403, 'PASSWORD_REQUIRED', 'Password required');
        const selected = challenge.password_algorithm;
        if (
          ![algorithm, legacyAlgorithm].includes(selected) ||
          !equal(
            await passwordHash(
              input.password,
              challenge.password_salt,
              selected,
            ),
            challenge.password_hash,
          )
        )
          throw invalidCredentials();
      }
      const id = challenge.id;
      const token = randomHex(32);
      const sessionHash = await digest(token);
      const results = await this.db.batch([
        this.db
          .prepare(
            `INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_at)
           SELECT ?,id,?,? FROM auth_users WHERE id=? AND password_hash=? AND token_hash=? AND token_purpose=? AND token_expires_at>? AND email_verified_at IS NULL
             AND ((?='register' AND registration_pending_since>?) OR (?='verify' AND registration_pending_since IS NULL))`,
          )
          .bind(
            sessionHash,
            now + lifetime,
            now,
            id,
            challenge.password_hash,
            hash,
            input.purpose,
            now,
            input.purpose,
            now - 86400,
            input.purpose,
          ),
        this.db
          .prepare(
            `UPDATE auth_users SET email_verified_at=?,registration_pending_since=NULL,token_hash=NULL,token_purpose=NULL,token_expires_at=NULL,browser_hash=NULL
           WHERE id=? AND password_hash=? AND token_hash=? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash=?)`,
          )
          .bind(now, id, challenge.password_hash, hash, sessionHash),
        this.db
          .prepare(
            'DELETE FROM auth_sessions WHERE user_id=? AND token_hash<>? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash=?)',
          )
          .bind(id, sessionHash, sessionHash),
        this.db
          .prepare(
            'DELETE FROM auth_throttles WHERE key=? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash=?)',
          )
          .bind(`email:${await digest(challenge.email)}`, sessionHash),
      ]);
      if (
        Number(results[0].meta?.changes ?? 0) !== 1 ||
        Number(results[1].meta?.changes ?? 0) !== 1
      )
        throw invalidLink();
      return { email: challenge.email, token };
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (String(e).includes('UNIQUE constraint failed')) throw invalidLink();
      throw unavailable();
    }
  }
  async recover(body: unknown, ip: string): Promise<void> {
    const input = validateRequest(RecoverDto, body);
    if (!/^[a-f0-9]{64}$/.test(input.token)) throw invalidLink();
    if (input.password.length < 12 || input.password.length > 128)
      throw apiError(400, 'INVALID_INPUT', 'Invalid input');
    await this.throttle(`link:${await digest(input.token)}`, ip);
    try {
      const now = Math.floor(Date.now() / 1000);
      const hash = await digest(input.token);
      const salt = randomHex(16);
      const newHash = await passwordHash(input.password, salt, algorithm);
      const result = await this.db
        .prepare(
          `UPDATE auth_users SET password_algorithm=?,password_salt=?,password_hash=?,token_hash=NULL,token_purpose=NULL,token_expires_at=NULL,browser_hash=NULL
           WHERE token_hash=? AND token_purpose='recover' AND token_expires_at>? AND email_verified_at IS NOT NULL AND registration_pending_since IS NULL`,
        )
        .bind(algorithm, salt, newHash, hash, now)
        .run();
      if (Number(result.meta?.changes ?? 0) !== 1) throw invalidLink();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      throw unavailable();
    }
  }
  async logout(token: string): Promise<void> {
    if (!/^[a-f0-9]{64}$/.test(token)) return;
    try {
      await this.prisma.authSession.deleteMany({
        where: { tokenHash: await digest(token) },
      });
    } catch {
      throw unavailable();
    }
  }
}
