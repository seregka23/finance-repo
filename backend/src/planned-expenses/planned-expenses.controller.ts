import {
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
} from '@nestjs/common';
import type { Identity } from '../auth/auth.types.js';
import { CurrentIdentity } from '../auth/current-identity.decorator.js';
import { invalid } from '../households/households.errors.js';
import { BodyDto, QueryDto } from '../validation/request-dto.js';
import {
  CreatePlannedExpenseDto,
  PlannedExpensesQueryDto,
  UpdatePlannedExpenseDto,
} from './planned-expenses.dto.js';
import { PlannedExpensesService } from './planned-expenses.service.js';

const expenseId = new ParseUUIDPipe({
  version: '4',
  exceptionFactory: invalid,
});

@Controller('api/v1/households/:householdId/planned-expenses')
export class PlannedExpensesController {
  constructor(private readonly service: PlannedExpensesService) {}

  @Get()
  list(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @QueryDto(PlannedExpensesQueryDto) query: PlannedExpensesQueryDto,
  ) {
    return this.service.list(identity, householdId, query);
  }

  @Post()
  create(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @BodyDto(CreatePlannedExpenseDto) body: CreatePlannedExpenseDto,
  ) {
    return this.service.create(identity, householdId, body);
  }

  @Patch(':id')
  update(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @Param('id', expenseId) id: string,
    @BodyDto(UpdatePlannedExpenseDto) body: UpdatePlannedExpenseDto,
  ) {
    return this.service.update(identity, householdId, id, body);
  }

  @Delete(':id')
  @HttpCode(204)
  remove(
    @CurrentIdentity() identity: Identity,
    @Param('householdId') householdId: string,
    @Param('id', expenseId) id: string,
  ) {
    return this.service.remove(identity, householdId, id);
  }
}
