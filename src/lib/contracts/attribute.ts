import { z } from "zod";

export const SPACE_NODE_SLUG_REGEX = /^[a-z0-9-]+$/;
export const ATTRIBUTE_KEY_REGEX = /^[a-zA-Z][a-zA-Z0-9_]{0,31}$/;

export const SpaceNodeSlugSchema = z
  .string()
  .min(1, "slug 不能为空")
  .max(64, "slug 长度不能超过 64")
  .regex(SPACE_NODE_SLUG_REGEX, "slug 仅允许小写字母、数字和连字符");

const AttributeBaseFields = {
  key: z
    .string()
    .regex(ATTRIBUTE_KEY_REGEX, "属性 key 必须以字母开头，仅含字母/数字/下划线且不超过 32 位"),
  label: z.string().trim().min(1, "属性显示名称不能为空").max(64),
  required: z.boolean(),
};

export const BooleanAttributeFieldDefSchema = z
  .object({
    ...AttributeBaseFields,
    type: z.literal("boolean"),
    defaultValue: z.boolean().optional(),
  })
  .strict();

export const SelectAttributeFieldDefSchema = z
  .object({
    ...AttributeBaseFields,
    type: z.literal("select"),
    options: z.array(z.string().trim().min(1)).min(1, "下拉选项至少包含 1 个值"),
    defaultValue: z.string().trim().min(1).optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    const uniqueOptions = new Set(field.options);
    if (uniqueOptions.size !== field.options.length) {
      ctx.addIssue({
        code: "custom",
        path: ["options"],
        message: "下拉选项不能包含重复值",
      });
    }
    if (field.defaultValue !== undefined && !uniqueOptions.has(field.defaultValue)) {
      ctx.addIssue({
        code: "custom",
        path: ["defaultValue"],
        message: "默认值必须包含在 options 列表中",
      });
    }
  });

export const NumberAttributeFieldDefSchema = z
  .object({
    ...AttributeBaseFields,
    type: z.literal("number"),
    min: z.number().finite().optional(),
    max: z.number().finite().optional(),
    unit: z.string().trim().min(1).max(16).optional(),
  })
  .strict()
  .superRefine((field, ctx) => {
    if (field.min !== undefined && field.max !== undefined && field.min > field.max) {
      ctx.addIssue({
        code: "custom",
        path: ["max"],
        message: "数值上限 max 不能小于下限 min",
      });
    }
  });

export const AttributeFieldDefSchema = z.discriminatedUnion("type", [
  BooleanAttributeFieldDefSchema,
  SelectAttributeFieldDefSchema,
  NumberAttributeFieldDefSchema,
]);

export type AttributeFieldDef = z.infer<typeof AttributeFieldDefSchema>;

export const AttributeSchemaDefSchema = z
  .array(AttributeFieldDefSchema)
  .superRefine((fields, ctx) => {
    const seen = new Set<string>();
    fields.forEach((field, index) => {
      if (seen.has(field.key)) {
        ctx.addIssue({
          code: "custom",
          path: [index, "key"],
          message: `属性 key "${field.key}" 重复定义`,
        });
      }
      seen.add(field.key);
    });
  });

export type AttributeSchemaDef = z.infer<typeof AttributeSchemaDefSchema>;
