import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, MaxLength, MinLength } from 'class-validator';

/** POST /platform-admin/team */
export class CreatePlatformMemberDto {
  @IsString() @MaxLength(120) name: string;
  /** also the login */
  @IsString() @MinLength(3) @MaxLength(160) email: string;
  @IsString() @MinLength(8) @MaxLength(200) password: string;
  @IsOptional() @IsIn(['SUPER_ADMIN', 'MEMBER']) role?: 'SUPER_ADMIN' | 'MEMBER';
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true }) permissions?: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** ALL dealerships, or only the SELECTED ones in allowedTenantIds */
  @IsOptional() @IsIn(['ALL', 'SELECTED']) dealerAccessMode?: 'ALL' | 'SELECTED';
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) @MaxLength(80, { each: true }) allowedTenantIds?: string[];
}

/** PATCH /platform-admin/team/:id — every field optional */
export class UpdatePlatformMemberDto {
  @IsOptional() @IsString() @MaxLength(120) name?: string;
  @IsOptional() @IsString() @MinLength(3) @MaxLength(160) email?: string;
  /** a new password (reset) */
  @IsOptional() @IsString() @MinLength(8) @MaxLength(200) password?: string;
  @IsOptional() @IsIn(['SUPER_ADMIN', 'MEMBER']) role?: 'SUPER_ADMIN' | 'MEMBER';
  @IsOptional() @IsArray() @ArrayMaxSize(30) @IsString({ each: true }) @MaxLength(40, { each: true }) permissions?: string[];
  @IsOptional() @IsBoolean() isActive?: boolean;
  /** ALL dealerships, or only the SELECTED ones in allowedTenantIds */
  @IsOptional() @IsIn(['ALL', 'SELECTED']) dealerAccessMode?: 'ALL' | 'SELECTED';
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsString({ each: true }) @MaxLength(80, { each: true }) allowedTenantIds?: string[];
}
