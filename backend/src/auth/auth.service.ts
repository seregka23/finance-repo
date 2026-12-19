import { HttpException, Inject, Injectable } from '@nestjs/common';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { validateRequest } from '../validation/request-dto.js';
import { CredentialsDto, EmailDto } from './auth.dto.js';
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
  code?: string;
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
    b.password.length > 128 ||
    (b.code !== undefined &&
      (typeof b.code !== 'string' || !/^[a-f0-9]{32}$/.test(b.code)))
  )
    throw apiError(400, 'INVALID_INPUT', 'Invalid input');
  return { email: b.email.toLowerCase(), password: b.password, code: b.code };
}
interface UserRow {
  id: string;
  email: string;
  passwordAlgorithm: string;
  passwordSalt: string;
  passwordHash: string;
  emailVerifiedAt: number | null;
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
  async requestCode(body: unknown, ip: string): Promise<void> {
    let email: string;
    try {
      const input = validateRequest(EmailDto, body);
      if (
        input.email.length > 254 ||
        !/^[a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)+$/.test(
          input.email,
        )
      )
        throw apiError(400, 'INVALID_INPUT', 'Invalid input');
      email = input.email.toLowerCase();
    } catch (error) {
      await this.throttle('', ip);
      throw error;
    }
    await this.throttle(`code:${email}`, ip);
    if (!this.emailConfig.apiKey || !this.emailConfig.from)
      throw apiError(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    const code = randomHex(16);
    const hash = await digest(`${email}:${code}`);
    const now = Math.floor(Date.now() / 1000);
    try {
      await this.db
        .prepare(
          'DELETE FROM auth_email_challenges WHERE email IN (SELECT email FROM auth_email_challenges WHERE expires_at<=? LIMIT 100)',
        )
        .bind(now)
        .run();
      await this.db
        .prepare(
          'INSERT INTO auth_email_challenges (email,code_hash,expires_at) VALUES (?,?,?) ON CONFLICT(email) DO UPDATE SET code_hash=excluded.code_hash,expires_at=excluded.expires_at',
        )
        .bind(email, hash, now + 600)
        .run();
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
          subject: 'Your verification code',
          text: `Your verification code is: ${code}\n\nIt expires in 10 minutes.`,
        }),
      });
      if (!response.ok) throw new Error('Delivery failed');
    } catch {
      // Do not leave a usable challenge after a failed delivery; preserve newer requests.
      try {
        await this.db
          .prepare(
            'DELETE FROM auth_email_challenges WHERE email=? AND code_hash=?',
          )
          .bind(email, hash)
          .run();
      } catch {
        /* fail closed */
      }
      throw apiError(503, 'AUTH_UNAVAILABLE', 'Authentication is unavailable');
    }
  }
  async authenticate(
    body: unknown,
    ip: string,
    register: boolean,
    recover = false,
  ): Promise<{ email: string; token: string }> {
    let parsed: { email: string; password: string; code?: string };
    try {
      parsed = credentials(body);
    } catch (error) {
      await this.throttle('', ip);
      throw error;
    }
    const { email, password, code } = parsed;
    await this.throttle(email, ip);
    if ((register || recover) && !code)
      throw apiError(400, 'INVALID_INPUT', 'Invalid input');
    try {
      const user: UserRow | null = await this.prisma.authUser.findUnique({
        where: { email },
        select: {
          id: true,
          email: true,
          passwordAlgorithm: true,
          passwordSalt: true,
          passwordHash: true,
          emailVerifiedAt: true,
        },
      });
      if (!register && !recover) {
        if (
          user &&
          ![algorithm, legacyAlgorithm].includes(user.passwordAlgorithm)
        )
          throw invalidCredentials();
        const computed = await passwordHash(
          password,
          user?.passwordSalt ?? '00000000000000000000000000000000',
          user?.passwordAlgorithm ?? algorithm,
        );
        if (!user || !equal(computed, user.passwordHash))
          throw invalidCredentials();
        if (user.emailVerifiedAt === null && !code)
          throw apiError(
            403,
            'EMAIL_VERIFICATION_REQUIRED',
            'Email verification required',
          );
      }
      if (!register && !recover && user?.emailVerifiedAt !== null && code)
        throw invalidCredentials();
      if (
        (register && user) ||
        (recover && (!user || user.emailVerifiedAt === null))
      )
        throw invalidCredentials();
      const id = register ? crypto.randomUUID() : user!.id;
      const token = randomHex(32);
      const tokenHash = await digest(token);
      const now = Math.floor(Date.now() / 1000);
      const needsCode = register || recover || user!.emailVerifiedAt === null;
      const challengeHash = needsCode ? await digest(`${email}:${code}`) : '';
      const challenge =
        'EXISTS (SELECT 1 FROM auth_email_challenges WHERE email=? AND code_hash=? AND expires_at>?)';
      const statements: D1PreparedStatement[] = [];
      let expectedHash = user?.passwordHash ?? '';
      if (needsCode) {
        const salt = randomHex(16);
        expectedHash = await passwordHash(password, salt, algorithm);
        if (register)
          statements.push(
            this.db
              .prepare(
                `INSERT INTO auth_users (id,email,password_algorithm,password_salt,password_hash,created_at,email_verified_at) SELECT ?,?,?,?,?,?,? WHERE ${challenge}`,
              )
              .bind(
                id,
                email,
                algorithm,
                salt,
                expectedHash,
                now,
                now,
                email,
                challengeHash,
                now,
              ),
          );
        else
          statements.push(
            this.db
              .prepare(
                `UPDATE auth_users SET password_algorithm=?,password_salt=?,password_hash=?,email_verified_at=? WHERE id=? AND password_hash=? AND ${recover ? 'email_verified_at IS NOT NULL' : 'email_verified_at IS NULL'} AND ${challenge}`,
              )
              .bind(
                algorithm,
                salt,
                expectedHash,
                now,
                id,
                user!.passwordHash,
                email,
                challengeHash,
                now,
              ),
          );
      }
      // The hash condition prevents a login that raced a password reset from issuing a session.
      statements.push(
        this.db
          .prepare(
            `INSERT INTO auth_sessions (token_hash,user_id,expires_at,created_at) SELECT ?,id,?,? FROM auth_users WHERE id=? AND password_hash=? AND email_verified_at IS NOT NULL${needsCode ? ` AND ${challenge}` : ''}`,
          )
          .bind(
            tokenHash,
            now + lifetime,
            now,
            id,
            expectedHash,
            ...(needsCode ? [email, challengeHash, now] : []),
          ),
      );
      if (needsCode)
        statements.push(
          this.db
            .prepare(
              'DELETE FROM auth_email_challenges WHERE email=? AND code_hash=? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash=?)',
            )
            .bind(email, challengeHash, tokenHash),
        );
      statements.push(
        this.db
          .prepare(
            'DELETE FROM auth_throttles WHERE key=? AND EXISTS (SELECT 1 FROM auth_sessions WHERE token_hash=?)',
          )
          .bind(`email:${await digest(email)}`, tokenHash),
      );
      const results = await this.db.batch(statements);
      const sessionResult = results[needsCode ? 1 : 0];
      if (Number(sessionResult.meta?.changes ?? 0) !== 1)
        throw invalidCredentials();
      return { email, token };
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (String(e).includes('UNIQUE constraint failed: auth_users.email'))
        throw invalidCredentials();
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
