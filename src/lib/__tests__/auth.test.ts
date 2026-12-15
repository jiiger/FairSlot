import { describe, expect, it } from "vitest";
import { POST as demoSwitchHandler } from "@/app/api/auth/demo-switch/route";
import { POST as loginHandler } from "@/app/api/auth/login/route";
import { POST as logoutHandler } from "@/app/api/auth/logout/route";
import { GET as meHandler } from "@/app/api/auth/me/route";
import {
  SESSION_COOKIE_NAME,
  extractSessionTokenFromRequest,
  getSessionCookieOptions,
  hashPassword,
  requireAdmin,
  requireAuth,
  requireCronSecret,
  requireDemoPin,
  requireDemoSwitchEnabled,
  signSessionToken,
  timingSafeStringEqual,
  toSafeUserDto,
  verifyPassword,
  verifySessionToken,
  type AuthDbClient,
  type SafeUserDbRecord,
} from "../auth";
import { DemoSwitchInputSchema, LoginInputSchema } from "../contracts";

const TEST_JWT_SECRET = "fairslot-test-jwt-secret-32-chars-minimum";

function createInMemoryAuthDb(records: SafeUserDbRecord[]): AuthDbClient {
  const byId = new Map(records.map((r) => [r.id, r]));
  return {
    user: {
      findUnique: async ({ where }: { where: { id?: string } }) => {
        if (!where.id) return null;
        return byId.get(where.id) ?? null;
      },
    },
  } as unknown as AuthDbClient;
}

