import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

/**
 * Request bodies / queries of the FB Poster endpoints (facebook.controller.ts). The global ValidationPipe
 * (whitelist + transform) strips every field not declared here and rejects wrong types / oversized values before the
 * service sees them.
 */

/** "" / null → undefined, anything else → string (number inputs arrive as numbers or strings) */
const optString = ({ value }: { value: unknown }) => (value === '' || value === null || value === undefined ? undefined : String(value));

export class StateQueryDto {
  @IsOptional() @IsString() @Matches(/^-?\d{1,16}$/) log?: string;
  @IsOptional() @IsIn(['0', '1']) peek?: string;
}

export class FrameQueryDto {
  @IsOptional() @IsString() @Matches(/^\d{1,16}$/) after?: string;
}

export class ProxyDto {
  @IsOptional() @IsString() @MaxLength(300) proxy?: string;
}

/** one live-view event: click / move / wheel / key / text */
export class ViewInputDto {
  @IsIn(['click', 'move', 'wheel', 'key', 'text']) type!: 'click' | 'move' | 'wheel' | 'key' | 'text';
  @IsOptional() @IsNumber() @Min(-10000) @Max(10000) x?: number;
  @IsOptional() @IsNumber() @Min(-10000) @Max(10000) y?: number;
  @IsOptional() @IsNumber() @Min(-10000) @Max(10000) dx?: number;
  @IsOptional() @IsNumber() @Min(-10000) @Max(10000) dy?: number;
  @IsOptional() @IsIn(['left', 'right']) button?: 'left' | 'right';
  @IsOptional() @IsBoolean() double?: boolean;
  @IsOptional() @IsString() @MaxLength(40) key?: string;
  @IsOptional() @IsBoolean() ctrl?: boolean;
  @IsOptional() @IsBoolean() shift?: boolean;
  @IsOptional() @IsBoolean() alt?: boolean;
  @IsOptional() @IsBoolean() meta?: boolean;
  @IsOptional() @IsString() @MaxLength(5000) text?: string;
}

export class ViewNavDto {
  @IsOptional() @IsIn(['back', 'forward', 'reload', 'home', 'url']) action?: 'back' | 'forward' | 'reload' | 'home' | 'url';
  @IsOptional() @IsString() @MaxLength(2000) url?: string;
}

export class FbItemDto {
  @IsString() @MaxLength(2000) url!: string;
  @IsOptional() @IsString() @MaxLength(300) name?: string;
}

export class TargetsDto {
  @IsOptional() @IsArray() @ArrayMaxSize(500) @ValidateNested({ each: true }) @Type(() => FbItemDto) pages?: FbItemDto[];
}

/** the saved "quick post" choices (Pages ticked, text templates) */
export class QuickConfigDto {
  @IsOptional() @IsBoolean() configured?: boolean;
  @IsOptional() @ValidateNested() @Type(() => FbItemDto) page?: FbItemDto | null;
  @IsOptional() @IsBoolean() includePage?: boolean;
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => FbItemDto) groups?: FbItemDto[];
  @IsOptional() @IsObject() collection?: { id?: string; name?: string } | null;
  @IsOptional() @IsString() @MaxLength(6000) captionTemplate?: string;
  @IsOptional() @IsString() @MaxLength(2000) hashtags?: string;
  @IsOptional() @IsInt() @Min(0) @Max(3600) delayMin?: number;
  @IsOptional() @IsInt() @Min(0) @Max(3600) delayMax?: number;
  @IsOptional() @IsString() @MaxLength(40) updatedAt?: string;
}

/** POST post (multipart): the text fields next to the photos */
export class PostDto {
  @IsOptional() @IsIn(['0', '1']) profile?: string;
  /** JSON: [{ url, name }] */
  @IsOptional() @IsString() @MaxLength(20000) pages?: string;
  /** JSON: ["f:0", "v:/uploads/…"] */
  @IsOptional() @IsString() @MaxLength(20000) order?: string;
  @IsOptional() @IsString() @MaxLength(60000) caption?: string;
  @IsOptional() @IsString() @MaxLength(2000) hashtags?: string;
  /** the vehicle's name for the progress bar */
  @IsOptional() @IsString() @MaxLength(200) vehicle?: string;
}

