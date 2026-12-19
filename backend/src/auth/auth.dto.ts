import { IsOptional, IsString } from 'class-validator';
export class EmailDto {
  @IsString() declare email: string;
}
export class CredentialsDto extends EmailDto {
  @IsString() declare password: string;
}
export class ConfirmDto {
  @IsString() declare purpose: string;
  @IsString() declare token: string;
  @IsOptional() @IsString() declare password?: string;
}
export class RecoverDto {
  @IsString() declare token: string;
  @IsString() declare password: string;
}
