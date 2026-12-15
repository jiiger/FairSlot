import {
  AttributeSchemaDefSchema,
  type AttributeFieldDef,
  type AttributeFilterMap,
  type AttributePrimitiveValue,
  type AttributeSchemaDef,
  type NumberRangeFilter,
} from "@/lib/contracts";
import { DomainError } from "@/domain/errors";

export interface ParsedAttributeFilters {
  /** 所有校验通过后的精确等值子集（boolean / select），用于内存侧精确校验 */
  exactMatches: Record<string, boolean | string>;
  /** 可安全下推 PostgreSQL JSONB `@>` GIN 索引的精确等值子集（排除恰好等于 defaultValue 的项，防漏召回历史缺失键资源） */
  ginPushdownMatches: Record<string, boolean | string>;
  /** 数值闭区间条件（min / max） */
  numberRanges: Record<string, NumberRangeFilter>;
  /** 所有校验通过后的规范化筛选映射 */
  normalized: AttributeFilterMap;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function formatIssuePath(path: PropertyKey[]): string | undefined {
  if (path.length === 0) return undefined;
  return path.map(String).join(".");
}

/**
 * 校验场馆动态属性 Schema 定义（BR-SPACE-05）
 */
export function validateAttributeSchema(rawSchema: unknown): AttributeSchemaDef {
  const parsed = AttributeSchemaDefSchema.safeParse(rawSchema);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new DomainError(
      "VALIDATION_ERROR",
      issue.message,
      formatIssuePath(issue.path),
    );
  }
  return parsed.data;
}

/**
 * 校验 Schema 演进护栏：禁止更改已有字段的 type（BR-SPACE-06，供 Day 5 场景构建器复用）
 */
export function validateSchemaEvolution(
  oldSchema: AttributeSchemaDef,
  rawNewSchema: unknown,
): AttributeSchemaDef {
  const validatedOld = validateAttributeSchema(oldSchema);
  const validatedNew = validateAttributeSchema(rawNewSchema);
  const oldTypeByKey = new Map(validatedOld.map((field) => [field.key, field.type]));

  for (const field of validatedNew) {
    const prevType = oldTypeByKey.get(field.key);
    if (prevType !== undefined && prevType !== field.type) {
      throw new DomainError(
        "POLICY_VIOLATION",
        `禁止修改已有属性 "${field.key}" 的字段类型 (${prevType} -> ${field.type})`,
        field.key,
      );
    }
  }
  return validatedNew;
}

function validateNumberFieldValue(
  field: Extract<AttributeFieldDef, { type: "number" }>,
  value: unknown,
): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `属性 "${field.label}" 必须为有效数字`,
      field.key,
    );
  }
  if (field.min !== undefined && value < field.min) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `属性 "${field.label}" 不能小于 ${field.min}`,
      field.key,
    );
  }
  if (field.max !== undefined && value > field.max) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `属性 "${field.label}" 不能大于 ${field.max}`,
      field.key,
    );
  }
  return value;
}

function validateSingleFieldValue(
  field: AttributeFieldDef,
  value: unknown,
): AttributePrimitiveValue {
  if (field.type === "boolean") {
    if (typeof value !== "boolean") {
      throw new DomainError(
        "VALIDATION_ERROR",
        `属性 "${field.label}" 必须为布尔值`,
        field.key,
      );
    }
    return value;
  }
  if (field.type === "select") {
    if (typeof value !== "string" || !field.options.includes(value)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `属性 "${field.label}" 的取值不在允许选项内`,
        field.key,
      );
    }
    return value;
  }
  return validateNumberFieldValue(field, value);
}

function resolveDefaultValue(
  field: AttributeFieldDef,
): AttributePrimitiveValue | undefined {
  if (field.type === "number") {
    return undefined;
  }
  return field.defaultValue;
}

/**
 * 严格写入模式：校验资源 attributes 并回填有 defaultValue 的缺失项（BR-SPACE-06）
 */
export function validateResourceAttributes(
  schema: AttributeSchemaDef,
  rawAttributes: unknown,
): Record<string, AttributePrimitiveValue> {
  if (!isPlainRecord(rawAttributes)) {
    throw new DomainError("VALIDATION_ERROR", "资源属性必须为键值对象", "attributes");
  }
  const fieldByKey = new Map(schema.map((field) => [field.key, field]));
  for (const key of Object.keys(rawAttributes)) {
    if (!fieldByKey.has(key)) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `存在未在场馆 Schema 中定义的属性 "${key}"`,
        key,
      );
    }
  }

  const result: Record<string, AttributePrimitiveValue> = {};
  for (const field of schema) {
    const rawValue = rawAttributes[field.key];
    if (rawValue === undefined || rawValue === null) {
      const fallback = resolveDefaultValue(field);
      if (fallback !== undefined) {
        result[field.key] = fallback;
      } else if (field.required) {
        throw new DomainError(
          "VALIDATION_ERROR",
          `缺少必填属性 "${field.label}"`,
          field.key,
        );
      }
      continue;
    }
    result[field.key] = validateSingleFieldValue(field, rawValue);
  }
  return result;
}

