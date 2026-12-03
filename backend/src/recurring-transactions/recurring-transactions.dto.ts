import { IsInt, IsOptional, IsString, Max, Min } from 'class-validator';

export class CreateRecurringTransactionDto {
  @IsString() declare title: string;
  @IsString() declare accountId: string;
  @IsString() declare categoryId: string;
  @IsString() declare amountMinor: string;
  @IsInt() @Min(1) @Max(31) declare dayOfMonth: number;
  @IsOptional() @IsString() declare exchangeRate?: string | null;
}
