import { IsIn, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CreateRecurringTransactionDto {
  @IsOptional() @IsIn(['expense', 'income']) declare type?:
    'expense' | 'income';
  @IsString() declare title: string;
  @IsString() declare accountId: string;
  @IsString() declare categoryId: string;
  @IsString() declare amountMinor: string;
  @IsInt() @Min(1) @Max(31) declare dayOfMonth: number;
  @IsOptional() @IsString() declare exchangeRate?: string | null;
}

export class UpdateRecurringTransactionDto extends CreateRecurringTransactionDto {
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) declare version: number;
}
