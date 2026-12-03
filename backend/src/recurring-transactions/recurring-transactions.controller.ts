import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
} from '@nestjs/common';
import type { Identity } from '../auth/auth.types.js';
import { CurrentIdentity } from '../auth/current-identity.decorator.js';
import { invalid } from '../households/households.errors.js';
import { BodyDto } from '../validation/request-dto.js';
import { CreateRecurringTransactionDto } from './recurring-transactions.dto.js';
import { RecurringTransactionsService } from './recurring-transactions.service.js';

const ruleId = new ParseUUIDPipe({ version: '4', exceptionFactory: invalid });

@Controller('api/v1/households/:householdId/recurring-transactions')
export class RecurringTransactionsController {
  constructor(private readonly service: RecurringTransactionsService) {}

  @Get()
  list(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
  ) {
    return this.service.list(identity, householdId);
  }

  @Post()
  create(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @BodyDto(CreateRecurringTransactionDto) body: CreateRecurringTransactionDto,
  ) {
    return this.service.create(identity, householdId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @Param('id', ruleId) id: string,
  ) {
    return this.service.remove(identity, householdId, id);
  }
}