/** Marketplace settings (dealer details, the writing style and the safety ceilings are not taken from here) */
export class MpSettingsDto {
  @IsOptional() @IsString() @MaxLength(300) titleTemplate?: string;
  @IsOptional() @IsString() @MaxLength(6000) descriptionTemplate?: string;
  @IsOptional() @IsString() @MaxLength(1000) defaultHashtags?: string;
  @IsOptional() @IsString() @MaxLength(2000) disclaimer?: string;
  @IsOptional() @IsNumber() @Min(0) @Max(100) dailyLimit?: number;
  @IsOptional() @IsIn(['on', 'off']) autoPublish?: 'on' | 'off';
  @IsOptional() @IsNumber() @Min(0) @Max(86400) gapSeconds?: number;
  @IsOptional() @IsIn(['none', 'openai', 'anthropic']) aiProvider?: 'none' | 'openai' | 'anthropic';
  @IsOptional() @IsString() @MaxLength(100) aiModel?: string;
  @IsOptional() @IsString() @MaxLength(400) aiKey?: string;
}

/** listing text & Facebook-only fields of one vehicle */
export class SaveCopyDto {
  @IsOptional() @IsString() @MaxLength(150) title?: string;
  @IsOptional() @IsString() @MaxLength(8000) description?: string;
  @IsOptional() @IsString() @MaxLength(1000) hashtags?: string;
  @IsOptional() @IsIn(['', 'Excellent', 'Very good', 'Good', 'Fair', 'Poor']) fbCondition?: string;
  @IsOptional() @IsBoolean() cleanTitle?: boolean;
}

export class GenerateDto {
  @IsOptional() @IsBoolean() ai?: boolean;
  @IsOptional() @IsBoolean() save?: boolean;
}

export class GenerateBulkDto {
  @IsArray() @ArrayMaxSize(500) @IsString({ each: true }) @MaxLength(80, { each: true }) ids!: string[];
  @IsOptional() @IsBoolean() ai?: boolean;
}

/** Marketplace publish: the vehicles only — there is no override for a VIN for sale at another dealership */
export class PublishDto {
  @IsArray() @ArrayMaxSize(200) @IsString({ each: true }) @MaxLength(80, { each: true }) ids!: string[];
}

export class UpdateListingDto {
  @IsOptional() @Transform(optString) @IsString() @Matches(/^\$?\s*\d{1,3}(,?\d{3})*(\.\d{1,2})?$|^\d{1,9}(\.\d{1,2})?$/, { message: 'Enter a price.' }) price?: string;
}

/** GET listings/refresh-candidates?days=4 */
export class RefreshQueryDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(90) days?: number;
}
export class ReportListingDto {
  @IsOptional() @IsString() @MaxLength(500) reason?: string;
}
/** the dealer's approval of one Delete & Relist / Relist: this vehicle, exactly this action */
export class RefreshApprovalDto {
  @IsString() @MaxLength(80) id!: string;
  @IsIn(['delete_and_relist', 'relist']) action!: 'delete_and_relist' | 'relist';
}
/** POST mp/refresh: vehicle ids + approvals */
export class RefreshListingsDto {
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(300) @IsString({ each: true }) @MaxLength(80, { each: true }) ids!: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(300) @ValidateNested({ each: true }) @Type(() => RefreshApprovalDto) approved?: RefreshApprovalDto[];
}
export class RemoveListingDto {
  @IsOptional() @IsIn(['sold', 'delete']) mode?: 'sold' | 'delete';
}

export class ManualListingDto {
  @IsIn(['set_url', 'mark_removed', 'mark_sold', 'reset']) action!: 'set_url' | 'mark_removed' | 'mark_sold' | 'reset';
  @IsOptional() @IsString() @MaxLength(500) url?: string;
}
