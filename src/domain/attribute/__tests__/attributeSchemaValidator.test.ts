import { describe, expect, it } from "vitest";
import {
  matchesAttributeFilters,
  normalizeHistoricalAttributes,
  parseAttributeFilters,
  validateAttributeSchema,
  validateResourceAttributes,
  validateSchemaEvolution,
} from "@/domain/attribute/attributeSchemaValidator";
import { DomainError } from "@/domain/errors";
import type { AttributeSchemaDef } from "@/lib/contracts";

const GARAGE_SCHEMA: AttributeSchemaDef = [
  {
    key: "hasFastCharger",
    label: "快充桩",
    type: "boolean",
    required: true,
    defaultValue: false,
  },
  {
    key: "bayWidth",
    label: "车位宽度",
    type: "select",
    required: true,
    options: ["标准", "宽体"],
    defaultValue: "标准",
  },
  {
    key: "heightLimit",
    label: "限高",
    type: "number",
    required: true,
    min: 1.8,
    max: 3.0,
    unit: "m",
  },
  {
    key: "optionalRemark",
    label: "区域等级",
    type: "select",
    required: false,
    options: ["A", "B"],
  },
];

describe("AttributeSchemaValidator - Schema 定义与演进护栏 (BR-SPACE-05 / BR-SPACE-06)", () => {
  it("应通过合法三类动态字段 Schema 校验", () => {
    expect(validateAttributeSchema(GARAGE_SCHEMA)).toEqual(GARAGE_SCHEMA);
    expect(validateAttributeSchema([])).toEqual([]);
  });

  it("应拦截非数组 Schema、重复 key、非法 key、select 无效默认值或 number 区间反转", () => {
    expect(() => validateAttributeSchema("not-an-array")).toThrowError(DomainError);
    expect(() =>
      validateAttributeSchema([
        { key: "hasPower", label: "插座", type: "boolean", required: true },
        { key: "hasPower", label: "重复", type: "boolean", required: false },
      ]),
    ).toThrowError(DomainError);

    expect(() =>
      validateAttributeSchema([
        { key: "1badKey", label: "非法键", type: "boolean", required: true },
      ]),
    ).toThrowError(DomainError);

    expect(() =>
      validateAttributeSchema([
        {
          key: "floor",
          label: "材质",
          type: "select",
          required: true,
          options: ["塑胶"],
          defaultValue: "木地板",
        },
      ]),
    ).toThrowError(DomainError);

    expect(() =>
      validateAttributeSchema([
        { key: "height", label: "限高", type: "number", required: true, min: 3, max: 2 },
      ]),
    ).toThrowError(DomainError);
  });

  it("Schema 演进允许新增字段，但禁止修改已有字段的 type", () => {
    const evolved = validateSchemaEvolution(GARAGE_SCHEMA, [
      ...GARAGE_SCHEMA,
      { key: "nearElevator", label: "近电梯", type: "boolean", required: false },
    ]);
    expect(evolved).toHaveLength(GARAGE_SCHEMA.length + 1);

    try {
      validateSchemaEvolution(GARAGE_SCHEMA, [
        { key: "hasFastCharger", label: "快充桩", type: "select", required: true, options: ["有", "无"] },
      ]);
      expect.unreachable("修改已有字段 type 应抛出 POLICY_VIOLATION");
    } catch (err) {
      expect(err).toBeInstanceOf(DomainError);
      expect((err as DomainError).code).toBe("POLICY_VIOLATION");
      expect((err as DomainError).field).toBe("hasFastCharger");
    }
  });
});

describe("AttributeSchemaValidator - 资源属性严格写入与历史渐进兼容 (BR-SPACE-06)", () => {
  it("严格写入模式应回填 defaultValue，省略无默认值非必填字段，并接受临界值 min/max", () => {
    const normalized = validateResourceAttributes(GARAGE_SCHEMA, {
      heightLimit: 1.8,
    });
    expect(normalized).toEqual({
      hasFastCharger: false,
      bayWidth: "标准",
      heightLimit: 1.8,
    });

    const upperBound = validateResourceAttributes(GARAGE_SCHEMA, {
      hasFastCharger: true,
      bayWidth: "宽体",
      heightLimit: 3.0,
      optionalRemark: "A",
    });
    expect(upperBound).toEqual({
      hasFastCharger: true,
      bayWidth: "宽体",
      heightLimit: 3.0,
      optionalRemark: "A",
    });
  });

  it("严格写入模式应拦截非对象、未知 key、缺失无默认值必填项、类型不符与数值越界", () => {
    expect(() => validateResourceAttributes(GARAGE_SCHEMA, null)).toThrowError(DomainError);
    expect(() => validateResourceAttributes(GARAGE_SCHEMA, [])).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { heightLimit: 2.2, unknownKey: 1 }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { hasFastCharger: true }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { hasFastCharger: "true", heightLimit: 2.2 }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { bayWidth: "超宽", heightLimit: 2.2 }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { heightLimit: Number.NaN }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { heightLimit: 1.79 }),
    ).toThrowError(DomainError);
    expect(() =>
      validateResourceAttributes(GARAGE_SCHEMA, { heightLimit: 3.01 }),
    ).toThrowError(DomainError);
  });

  it("历史渐进兼容读取模式对缺失后增字段、脏数据与非对象入参不应报错", () => {
    // 历史资源缺失后增字段：有默认值补齐，无默认值保持未设置
    expect(
      normalizeHistoricalAttributes(GARAGE_SCHEMA, {
        hasFastCharger: true,
      }),
    ).toEqual({
      hasFastCharger: true,
      bayWidth: "标准",
    });

    // 非法历史值按类型回落默认值或忽略
    expect(
      normalizeHistoricalAttributes(GARAGE_SCHEMA, {
        hasFastCharger: "invalid",
        bayWidth: "已下线选项",
        heightLimit: 2.4,
        optionalRemark: "B",
      }),
    ).toEqual({
      hasFastCharger: false,
      bayWidth: "标准",
      heightLimit: 2.4,
      optionalRemark: "B",
    });

    expect(normalizeHistoricalAttributes(GARAGE_SCHEMA, null)).toEqual({
      hasFastCharger: false,
      bayWidth: "标准",
    });
  });
});

