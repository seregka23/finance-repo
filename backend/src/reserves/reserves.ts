import {
  CreateReserveDto,
  ReserveMovementDto,
  ReserveMovementQueryDto,
  ReserveCursorDto,
  UpdateReserveDto,
} from './reserves.dto.js';
import { validateRequest } from '../validation/request-dto.js';
import { CurrentIdentity } from '../auth/current-identity.decorator.js';
import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Injectable,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { apiError, unavailable } from '../auth/auth.errors.js';
import type { Identity } from '../auth/auth.types.js';
import { DATABASE } from '../database/database.tokens.js';
import type { Database } from '../database/database.types.js';
import { PrismaService } from '../database/prisma.service.js';
import { Prisma } from '../generated/prisma/client.js';
import { householdDateForInstant, validateDate } from '../finance/calendar.js';
import { parseMinor } from '../finance/money.js';

const reserveWriteRejected = Symbol('reserve write rejected');
const invalid = () => apiError(400, 'INVALID_INPUT', 'Invalid input');
const inactiveReserve = () =>
  apiError(409, 'RESERVE_NOT_ELIGIBLE', 'Reserve is not eligible');
const inactiveAccount = () =>
  apiError(409, 'ACCOUNT_NOT_ELIGIBLE', 'Account is not eligible');
const reserveChanged = () =>
  apiError(
    409,
    'RESERVE_CHANGED',
    'The reserve changed. Refresh and try again.',
  );
const reserveHasBalance = () =>
  apiError(
    409,
    'RESERVE_HAS_BALANCE',
    'Release all reserved funds before changing the account.',
  );
const reserveHasFunding = () =>
  apiError(
    409,
    'RESERVE_HAS_FUNDING',
    'Remove reserve funding from linked expenses before archiving this reserve.',
  );

type Reserve = {
  id: string;
  accountId: string;
  name: string;
  status: string;
  currency: string;
  balanceMinor: string;
};

const reserveBalance = `SELECT COALESCE(SUM(m.amount_minor),0)
  FROM reserve_movements m WHERE m.household_id=r.household_id AND m.reserve_id=r.id`;
// Posted expenses must be able to reverse their funding on the original reserve.
const outstandingFunding = `SELECT 1 FROM reserve_movements m
  JOIN reserve_funding_managed f ON f.household_id=m.household_id AND f.transaction_id=m.transaction_id
  JOIN transactions t ON t.household_id=f.household_id AND t.id=f.transaction_id
  WHERE m.household_id=r.household_id AND m.reserve_id=r.id AND t.status='posted'
  GROUP BY m.transaction_id,m.account_id HAVING SUM(m.amount_minor)<0`;
