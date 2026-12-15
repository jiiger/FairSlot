import { z } from "zod";
import { SafeUserDtoSchema } from "./api";
import { UserRoleSchema } from "./credit";

/**
 * 邮箱密码登录入参契约（自动去首尾空格并转小写，对应 BR-AUTH-01）
 */
export const LoginInputSchema = z
  .object({
    email: z
      .string()
      .trim()
      .toLowerCase()
      .pipe(z.email("请输入有效的邮箱地址")),
    password: z
      .string()
      .min(6, "密码长度需为 6~72 位")
      .max(72, "密码长度需为 6~72 位"),
  })
  .strict();

export type LoginInput = z.infer<typeof LoginInputSchema>;

/**
 * JWT 会话载荷最小契约（仅存主体 ID 与角色，实时信用分/封禁状态由服务端读库获取）
 */
export const SessionPayloadSchema = z.object({
  sub: z.string().min(1),
  role: UserRoleSchema,
});

export type SessionPayload = z.infer<typeof SessionPayloadSchema>;

export const AuthUserDataSchema = z.object({
  user: SafeUserDtoSchema,
  /** 服务端虚拟时钟当前时刻（ISO UTC），供前端精确判定封禁冷却是否仍在生效 */
  serverNow: z.string().datetime().optional(),
});

export type AuthUserData = z.infer<typeof AuthUserDataSchema>;

export const LogoutDataSchema = z.object({
  loggedOut: z.literal(true),
});

export type LogoutData = z.infer<typeof LogoutDataSchema>;

/**
 * 确定性演示账号固定主键白名单（用于答辩快捷切换与 seed.ts 幂等重置）
 */
export const DEMO_USER_IDS = [
  "user_demo_a",
  "user_demo_b",
  "user_demo_admin",
] as const;

export const DemoUserIdSchema = z.enum(DEMO_USER_IDS);
export type DemoUserId = z.infer<typeof DemoUserIdSchema>;

export const DemoSwitchInputSchema = z
  .object({
    userId: DemoUserIdSchema,
  })
  .strict();

export type DemoSwitchInput = z.infer<typeof DemoSwitchInputSchema>;
