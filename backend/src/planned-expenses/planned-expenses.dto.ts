import { IsString, ValidateIf } from 'class-validator';

export class PlannedExpensesQueryDto {
  @ValidateIf((_query: unknown, month: unknown) => month !== undefined)
  @IsString()
  declare month?: string;
}

export class UpdatePlannedExpenseDto {
  @IsString() declare title: string;
  @IsString() declare amountMinor: string;
}

export class CreatePlannedExpenseDto extends UpdatePlannedExpenseDto {
  @IsString() declare month: string;
}