describe("AttributeSchemaValidator - 动态筛选解析与 AND 组合匹配 (BR-SPACE-07)", () => {
  it("空筛选或 null/undefined 值应返回空筛选集合并匹配任意资源", () => {
    const empty1 = parseAttributeFilters(GARAGE_SCHEMA, undefined);
    const empty2 = parseAttributeFilters(GARAGE_SCHEMA, { hasFastCharger: undefined, bayWidth: null });

    expect(empty1).toEqual({
      exactMatches: {},
      ginPushdownMatches: {},
      numberRanges: {},
      normalized: {},
    });
    expect(empty2).toEqual({
      exactMatches: {},
      ginPushdownMatches: {},
      numberRanges: {},
      normalized: {},
    });
    expect(matchesAttributeFilters({ heightLimit: 2.2 }, empty1)).toBe(true);
  });

  it("应拆分 boolean/select 精确等值与 number 区间，并精准区分 GIN 下推子集与单边区间", () => {
    const parsed = parseAttributeFilters(GARAGE_SCHEMA, {
      hasFastCharger: true,
      bayWidth: "宽体",
      heightLimit: { min: 2.2, max: 2.8 },
    });

    // hasFastCharger=true (≠ defaultValue false)、bayWidth="宽体" (≠ defaultValue "标准")，均可安全下推 GIN
    expect(parsed.exactMatches).toEqual({ hasFastCharger: true, bayWidth: "宽体" });
    expect(parsed.ginPushdownMatches).toEqual({ hasFastCharger: true, bayWidth: "宽体" });
    expect(parsed.numberRanges).toEqual({ heightLimit: { min: 2.2, max: 2.8 } });

    // 当筛选值恰好等于 defaultValue 时，不下推 GIN @> 以避免漏召回历史缺失该键的资源；无默认值字段可安全下推
    const defaultValueFilter = parseAttributeFilters(GARAGE_SCHEMA, {
      hasFastCharger: false,
      bayWidth: "标准",
      optionalRemark: "A",
    });
    expect(defaultValueFilter.exactMatches).toEqual({
      hasFastCharger: false,
      bayWidth: "标准",
      optionalRemark: "A",
    });
    expect(defaultValueFilter.ginPushdownMatches).toEqual({ optionalRemark: "A" });

    // 单边 min 与单边 max 闭区间解析与匹配
    const minOnly = parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: { min: 2.4 } });
    expect(minOnly.numberRanges).toEqual({ heightLimit: { min: 2.4 } });
    expect(matchesAttributeFilters({ heightLimit: 2.4 }, minOnly)).toBe(true);
    expect(matchesAttributeFilters({ heightLimit: 2.39 }, minOnly)).toBe(false);

    const maxOnly = parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: { max: 2.4 } });
    expect(maxOnly.numberRanges).toEqual({ heightLimit: { max: 2.4 } });
    expect(matchesAttributeFilters({ heightLimit: 2.4 }, maxOnly)).toBe(true);
    expect(matchesAttributeFilters({ heightLimit: 2.41 }, maxOnly)).toBe(false);

    // 边界命中（min 与 max 闭区间）
    expect(
      matchesAttributeFilters({ hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.2 }, parsed),
    ).toBe(true);
    expect(
      matchesAttributeFilters({ hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.8 }, parsed),
    ).toBe(true);

    // 任一维度不满足即返回 false
    expect(
      matchesAttributeFilters({ hasFastCharger: false, bayWidth: "宽体", heightLimit: 2.5 }, parsed),
    ).toBe(false);
    expect(
      matchesAttributeFilters({ hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.19 }, parsed),
    ).toBe(false);
    expect(
      matchesAttributeFilters({ hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.81 }, parsed),
    ).toBe(false);
    expect(
      matchesAttributeFilters({ hasFastCharger: true, bayWidth: "宽体" }, parsed),
    ).toBe(false);
  });

  it("应拦截非法筛选载体、未知 key、类型不符及数值范围异常（空范围/非有限数/min>max）", () => {
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, "not-object")).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { nonExist: true })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { hasFastCharger: "yes" })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { bayWidth: "未知" })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: 2.2 })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: {} })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: { min: "2" } })).toThrowError(DomainError);
    expect(() => parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: { max: Number.POSITIVE_INFINITY } })).toThrowError(DomainError);
    expect(() =>
      parseAttributeFilters(GARAGE_SCHEMA, { heightLimit: { min: 2.6, max: 2.2 } }),
    ).toThrowError(DomainError);
  });
});
