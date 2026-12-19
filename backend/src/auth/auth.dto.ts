import { IsOptional, IsString } from 'class-validator';
export class EmailDto {
  @IsString() declare email: string;
}
export class CredentialsDto extends EmailDto {
  @IsString() declare password: string;
  @IsOptional() @IsString() declare code?: string;
}