function isCompatibleHistoricalValue(
  field: AttributeFieldDef,
  value: unknown,
): value is AttributePrimitiveValue {
  if (field.type === "boolean") return typeof value === "boolean";
  if (field.type === "select") {
    return typeof value === "string" && field.options.includes(value);
  }
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * 渐进兼容读取模式：兼容历史资源缺失后增字段，有 defaultValue 时自动补齐（BR-SPACE-06）
 */
export function normalizeHistoricalAttributes(
  schema: AttributeSchemaDef,
  rawAttributes: unknown,
): Record<string, AttributePrimitiveValue> {
  const source = isPlainRecord(rawAttributes) ? rawAttributes : {};
  const result: Record<string, AttributePrimitiveValue> = {};

  for (const field of schema) {
    const rawValue = source[field.key];
    if (isCompatibleHistoricalValue(field, rawValue)) {
      result[field.key] = rawValue;
      continue;
    }
    const fallback = resolveDefaultValue(field);
    if (fallback !== undefined) {
      result[field.key] = fallback;
    }
  }
  return result;
}

function assertOptionalFiniteNumber(
  value: unknown,
  label: string,
  fieldPath: string,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new DomainError("VALIDATION_ERROR", `${label}必须为有效数字`, fieldPath);
  }
  return value;
}

function parseNumberRangeFilter(
  field: Extract<AttributeFieldDef, { type: "number" }>,
  rawValue: unknown,
): NumberRangeFilter {
  if (!isPlainRecord(rawValue)) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `数值筛选 "${field.label}" 必须为包含 min/max 的范围对象`,
      field.key,
    );
  }
  const min = assertOptionalFiniteNumber(
    rawValue.min,
    `属性 "${field.label}" 的最小值`,
    `${field.key}.min`,
  );
  const max = assertOptionalFiniteNumber(
    rawValue.max,
    `属性 "${field.label}" 的最大值`,
    `${field.key}.max`,
  );
  if (min === undefined && max === undefined) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `数值筛选 "${field.label}" 至少需提供 min 或 max`,
      field.key,
    );
  }
  if (min !== undefined && max !== undefined && min > max) {
    throw new DomainError(
      "VALIDATION_ERROR",
      `属性 "${field.label}" 筛选最小值不能大于最大值`,
      field.key,
    );
  }
  const range: NumberRangeFilter = {};
  if (min !== undefined) range.min = min;
  if (max !== undefined) range.max = max;
  return range;
}

/**
 * 解析并校验动态属性筛选条件（BR-SPACE-07），拆分出可下推 GIN `@>` 的精确子集与数值区间
 */
export function parseAttributeFilters(
  schema: AttributeSchemaDef,
  rawFilters: unknown,
): ParsedAttributeFilters {
  if (rawFilters === undefined || rawFilters === null) {
    return { exactMatches: {}, ginPushdownMatches: {}, numberRanges: {}, normalized: {} };
  }
  if (!isPlainRecord(rawFilters)) {
    throw new DomainError("VALIDATION_ERROR", "筛选条件必须为 JSON 对象", "filters");
  }
  const fieldByKey = new Map(schema.map((field) => [field.key, field]));
  const exactMatches: Record<string, boolean | string> = {};
  const ginPushdownMatches: Record<string, boolean | string> = {};
  const numberRanges: Record<string, NumberRangeFilter> = {};
  const normalized: AttributeFilterMap = {};

  for (const [key, rawValue] of Object.entries(rawFilters)) {
    if (rawValue === undefined || rawValue === null) continue;
    const field = fieldByKey.get(key);
    if (!field) {
      throw new DomainError(
        "VALIDATION_ERROR",
        `不支持的筛选属性 "${key}"`,
        key,
      );
    }
    if (field.type === "number") {
      const range = parseNumberRangeFilter(field, rawValue);
      numberRanges[key] = range;
      normalized[key] = range;
    } else {
      const value = validateSingleFieldValue(field, rawValue) as boolean | string;
      exactMatches[key] = value;
      normalized[key] = value;
      if (field.defaultValue === undefined || value !== field.defaultValue) {
        ginPushdownMatches[key] = value;
      }
    }
  }
  return { exactMatches, ginPushdownMatches, numberRanges, normalized };
}

/**
 * 内存侧校验资源归一化属性是否满足解析后的多属性 AND 筛选条件（BR-SPACE-07）
 */
export function matchesAttributeFilters(
  normalizedAttributes: Record<string, AttributePrimitiveValue>,
  filters: ParsedAttributeFilters,
): boolean {
  for (const [key, expected] of Object.entries(filters.exactMatches)) {
    if (normalizedAttributes[key] !== expected) {
      return false;
    }
  }
  for (const [key, range] of Object.entries(filters.numberRanges)) {
    const actual = normalizedAttributes[key];
    if (typeof actual !== "number") return false;
    if (range.min !== undefined && actual < range.min) return false;
    if (range.max !== undefined && actual > range.max) return false;
  }
  return true;
}
