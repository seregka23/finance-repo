import { PrismaService } from '../database/prisma.service.js';
import { Controller, Get, Injectable, Param } from '@nestjs/common';
import type { Identity } from '../auth/auth.js';
import { CurrentIdentity } from '../auth/current-identity.decorator.js';
import { HouseholdAccessService } from '../households/households.js';

interface WorkspaceCounts {
  accounts: number;
  transactions: number;
  plans: number;
  reserves: number;
  accountMovements: number;
}

@Injectable()
export class WorkspaceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: HouseholdAccessService,
  ) {}

  async get(identity: Identity, householdId: string) {
    const [, result] = await this.access.batch(
      identity,
      householdId,
      'member',
      [
        this.prisma
          .prepare(
            `SELECT
        (SELECT COUNT(*) FROM accounts WHERE household_id=?) AS accounts,
        (SELECT COUNT(*) FROM transactions WHERE household_id=?) AS transactions,
        (SELECT COUNT(*) FROM monthly_plans WHERE household_id=?) AS plans,
        (SELECT COUNT(*) FROM reserves WHERE household_id=?) AS reserves,
        (SELECT COUNT(*) FROM account_movements WHERE household_id=?) AS accountMovements`,
          )
          .bind(
            householdId,
            householdId,
            householdId,
            householdId,
            householdId,
          ),
      ],
    );
    return {
      counts: result.results[0] as WorkspaceCounts,
      capabilities: {
        accounts: true,
        transactions: true,
        imports: false,
        budgets: true,
        reserves: true,
        reports: true,
      },
    };
  }
}

@Controller('api/v1/households/:householdId/workspace')
export class WorkspaceController {
  constructor(private readonly service: WorkspaceService) {}

  @Get()
  get(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
  ) {
    return this.service.get(identity, householdId);
  }
}
