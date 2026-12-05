import {
  IsString,
  IsNumber,
  IsOptional,
  IsArray,
  Min,
  MaxLength,
  Matches,
  IsInt,
  ValidateNested,
  Max,
  IsEnum,
  IsIn,
  IsBoolean,
  registerDecorator,
  type ValidationOptions,
} from 'class-validator';
import { Transform, Type } from 'class-transformer';
import {
  ALLOWED_CATALOG_SORT_BY,
  ALLOWED_CATALOG_SORT_ORDERS,
  ALLOWED_CATALOG_STATUSES,
  ALLOWED_PRODUCT_TYPES,
  MAX_CATALOG_PAGE,
  MAX_CATALOG_SEARCH_LENGTH,
  resolveMaxCatalogPrice,
  SortOption,
} from '../domain/catalog-query.policy.js';
import { IsSafeStorageUrl } from '../../../core/validators/safe-storage-url.validator.js';

export { SortOption };

function IsWithinCatalogPriceCeiling(
  options: { allowNegative?: boolean } = {},
  validationOptions?: ValidationOptions,
) {
  return (object: object, propertyName: string) => {
    registerDecorator({
      name: 'isWithinCatalogPriceCeiling',
      target: object.constructor,
      propertyName,
      options: validationOptions,
      validator: {
        validate(value: unknown): boolean {
          if (typeof value !== 'number' || !Number.isFinite(value)) return false;
          const ceiling = resolveMaxCatalogPrice();
          return options.allowNegative
            ? value >= -ceiling && value <= ceiling
            : value <= ceiling;
        },
        defaultMessage(): string {
          const ceiling = resolveMaxCatalogPrice();
          return options.allowNegative
            ? `${propertyName} must be between -${ceiling} and ${ceiling}`
            : `${propertyName} must not exceed ${ceiling}`;
        },
      },
    });
  };
}

const toOptionalNumber = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number') return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return trimmed === '' ? undefined : Number(trimmed);
  }
  return Number.NaN;
};

const toOptionalNumberWithDefault =
  (defaultValue: number) =>
  ({ value }: { value: unknown }): unknown => {
    const parsed = toOptionalNumber({ value });
    return parsed === undefined ? defaultValue : parsed;
  };

const toOptionalBoolean = ({ value }: { value: unknown }): boolean | undefined => {
  if (value === 'true' || value === true) return true;
  if (value === 'false' || value === false) return false;
  return undefined;
};

const toOptionalTrimmedString = ({ value }: { value: unknown }): unknown => {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
};

export class VariantDto {
  @IsOptional()
  @IsString()
  @MaxLength(64)
  id?: string;

  @IsOptional()
  @IsString()
  name?: string;

  @IsOptional()
  @IsString()
  color?: string;

  @IsOptional()
  @IsString()
  size?: string;

  @IsOptional()
  attributes?: Record<string, any>;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @IsWithinCatalogPriceCeiling({ allowNegative: true })
  priceOffset?: number;

  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock!: number;

  @IsOptional()
  @IsString()
  sku?: string;
}

export class CreateProductDto {
  @IsString()
  @MaxLength(255)
  name!: string;

  @IsString()
  @MaxLength(255)
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  slug!: string;

  @IsString()
  @MaxLength(5000)
  description!: string;

  @IsOptional()
  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1000)
  @IsWithinCatalogPriceCeiling()
  price?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  stock?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  @Max(100)
  discountPercent?: number;

  @IsString()
  categoryId!: string;

  @IsString()
  shopId!: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) weight?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) length?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) width?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) height?: number;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  variantTypes?: Array<{ name: string; options: string[] }>;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants?: VariantDto[];

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value) ? value : value ? [value] : [],
  )
  @IsArray()
  @IsString({ each: true })
  @IsSafeStorageUrl({ each: true })
  images?: string[];
}