describe("M1 账号鉴权与安全守卫模块单元测试 (AC-AUTH-01 ~ AC-AUTH-06)", () => {
  const demoUser: SafeUserDbRecord = {
    id: "user_demo_a",
    email: "alice@fairslot.dev",
    name: "演示用户 A",
    role: "USER",
    creditScore: 85,
    bannedUntil: null,
  };

  const bannedUser: SafeUserDbRecord = {
    id: "user_banned",
    email: "bob@fairslot.dev",
    name: "冷却用户 B",
    role: "USER",
    creditScore: 55,
    bannedUntil: new Date("2026-12-21T00:00:00.000Z"),
  };

  const demoAdmin: SafeUserDbRecord = {
    id: "user_demo_admin",
    email: "admin@fairslot.dev",
    name: "场馆管理员",
    role: "ADMIN",
    creditScore: 100,
    bannedUntil: null,
  };

  it("AC-AUTH-01 / BR-AUTH-01: LoginInputSchema 归一化邮箱并校验密码长度", () => {
    const parsed = LoginInputSchema.safeParse({
      email: "  ALICE@fairslot.dev  ",
      password: "password123",
    });
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.email).toBe("alice@fairslot.dev");
    }

    expect(LoginInputSchema.safeParse({ email: "not-an-email", password: "password123" }).success).toBe(false);
    expect(LoginInputSchema.safeParse({ email: "a@b.com", password: "123" }).success).toBe(false);
  });

  it("密码哈希校验与常量时间比对正确工作", async () => {
    const hash = await hashPassword("fairslot2026");
    expect(hash).not.toBe("fairslot2026");
    expect(await verifyPassword("fairslot2026", hash)).toBe(true);
    expect(await verifyPassword("wrong-pass", hash)).toBe(false);

    expect(timingSafeStringEqual("202600", "202600")).toBe(true);
    expect(timingSafeStringEqual("202600", "202601")).toBe(false);
    expect(timingSafeStringEqual("short", "much-longer-secret")).toBe(false);
  });

  it("JWT 签发/验签拦截篡改、错误密钥、过期令牌与过短密钥", async () => {
    const token = await signSessionToken(
      { sub: demoUser.id, role: "USER" },
      { secret: TEST_JWT_SECRET },
    );
    expect(await verifySessionToken(token, { secret: TEST_JWT_SECRET })).toEqual({
      sub: demoUser.id,
      role: "USER",
    });

    // 篡改签名与错误密钥均返回 null
    expect(await verifySessionToken(`${token}tampered`, { secret: TEST_JWT_SECRET })).toBeNull();
    expect(
      await verifySessionToken(token, { secret: "another-secret-with-enough-length-123" }),
    ).toBeNull();

    // 已过期令牌返回 null
    const expired = await signSessionToken(
      { sub: demoUser.id, role: "USER" },
      { secret: TEST_JWT_SECRET, expiresIn: -10 },
    );
    expect(await verifySessionToken(expired, { secret: TEST_JWT_SECRET })).toBeNull();

    // 过短密钥抛出配置错误
    await expect(
      signSessionToken({ sub: demoUser.id, role: "USER" }, { secret: "too-short" }),
    ).rejects.toThrow(/JWT_SECRET/);
  });

  it("AC-AUTH-03 / BR-AUTH-02 / BR-AUTH-03: requireAuth 实时查库脱敏（含封禁态），并拦截无效态与退出清 Cookie", async () => {
    const db = createInMemoryAuthDb([demoUser, bannedUser]);
    const bannedToken = await signSessionToken(
      { sub: bannedUser.id, role: "USER" },
      { secret: TEST_JWT_SECRET },
    );

    const req = new Request("http://localhost/api/auth/me", {
      headers: { cookie: `other=1; ${SESSION_COOKIE_NAME}=${bannedToken}` },
    });
    expect(extractSessionTokenFromRequest(req)).toBe(bannedToken);

    const authOk = await requireAuth(req, { db, secret: TEST_JWT_SECRET });
    expect(authOk.ok).toBe(true);
    if (authOk.ok) {
      expect(authOk.user).toEqual(toSafeUserDto(bannedUser));
      expect(authOk.user.bannedUntil).toBe("2026-12-21T00:00:00.000Z");
      expect("passwordHash" in authOk.user).toBe(false);
    }

    // 未带 Cookie -> 401
    const noCookie = await requireAuth(new Request("http://localhost/api/auth/me"), {
      db,
      secret: TEST_JWT_SECRET,
    });
    expect(noCookie.ok).toBe(false);
    if (!noCookie.ok) {
      expect(noCookie.response.status).toBe(401);
    }

    // 用户已从数据库删除 -> 401
    const deletedToken = await signSessionToken(
      { sub: "user_deleted", role: "USER" },
      { secret: TEST_JWT_SECRET },
    );
    const deletedRes = await requireAuth(
      new Request("http://localhost/api/auth/me", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${deletedToken}` },
      }),
      { db, secret: TEST_JWT_SECRET },
    );
    expect(deletedRes.ok).toBe(false);
    if (!deletedRes.ok) {
      expect(deletedRes.response.status).toBe(401);
    }

    // 畸形百分号编码 Cookie 不抛 500，安全降级为未登录 (401)
    const malformedCookieReq = new Request("http://localhost/api/auth/me", {
      headers: { cookie: `${SESSION_COOKIE_NAME}=%E0%A4%A` },
    });
    expect(extractSessionTokenFromRequest(malformedCookieReq)).toBeNull();
    const malformedRes = await requireAuth(malformedCookieReq, { db, secret: TEST_JWT_SECRET });
    expect(malformedRes.ok).toBe(false);
    if (!malformedRes.ok) {
      expect(malformedRes.response.status).toBe(401);
    }

    // 登录接口遇到畸形 JSON 返回 400 VALIDATION_ERROR
    const badJsonLoginRes = await loginHandler(
      new Request("http://localhost/api/auth/login", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{bad-json",
      }),
    );
    expect(badJsonLoginRes.status).toBe(400);
    expect(await badJsonLoginRes.json()).toMatchObject({
      ok: false,
      error: { code: "VALIDATION_ERROR" },
    });

    // Cookie 安全选项与退出登录清 Cookie
    expect(getSessionCookieOptions(true)).toMatchObject({
      httpOnly: true,
      sameSite: "lax",
      secure: true,
      path: "/",
    });
    const logoutRes = await logoutHandler();
    expect(logoutRes.status).toBe(200);
    expect(await logoutRes.json()).toEqual({ ok: true, data: { loggedOut: true } });
    expect(logoutRes.headers.get("set-cookie")).toContain(`${SESSION_COOKIE_NAME}=;`);
    expect(logoutRes.headers.get("set-cookie")).toContain("Max-Age=0");
  });

  it("AC-AUTH-04 / BR-AUTH-04: requireAdmin 放行 ADMIN 并以 403 拦截 USER", async () => {
    const db = createInMemoryAuthDb([demoUser, demoAdmin]);
    const userToken = await signSessionToken(
      { sub: demoUser.id, role: "USER" },
      { secret: TEST_JWT_SECRET },
    );
    const adminToken = await signSessionToken(
      { sub: demoAdmin.id, role: "ADMIN" },
      { secret: TEST_JWT_SECRET },
    );

    const userAttempt = await requireAdmin(
      new Request("http://localhost/api/admin/venues", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${userToken}` },
      }),
      { db, secret: TEST_JWT_SECRET },
    );
    expect(userAttempt.ok).toBe(false);
    if (!userAttempt.ok) {
      expect(userAttempt.response.status).toBe(403);
      expect(await userAttempt.response.json()).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN" },
      });
    }

    const adminAttempt = await requireAdmin(
      new Request("http://localhost/api/admin/venues", {
        headers: { cookie: `${SESSION_COOKIE_NAME}=${adminToken}` },
      }),
      { db, secret: TEST_JWT_SECRET },
    );
    expect(adminAttempt.ok).toBe(true);
  });

  it("AC-AUTH-05 / BR-AUTH-05: 演示开关与 DEMO_PIN 双重门禁严格拦截", async () => {
    const switchOff = requireDemoSwitchEnabled({ ENABLE_DEMO_SWITCH: "false" });
    expect(switchOff.ok).toBe(false);
    if (!switchOff.ok) {
      expect(switchOff.response.status).toBe(403);
    }

    const demoEnv = { ENABLE_DEMO_SWITCH: "true", DEMO_PIN: "202600" };
    // 缺少 PIN -> 403 DEMO_PIN_REQUIRED
    const missingPin = requireDemoPin(new Request("http://localhost/api/demo/clock"), demoEnv);
    expect(missingPin.ok).toBe(false);
    if (!missingPin.ok) {
      expect(missingPin.response.status).toBe(403);
      expect(await missingPin.response.json()).toMatchObject({
        ok: false,
        error: { code: "DEMO_PIN_REQUIRED" },
      });
    }

    // 服务端未配 DEMO_PIN -> 绝不放行
    const emptyServerPin = requireDemoPin(
      new Request("http://localhost/api/demo/clock", { headers: { "x-demo-pin": "" } }),
      { ENABLE_DEMO_SWITCH: "true", DEMO_PIN: "" },
    );
    expect(emptyServerPin.ok).toBe(false);

    // 正确 PIN -> 放行
    const okPin = requireDemoPin(
      new Request("http://localhost/api/demo/clock", { headers: { "x-demo-pin": "202600" } }),
      demoEnv,
    );
    expect(okPin.ok).toBe(true);

    // 开关关闭时即便 PIN 正确也必须拦截
    const closedWithRightPin = requireDemoPin(
      new Request("http://localhost/api/demo/clock", { headers: { "x-demo-pin": "202600" } }),
      { ENABLE_DEMO_SWITCH: "false", DEMO_PIN: "202600" },
    );
    expect(closedWithRightPin.ok).toBe(false);
  });

  it("AC-AUTH-06 / BR-AUTH-06: requireCronSecret 仅放行匹配 Bearer 凭证", () => {
    const env = { CRON_SECRET: "super-secret-cron-token" };

    expect(requireCronSecret(new Request("http://localhost/api/cron/sweep"), env).ok).toBe(false);
    expect(
      requireCronSecret(
        new Request("http://localhost/api/cron/sweep", {
          headers: { authorization: "Basic abc" },
        }),
        env,
      ).ok,
    ).toBe(false);
    expect(
      requireCronSecret(
        new Request("http://localhost/api/cron/sweep", {
          headers: { authorization: "Bearer wrong-token" },
        }),
        env,
      ).ok,
    ).toBe(false);
    expect(
      requireCronSecret(
        new Request("http://localhost/api/cron/sweep", {
          headers: { authorization: "Bearer super-secret-cron-token" },
        }),
        { CRON_SECRET: "" },
      ).ok,
    ).toBe(false);
    expect(
      requireCronSecret(
        new Request("http://localhost/api/cron/sweep", {
          headers: { authorization: "Bearer super-secret-cron-token" },
        }),
        env,
      ).ok,
    ).toBe(true);
  });

  it("DemoSwitchInputSchema 仅放行确定性预设演示账号白名单", () => {
    expect(DemoSwitchInputSchema.safeParse({ userId: "user_demo_a" }).success).toBe(true);
    expect(DemoSwitchInputSchema.safeParse({ userId: "user_demo_b" }).success).toBe(true);
    expect(DemoSwitchInputSchema.safeParse({ userId: "user_demo_admin" }).success).toBe(true);
    expect(DemoSwitchInputSchema.safeParse({ userId: "user_arbitrary" }).success).toBe(false);
    expect(
      DemoSwitchInputSchema.safeParse({ userId: "user_demo_a", extra: true }).success,
    ).toBe(false);
  });

  it("GET /api/auth/me 与 POST /api/auth/demo-switch Route Handler 边界响应符合契约", async () => {
    const unauthMe = await meHandler(new Request("http://localhost/api/auth/me"));
    expect(unauthMe.status).toBe(401);
    expect(await unauthMe.json()).toMatchObject({
      ok: false,
      error: { code: "UNAUTHORIZED" },
    });

    const prevSwitch = process.env.ENABLE_DEMO_SWITCH;
    try {
      process.env.ENABLE_DEMO_SWITCH = "false";
      const closedRes = await demoSwitchHandler(
        new Request("http://localhost/api/auth/demo-switch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "user_demo_a" }),
        }),
      );
      expect(closedRes.status).toBe(403);

      process.env.ENABLE_DEMO_SWITCH = "true";
      const badJsonRes = await demoSwitchHandler(
        new Request("http://localhost/api/auth/demo-switch", {
          method: "POST",
          body: "{bad",
        }),
      );
      expect(badJsonRes.status).toBe(400);

      const badUserIdRes = await demoSwitchHandler(
        new Request("http://localhost/api/auth/demo-switch", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ userId: "not_allowed" }),
        }),
      );
      expect(badUserIdRes.status).toBe(400);
      expect(await badUserIdRes.json()).toMatchObject({
        ok: false,
        error: { code: "VALIDATION_ERROR" },
      });
    } finally {
      if (prevSwitch === undefined) {
        delete process.env.ENABLE_DEMO_SWITCH;
      } else {
        process.env.ENABLE_DEMO_SWITCH = prevSwitch;
      }
    }
  });
});