function text(v: unknown, max = 200): string {
  if (typeof v !== 'string' || !v.trim() || v.trim().length > max)
    throw invalid();
  return v.trim();
}
function error(e: unknown): never {
  const s = String(e);
  if (s.includes('household_access_denied'))
    throw apiError(404, 'HOUSEHOLD_NOT_FOUND', 'Household not found');
  if (s.includes('reserve_account_ineligible')) throw inactiveAccount();
  if (s.includes('reserve_ineligible')) throw inactiveReserve();
  if (s.includes('reserve_balance_invalid'))
    throw apiError(
      409,
      'INSUFFICIENT_FUNDS',
      'Available balance is insufficient',
    );
  throw unavailable();
}
@Injectable()
export class ReservesService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly prisma: PrismaService,
  ) {}
  private stmt(sql: string, ...v: (string | number | null)[]) {
    return this.db.prepare(sql).bind(...v);
  }
  private access(i: Identity, h: string) {
    return this.stmt(
      'INSERT INTO household_access_checks(household_id,identity_subject,required_role) VALUES(?,?,?)',
      h,
      i.subject,
      'member',
    );
  }
  private written() {
    return this.stmt(
      'INSERT INTO posting_write_checks(changed) VALUES(changes())',
    );
  }
  private assert(sql: string, ...v: (string | number | null)[]) {
    return this.stmt(
      `INSERT INTO posting_write_checks(changed) SELECT count(*) FROM (${sql})`,
      ...v,
    );
  }
  private audit(
    i: Identity,
    h: string,
    id: string,
    action: string,
    details: string,
    now: string,
  ) {
    const auditId = crypto.randomUUID();
    return [
      this.stmt(
        "INSERT INTO audit_events(id,household_id,actor_member_id,action,reserve_id,details_json,created_at) VALUES(?,?,(SELECT id FROM household_members WHERE household_id=? AND identity_subject=? AND status='active'),?,?,?,?)",
        auditId,
        h,
        h,
        i.subject,
        action,
        id,
        details,
        now,
      ),
      this.written(),
      this.assert(
        "SELECT id FROM audit_events WHERE id=? AND household_id=? AND reserve_id=? AND action=? AND details_json=? AND actor_member_id=(SELECT id FROM household_members WHERE household_id=? AND identity_subject=? AND status='active')",
        auditId,
        h,
        id,
        action,
        details,
        h,
        i.subject,
      ),
    ];
  }
  private readResult(h: string, id: string) {
    return this.stmt(
      `SELECT r.id,r.account_id AS accountId,r.name,r.status,a.currency,CAST(COALESCE((SELECT SUM(m.amount_minor) FROM reserve_movements m WHERE m.household_id=r.household_id AND m.reserve_id=r.id),0) AS TEXT) AS balanceMinor FROM reserves r JOIN accounts a ON a.household_id=r.household_id AND a.id=r.account_id WHERE r.household_id=? AND r.id=?`,
      h,
      id,
    );
  }
  private async batch(s: D1PreparedStatement[], checkConflicts = false) {
    try {
      return await this.db.batch(s);
    } catch (e) {
      if (
        checkConflicts &&
        /posting_result_invalid|reserve_balance_invalid|reserve_ineligible/.test(
          String(e),
        )
      )
        throw reserveWriteRejected;
      return error(e);
    }
  }
  private async scope(i: Identity, h: string) {
    const household = await this.prisma.household.findFirst({
      where: {
        id: h,
        status: 'active',
        members: { some: { identitySubject: i.subject, status: 'active' } },
      },
      select: { timeZone: true },
    });
    if (!household)
      throw apiError(404, 'HOUSEHOLD_NOT_FOUND', 'Household not found');
    return household;
  }
  private async read(i: Identity, h: string, id?: string) {
    await this.scope(i, h);
    const result = await this.prisma.$queryRaw<Reserve[]>(
      Prisma.sql`SELECT r.id,r.account_id AS accountId,r.name,r.status,a.currency,CAST(COALESCE((SELECT SUM(m.amount_minor) FROM reserve_movements m WHERE m.household_id=r.household_id AND m.reserve_id=r.id),0) AS TEXT) AS balanceMinor FROM reserves r JOIN accounts a ON a.household_id=r.household_id AND a.id=r.account_id JOIN households h ON h.id=r.household_id WHERE r.household_id=${h} AND (${id ?? null} IS NULL OR r.id=${id ?? null}) AND h.status='active' AND EXISTS(SELECT 1 FROM household_members member WHERE member.household_id=h.id AND member.identity_subject=${i.subject} AND member.status='active') ORDER BY r.name,r.id`,
    );
    return result;
  }
  async list(i: Identity, h: string) {
    return { reserves: await this.read(i, h) };
  }
  async get(i: Identity, h: string, id: string) {
    const r = (await this.read(i, h, text(id)))[0];
    if (!r) throw apiError(404, 'RESERVE_NOT_FOUND', 'Reserve not found');
    return r;
  }
  private createStatements(
    i: Identity,
    h: string,
    id: string,
    account: string,
    name: string,
    now: string,
    replacesReserveId?: string,
  ) {
    return [
      this.stmt(
        "INSERT INTO reserve_checks(household_id,reserve_id,account_id,operation) VALUES(?,?,?,'create')",
        h,
        id,
        account,
      ),
      this.stmt(
        "INSERT INTO reserves(id,household_id,account_id,name,status,created_at,updated_at) VALUES(?,?,?,?,'active',?,?)",
        id,
        h,
        account,
        name,
        now,
        now,
      ),
      this.written(),
      this.assert(
        "SELECT id FROM reserves WHERE household_id=? AND id=? AND account_id=? AND name=? AND status='active'",
        h,
        id,
        account,
        name,
      ),
      ...this.audit(
        i,
        h,
        id,
        'reserve.created',
        JSON.stringify({ accountId: account, name, replacesReserveId }),
        now,
      ),
    ];
  }
  async create(i: Identity, h: string, value: unknown) {
    const b = validateRequest(CreateReserveDto, value),
      account = text(b.accountId),
      name = text(b.name, 100),
      id = crypto.randomUUID(),
      now = new Date().toISOString();
    const result = await this.batch([
      this.access(i, h),
      ...this.createStatements(i, h, id, account, name, now),
      this.readResult(h, id),
    ]);
    const created = result.at(-1)?.results?.[0];
    if (!created) throw unavailable();
    return created;
  }
  private async hasMovements(h: string, id: string) {
    return Boolean(
      await this.prisma.reserveMovement.findFirst({
        where: { householdId: h, reserveId: id },
        select: { id: true },
      }),
    );
  }
  private async checkFunding(h: string, id: string) {
    const [funding] = await this.prisma.$queryRaw<{ present: number }[]>(
      Prisma.sql`SELECT EXISTS(${Prisma.raw(outstandingFunding)}) AS present
        FROM reserves r WHERE r.household_id=${h} AND r.id=${id}`,
    );
    if (funding?.present) throw reserveHasFunding();
  }
  private archiveStatements(
    i: Identity,
    h: string,
    reserve: Reserve,
    now: string,
    replacementReserveId?: string,
    expectedName: string | null = null,
  ) {
    return [
      this.stmt(
        `UPDATE reserves AS r SET status='archived',updated_at=?
         WHERE household_id=? AND id=? AND account_id=? AND status='active'
         AND (? IS NULL OR name=?)
         AND (${reserveBalance})=0 AND NOT EXISTS(${outstandingFunding})`,
        now,
        h,
        reserve.id,
        reserve.accountId,
        expectedName,
        expectedName,
      ),
      this.written(),
      this.assert(
        `SELECT id FROM reserves r WHERE household_id=? AND id=? AND account_id=?
         AND status='archived' AND updated_at=? AND (${reserveBalance})=0
         AND NOT EXISTS(${outstandingFunding})`,
        h,
        reserve.id,
        reserve.accountId,
        now,
      ),
      ...this.audit(
        i,
        h,
        reserve.id,
        'reserve.archived',
        JSON.stringify({ replacementReserveId }),
        now,
      ),
    ];
  }
  private async replace(
    i: Identity,
    h: string,
    reserve: Reserve,
    accountId: string,
    name: string | null,
    now: string,
  ) {
    const replacementId = crypto.randomUUID();
    try {
      const result = await this.batch(
        [
          this.access(i, h),
          ...this.archiveStatements(
            i,
            h,
            reserve,
            now,
            replacementId,
            name === null ? reserve.name : null,
          ),
          ...this.createStatements(
            i,
            h,
            replacementId,
            accountId,
            name ?? reserve.name,
            now,
            reserve.id,
          ),
          this.readResult(h, replacementId),
        ],
        true,
      );
      const replacement = result.at(-1)?.results?.[0];
      if (!replacement) throw unavailable();
      return replacement;
    } catch (e) {
      if (e !== reserveWriteRejected) throw e;
      const current = await this.get(i, h, reserve.id);
      if (current.status !== 'active') throw inactiveReserve();
      if (current.balanceMinor !== '0') throw reserveHasBalance();
      await this.checkFunding(h, reserve.id);
      if (
        current.accountId !== reserve.accountId ||
        (name === null && current.name !== reserve.name)
      )
        throw reserveChanged();
      throw unavailable();
    }
  }
  async update(i: Identity, h: string, id: string, value: unknown) {
    const body = validateRequest(UpdateReserveDto, value);
    const name = body.name === undefined ? null : text(body.name, 100);
    const accountId =
      body.accountId === undefined ? null : text(body.accountId);
    if (name === null && accountId === null) throw invalid();
    const reserve = await this.get(i, h, id);
    if (reserve.status !== 'active') throw inactiveReserve();
    const now = new Date().toISOString();
    const relinking = accountId !== null && accountId !== reserve.accountId;
    if (relinking) {
      if (reserve.balanceMinor !== '0') throw reserveHasBalance();
      if (await this.hasMovements(h, reserve.id))
        return this.replace(i, h, reserve, accountId, name, now);
    }
    try {
      const result = await this.batch(
        [
          this.access(i, h),
          this.stmt(
            `UPDATE reserves AS r
             SET name=COALESCE(?,name),account_id=COALESCE(?,account_id),updated_at=?
             WHERE household_id=? AND id=? AND status='active'
             AND (? IS NULL OR ?=r.account_id OR (
               EXISTS(SELECT 1 FROM accounts a WHERE a.household_id=r.household_id AND a.id=? AND a.status='active')
               AND NOT EXISTS(SELECT 1 FROM reserve_movements m WHERE m.household_id=r.household_id AND m.reserve_id=r.id)
             ))`,
            name,
            accountId,
            now,
            h,
            reserve.id,
            accountId,
            accountId,
            accountId,
          ),
          this.written(),
          this.assert(
            `SELECT id FROM reserves WHERE household_id=? AND id=? AND status='active'
             AND updated_at=? AND (? IS NULL OR name=?) AND (? IS NULL OR account_id=?)`,
            h,
            reserve.id,
            now,
            name,
            name,
            accountId,
            accountId,
          ),
          ...this.audit(
            i,
            h,
            reserve.id,
            'reserve.updated',
            JSON.stringify({
              ...(name !== null && { name }),
              ...(accountId !== null && { accountId }),
            }),
            now,
          ),
          this.readResult(h, reserve.id),
        ],
        true,
      );
      const updated = result.at(-1)?.results?.[0];
      if (!updated) throw unavailable();
      return updated;
    } catch (e) {
      if (e !== reserveWriteRejected) throw e;
      const current = await this.get(i, h, reserve.id);
      if (current.status !== 'active') throw inactiveReserve();
      if (accountId !== null && accountId !== current.accountId) {
        const target = await this.prisma.account.findFirst({
          where: { householdId: h, id: accountId, status: 'active' },
          select: { id: true },
        });
        if (!target) throw inactiveAccount();
        if (current.balanceMinor !== '0') throw reserveHasBalance();
        if (await this.hasMovements(h, reserve.id)) throw reserveChanged();
      }
      throw unavailable();
    }
  }
  async remove(i: Identity, h: string, id: string) {
    const reserve = await this.get(i, h, id);
    if (reserve.status === 'archived') return reserve;
    const now = new Date().toISOString();
    // The release check rejects a smaller live balance, and archiving requires
    // an exact zero afterwards. A changed balance rolls the whole batch back.
    const balance = parseMinor(reserve.balanceMinor);
    const release =
      balance > 0n
        ? this.prepareMovement(
            i,
            h,
            reserve,
            'release',
            balance,
            now,
            (await this.scope(i, h)).timeZone,
          ).statements
        : [];
    try {
      const result = await this.batch(
        [
          this.access(i, h),
          ...release,
          ...this.archiveStatements(i, h, reserve, now),
          this.readResult(h, reserve.id),
        ],
        true,
      );
      const archived = result.at(-1)?.results?.[0];
      if (!archived) throw unavailable();
      return archived;
    } catch (e) {
      if (e !== reserveWriteRejected) throw e;
      const current = await this.get(i, h, reserve.id);
      if (current.status === 'archived') return current;
      await this.checkFunding(h, reserve.id);
      if (
        current.balanceMinor !== reserve.balanceMinor ||
        current.accountId !== reserve.accountId
      )
        throw reserveChanged();
      throw unavailable();
    }
  }
  async movements(i: Identity, h: string, id: string, value: unknown) {
    const b = validateRequest(ReserveMovementQueryDto, value);
    if (
      b.limit !== undefined &&
      (typeof b.limit !== 'string' || !/^(?:[1-9]|[1-9]\d|100)$/.test(b.limit))
    )
      throw invalid();
    const limit = b.limit === undefined ? 50 : Number(b.limit);
    let cursor: { movementDate: string; id: string } | null = null;
    if (b.cursor !== undefined) {
      try {
        if (
          typeof b.cursor !== 'string' ||
          b.cursor.length > 1024 ||
          !/^[A-Za-z0-9_-]+$/.test(b.cursor)
        )
          throw invalid();
        const c = validateRequest(
          ReserveCursorDto,
          JSON.parse(atob(b.cursor.replaceAll('-', '+').replaceAll('_', '/'))),
        );
        if (Object.keys(c).length !== 2 || text(c.id) !== c.id) throw invalid();
        cursor = { movementDate: validateDate(c.movementDate), id: text(c.id) };
      } catch {
        throw invalid();
      }
    }
    await this.get(i, h, id);
    const rows = await this.prisma.reserveMovement.findMany({
      where: {
        householdId: h,
        reserveId: id,
        ...(cursor
          ? {
              OR: [
                { movementDate: { lt: cursor.movementDate } },
                { movementDate: cursor.movementDate, id: { lt: cursor.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ movementDate: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const movements = rows.slice(0, limit).map((m) => ({
      id: m.id,
      reserveId: m.reserveId,
      accountId: m.accountId,
      transactionId: m.transactionId,
      type: m.type,
      movementDate: m.movementDate,
      amountMinor: m.amountMinor.toString(),
      createdAt: m.createdAt,
    }));
    const last = movements.at(-1),
      nextCursor =
        rows.length > limit && last
          ? btoa(
              JSON.stringify({ movementDate: last.movementDate, id: last.id }),
            )
              .replaceAll('+', '-')
              .replaceAll('/', '_')
              .replace(/=+$/, '')
          : null;
    await this.scope(i, h);
    return { movements, nextCursor };
  }
  private prepareMovement(
    i: Identity,
    h: string,
    reserve: Reserve,
    type: 'allocation' | 'release',
    amount: bigint,
    now: string,
    timeZone: string,
  ) {
    const id = reserve.id;
    const date = householdDateForInstant(now, timeZone);
    const movementId = crypto.randomUUID();
    const amountText = amount.toString();
    const signedAmountText = (type === 'release' ? -amount : amount).toString();
    const statements = [
      this.stmt(
        'INSERT INTO reserve_checks(household_id,reserve_id,account_id,transaction_id,operation,amount_minor) VALUES(?,?,?,NULL,?,CAST(? AS INTEGER))',
        h,
        id,
        reserve.accountId,
        type,
        amountText,
      ),
      this.stmt(
        'INSERT INTO reserve_movements(id,household_id,reserve_id,account_id,transaction_id,type,movement_date,amount_minor,created_at) VALUES(?,?,?,?,NULL,?,?,CAST(? AS INTEGER),?)',
        movementId,
        h,
        id,
        reserve.accountId,
        type,
        date,
        signedAmountText,
        now,
      ),
      this.written(),
      this.stmt(
        'INSERT INTO reserve_movement_result_checks(id,household_id,reserve_id,account_id,transaction_id,operation,amount_minor) VALUES(?,?,?,?,NULL,?,CAST(? AS INTEGER))',
        movementId,
        h,
        id,
        reserve.accountId,
        type,
        amountText,
      ),
      ...this.audit(
        i,
        h,
        id,
        'reserve.' + type,
        JSON.stringify({ movementId, amountMinor: amountText }),
        now,
      ),
    ];
    return {
      statements,
      movement: {
        id: movementId,
        reserveId: id,
        accountId: reserve.accountId,
        transactionId: null,
        type,
        movementDate: date,
        amountMinor: signedAmountText,
        createdAt: now,
      },
    };
  }
  async move(i: Identity, h: string, id: string, value: unknown) {
    const b = validateRequest(ReserveMovementDto, value);
    if (b.type !== 'allocation' && b.type !== 'release') throw invalid();
    let amount: bigint;
    try {
      amount = parseMinor(b.amountMinor);
      if (amount <= 0n) throw invalid();
    } catch {
      throw invalid();
    }
    const reserve = await this.get(i, h, id);
    const household = await this.scope(i, h);
    const { statements, movement } = this.prepareMovement(
      i,
      h,
      reserve,
      b.type,
      amount,
      new Date().toISOString(),
      household.timeZone,
    );
    const result = await this.batch([
      this.access(i, h),
      ...statements,
      this.readResult(h, id),
    ]);
    const updated = result.at(-1)?.results?.[0];
    if (!updated) throw unavailable();
    return { reserve: updated, movement };
  }
}

@Controller('api/v1/households/:householdId/reserves')
export class ReservesController {
  constructor(private readonly service: ReservesService) {}
  @Get() list(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
  ) {
    return this.service.list(identity, h);
  }
  @Post() create(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Body() b: CreateReserveDto,
  ) {
    return this.service.create(identity, h, b);
  }
  @Get(':id') get(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Param('id') id: string,
  ) {
    return this.service.get(identity, h, id);
  }
  @Patch(':id') update(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Param('id') id: string,
    @Body() b: UpdateReserveDto,
  ) {
    return this.service.update(identity, h, id, b);
  }
  @Delete(':id') remove(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Param('id') id: string,
  ) {
    return this.service.remove(identity, h, id);
  }
  @Get(':id/movements') movements(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Param('id') id: string,
    @Query() q: ReserveMovementQueryDto,
  ) {
    return this.service.movements(identity, h, id, q);
  }
  @Post(':id/movements') move(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') h: string,
    @Param('id') id: string,
    @Body() b: ReserveMovementDto,
  ) {
    return this.service.move(identity, h, id, b);
  }
}