export class UpdateProductDto {
  @IsOptional() @IsString() @MaxLength(255) name?: string;
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9]+(?:-[a-z0-9]+)*$/)
  slug?: string;
  @IsOptional() @IsString() @MaxLength(5000) description?: string;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 2 }) @Min(1000) @IsWithinCatalogPriceCeiling() price?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) stock?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) discountPercent?: number;
  @IsOptional() @IsString() shopId?: string;
  @IsOptional() @IsString() categoryId?: string;

  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @IsString()
  status?: string;

  @IsOptional() @Type(() => Number) @IsInt() @Min(0) weight?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) length?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) width?: number;
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) height?: number;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  variantTypes?: Array<{ name: string; options: string[] }>;

  @IsOptional()
  @Transform(({ value }) => {
    if (typeof value === 'string') {
      try {
        return JSON.parse(value);
      } catch {
        return value;
      }
    }
    return value;
  })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => VariantDto)
  variants?: VariantDto[];

  @IsOptional()
  @Transform(({ value }) =>
    Array.isArray(value) ? value : value ? [value] : [],
  )
  @IsArray()
  @IsString({ each: true })
  @IsSafeStorageUrl({ each: true })
  images?: string[];
}

export class UpdateProductStatusDto {
  @IsOptional()
  @Transform(({ value }) => {
    if (value === 'true' || value === true) return true;
    if (value === 'false' || value === false) return false;
    return value;
  })
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @Transform(({ value }) =>
    typeof value === 'string' ? value.trim().toUpperCase() : value,
  )
  @IsIn(['ACTIVE', 'INACTIVE'])
  status?: 'ACTIVE' | 'INACTIVE';

  @IsOptional()
  @IsString()
  @MaxLength(64)
  shopId?: string;
}

export class AdminModerateProductDto {
  @IsOptional()
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(500)
  reason?: string;
}

export class FindProductsDto {
  @IsOptional()
  @Transform(toOptionalNumberWithDefault(1))
  @IsInt()
  @Min(1)
  @Max(MAX_CATALOG_PAGE)
  page?: number = 1;

  @IsOptional()
  @Transform(toOptionalNumberWithDefault(20))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number = 20;

  @IsOptional() @Transform(toOptionalTrimmedString) @IsString() @MaxLength(100) categoryId?: string;
  @IsOptional() @Transform(toOptionalTrimmedString) @IsString() @MaxLength(100) category?: string;
  @IsOptional() @Transform(toOptionalTrimmedString) @IsString() @MaxLength(100) categorySlug?: string;
  @IsOptional() @Transform(toOptionalTrimmedString) @IsString() @MaxLength(100) shopId?: string;

  @IsOptional()
  @Transform(toOptionalTrimmedString)
  @IsString()
  @MaxLength(MAX_CATALOG_SEARCH_LENGTH)
  search?: string;

  @IsOptional() @Transform(toOptionalTrimmedString) @IsString() @MaxLength(255) slug?: string;

  @IsOptional()
  @Transform(toOptionalTrimmedString)
  @IsIn(ALLOWED_PRODUCT_TYPES)
  productType?: string;

  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  isActive?: boolean;

  @IsOptional()
  @Transform(({ value }) => {
    const trimmed = toOptionalTrimmedString({ value });
    return typeof trimmed === 'string' ? trimmed.toUpperCase() : trimmed;
  })
  @IsIn(ALLOWED_CATALOG_STATUSES)
  status?: string;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @IsWithinCatalogPriceCeiling()
  minPrice?: number;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(0)
  @IsWithinCatalogPriceCeiling()
  maxPrice?: number;

  @IsOptional()
  @Transform(toOptionalTrimmedString)
  @IsEnum(SortOption)
  sort?: SortOption;

  @IsOptional()
  @Transform(toOptionalTrimmedString)
  @IsIn(ALLOWED_CATALOG_SORT_BY)
  sortBy?: string;

  @IsOptional()
  @Transform(({ value }) => {
    const trimmed = toOptionalTrimmedString({ value });
    return typeof trimmed === 'string' ? trimmed.toLowerCase() : trimmed;
  })
  @IsIn(ALLOWED_CATALOG_SORT_ORDERS)
  sortOrder?: string;

  @IsOptional()
  @Transform(toOptionalNumber)
  @IsNumber()
  @Min(1)
  @Max(5)
  minRating?: number;

  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  hasDiscount?: boolean;

  @IsOptional()
  @Transform(toOptionalBoolean)
  @IsBoolean()
  inStock?: boolean;
}
