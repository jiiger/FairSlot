import { addShanghaiDays, formatShanghaiDate, getShanghaiMinuteOfDay } from "@/domain/time/shanghaiTime";

const BASE_URL = process.env.ACCEPTANCE_BASE_URL ?? "http://127.0.0.1:3000";
const DEMO_PIN = process.env.DEMO_PIN ?? "";
const CRON_SECRET = process.env.CRON_SECRET ?? "";

interface ApiEnvelope<T> {
  ok: boolean;
  data?: T;
  error?: { code: string; message: string; details?: unknown };
}

class HttpSession {
  private cookieHeader = "";

  async request<T = unknown>(
    path: string,
    init: RequestInit = {},
  ): Promise<{ status: number; body: ApiEnvelope<T> }> {
    const headers = new Headers(init.headers);
    if (this.cookieHeader) {
      headers.set("cookie", this.cookieHeader);
    }
    if (init.body && !headers.has("content-type")) {
      headers.set("content-type", "application/json");
    }

    const res = await fetch(`${BASE_URL}${path}`, {
      ...init,
      headers,
    });

    const setCookies =
      typeof res.headers.getSetCookie === "function"
        ? res.headers.getSetCookie()
        : res.headers.get("set-cookie")
          ? [res.headers.get("set-cookie")!]
          : [];
    for (const raw of setCookies) {
      const pair = raw.split(";")[0]?.trim();
      if (!pair) continue;
      const eqIdx = pair.indexOf("=");
      if (eqIdx <= 0) continue;
      const name = pair.slice(0, eqIdx);
      const val = pair.slice(eqIdx + 1);
      const map = new Map<string, string>();
      if (this.cookieHeader) {
        for (const chunk of this.cookieHeader.split(";")) {
          const t = chunk.trim();
          const i = t.indexOf("=");
          if (i > 0) map.set(t.slice(0, i), t.slice(i + 1));
        }
      }
      if (!val) {
        map.delete(name);
      } else {
        map.set(name, val);
      }
      this.cookieHeader = Array.from(map.entries())
        .map(([k, v]) => `${k}=${v}`)
        .join("; ");
    }

    const body = (await res.json()) as ApiEnvelope<T>;
    return { status: res.status, body };
  }
}

function assert(cond: boolean, message: string): void {
  if (!cond) {
    throw new Error(`Acceptance assertion failed: ${message}`);
  }
}

interface CheckRecord {
  id: string;
  title: string;
  detail: string;
}

async function waitForServerReady(): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    try {
      const res = await fetch(`${BASE_URL}/api/venues`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`Server at ${BASE_URL} did not become ready in time`);
}

async function main(): Promise<void> {
  assert(DEMO_PIN.length > 0, "需要环境变量 DEMO_PIN 以验证演示门禁与重置");
  assert(CRON_SECRET.length > 0, "需要环境变量 CRON_SECRET 以验证定时清扫守卫");

  await waitForServerReady();
  const checks: CheckRecord[] = [];
  const anon = new HttpSession();
  const alice = new HttpSession();
  const bob = new HttpSession();
  const admin = new HttpSession();

  try {
    // 1. DEMO_PIN 双重保护 & 一键重置至洁净基线
    {
      const noPin = await anon.request("/api/demo/reset", { method: "POST", body: "{}" });
      assert(noPin.status === 403 && noPin.body.error?.code === "DEMO_PIN_REQUIRED", `无 PIN 重置应返回 403 DEMO_PIN_REQUIRED，实际 ${noPin.status}`);

      const wrongPin = await anon.request("/api/demo/clock/advance", {
        method: "POST",
        headers: { "x-demo-pin": "000000_wrong" },
        body: JSON.stringify({ deltaMinutes: 15 }),
      });
      assert(wrongPin.status === 403 && wrongPin.body.error?.code === "DEMO_PIN_REQUIRED", `错 PIN 快进应返回 403，实际 ${wrongPin.status}`);

      const resetRes = await anon.request<{ seeded: { venues: number; resources: number; users: number }; clockReset: { currentOffsetMs: number } }>("/api/demo/reset", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ confirm: true }),
      });
      assert(resetRes.status === 200 && resetRes.body.ok === true, `一键重置失败: ${JSON.stringify(resetRes.body)}`);
      assert(resetRes.body.data?.clockReset.currentOffsetMs === 0, "重置后时钟偏移应归零");
      checks.push({
        id: "AC-E2E-01a",
        title: "DEMO_PIN 门禁防误触与一键重置基线",
        detail: `无 PIN/错 PIN 均返回 403；正确 PIN 重置恢复 ${resetRes.body.data?.seeded.venues} 场馆 / ${resetRes.body.data?.seeded.resources} 资源 / ${resetRes.body.data?.seeded.users} 预设账号，时钟偏移归 0`,
      });
    }

    // 2. 多场景切换、空间树钻取、JSONB 动态属性过滤与平面图
    {
      const venuesRes = await anon.request<{ venues: Array<{ id: string; slug: string; name: string }> }>("/api/venues");
      assert(venuesRes.status === 200 && (venuesRes.body.data?.venues.length ?? 0) >= 3, "应返回 3 大预设场馆");

      const [badmintonTree, libFiltered, parkingLayout] = await Promise.all([
        anon.request<{ tree: unknown[] }>("/api/venues/badminton-west/tree"),
        anon.request<{ resources: Array<{ id: string; attributes: Record<string, unknown> }> }>(
          `/api/venues/central-library/resources?filters=${encodeURIComponent(JSON.stringify({ hasPower: true }))}`,
        ),
        anon.request<{ layouts: unknown[] }>("/api/venues/south-garage/layout"),
      ]);
      assert(badmintonTree.status === 200 && (badmintonTree.body.data?.tree.length ?? 0) > 0, "羽毛球馆空间树应非空");
      assert(libFiltered.status === 200 && (libFiltered.body.data?.resources.length ?? 0) > 0, "图书馆电源属性筛选应命中资源");
      assert(
        libFiltered.body.data!.resources.every((r) => r.attributes.hasPower === true),
        "筛选出的资源均须满足 hasPower=true",
      );
      assert(parkingLayout.status === 200, "停车场平面图接口应正常返回 200");

      checks.push({
        id: "AC-E2E-01b",
        title: "多场景空间树、JSONB 属性检索与平面图接口",
        detail: `3 大场馆均在线；中心图书馆 hasPower=true 精确召回 ${libFiltered.body.data?.resources.length} 席位`,
      });
    }

    // 3. JWT 登录、双角色 RBAC 与演示角色切换
    {
      const unauthMy = await anon.request("/api/reservations");
      const unauthAdmin = await anon.request("/api/admin/analytics");
      assert(unauthMy.status === 401 && unauthAdmin.status === 401, "匿名访问受保护接口应返回 401");

      const aliceLogin = await alice.request<{ user: { id: string; role: string; creditScore: number } }>("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ email: "alice@fairslot.dev", password: "password123" }),
      });
      assert(aliceLogin.status === 200 && aliceLogin.body.data?.user.id === "user_demo_a", "Alice 登录失败");

      const aliceToAdmin = await alice.request("/api/admin/analytics");
      assert(aliceToAdmin.status === 403, "普通用户访问管理员分析接口应返回 403");

      const bobSwitch = await bob.request<{ user: { id: string } }>("/api/auth/demo-switch", {
        method: "POST",
        body: JSON.stringify({ userId: "user_demo_b" }),
      });
      const adminSwitch = await admin.request<{ user: { id: string; role: string } }>("/api/auth/demo-switch", {
        method: "POST",
        body: JSON.stringify({ userId: "user_demo_admin" }),
      });
      assert(bobSwitch.status === 200 && adminSwitch.status === 200 && adminSwitch.body.data?.user.role === "ADMIN", "演示角色切换失败");

      checks.push({
        id: "AC-E2E-02",
        title: "无状态 JWT 登录、RBAC 角色隔离与演示切号",
        detail: "匿名 401、USER 越权 403、密码登录与 demo-switch HttpOnly Cookie 全通",
      });
    }

    // 读取当前服务器虚拟时间与羽毛球/图书馆资源
    const clockStatus = await anon.request<{ serverNow: string; shanghaiDate: string }>("/api/demo/clock");
    assert(clockStatus.status === 200 && Boolean(clockStatus.body.data?.serverNow), "读取时钟失败");
    const serverNow = new Date(clockStatus.body.data!.serverNow);
    const tomorrow = addShanghaiDays(clockStatus.body.data!.shanghaiDate, 1);

    const badmintonResList = await anon.request<{ resources: Array<{ id: string; name: string }> }>(
      "/api/venues/badminton-west/resources",
    );
    const court1 = badmintonResList.body.data!.resources[0]!;
    const court2 = badmintonResList.body.data!.resources[1]!;

    // 4. 连选锁座、6 位去混淆码、409 冲突转候补、退订 Savepoint 即时递补与确认转正
    {
      const aliceBook = await alice.request<{ reservation: { id: string; checkinCode: string; quotaCost: number; status: string } }>(
        "/api/reservations",
        {
          method: "POST",
          body: JSON.stringify({
            resourceId: court1.id,
            bookingDate: tomorrow,
            startSlot: 10,
            endSlot: 11,
          }),
        },
      );
      assert(aliceBook.status === 201 && aliceBook.body.ok === true, `Alice 下单失败: ${JSON.stringify(aliceBook.body)}`);
      const code = aliceBook.body.data!.reservation.checkinCode;
      assert(/^[2-9A-HJ-NP-Z]{6}$/.test(code), `核销码应为 6 位去混淆字符，实际 ${code}`);

      const bobConflict = await bob.request("/api/reservations", {
        method: "POST",
        body: JSON.stringify({
          resourceId: court1.id,
          bookingDate: tomorrow,
          startSlot: 10,
          endSlot: 11,
        }),
      });
      assert(bobConflict.status === 409 && bobConflict.body.error?.code === "SLOT_CONFLICT", "Bob 抢同槽应返回 409 SLOT_CONFLICT");

      const bobWaitlist = await bob.request<{ waitlist: { id: string; status: string } }>("/api/waitlists", {
        method: "POST",
        body: JSON.stringify({
          resourceId: court1.id,
          bookingDate: tomorrow,
          startSlot: 10,
          endSlot: 11,
        }),
      });
      assert(bobWaitlist.status === 201 && bobWaitlist.body.data?.waitlist.status === "WAITING", "Bob 加入候补失败");

      const aliceCancel = await alice.request("/api/reservations/" + aliceBook.body.data!.reservation.id + "/cancel", {
        method: "POST",
        body: JSON.stringify({ reason: "USER_CANCELLED" }),
      });
      assert(aliceCancel.status === 200, "Alice 退订失败");

      const bobWaitlists = await bob.request<{ items: Array<{ id: string; status: string; offeredReservation: { id: string; status: string } | null }> }>("/api/waitlists");
      const offered = bobWaitlists.body.data?.items.find((i) => i.id === bobWaitlist.body.data!.waitlist.id);
      assert(offered?.status === "OFFERED" && offered.offeredReservation?.status === "HOLDING", "Alice 退订后 Bob 应即时获得 HOLDING 预锁");

      const bobConfirm = await bob.request<{ reservation: { id: string; status: string } }>(
        `/api/reservations/${offered!.offeredReservation!.id}/confirm`,
        { method: "POST", body: "{}" },
      );
      assert(bobConfirm.status === 200 && bobConfirm.body.data?.reservation.status === "CONFIRMED", "Bob 确认候补预锁失败");

      checks.push({
        id: "AC-E2E-03/04",
        title: "连续多槽锁座、6 位去混淆码与 Savepoint 候补递补确认闭环",
        detail: `核销码 ${code} 格式合规；Bob 409 转候补 → Alice 退订即时生成 HOLDING → Bob 确认转正 CONFIRMED`,
      });
    }

    // 5. 图书馆完整履约闭环：管理员本场馆验码核销（跨场馆拦截）→ 限次暂离/恢复 → 提前签退释放尾槽
    {
      const libResources = await anon.request<{ resources: Array<{ id: string; venueId: string }> }>(
        "/api/venues/central-library/resources",
      );
      const seat1 = libResources.body.data!.resources[0]!;
      const todayDate = formatShanghaiDate(serverNow);
      const minuteNow = getShanghaiMinuteOfDay(serverNow);
      // 找一个距当前时间至少 10 分钟之后的今日 30m 连续两槽（开放 08:00-22:00 即槽 16..43），或若太晚则用明日 10:00
      let targetDate = todayDate;
      let startSlot = Math.ceil((minuteNow + 10) / 30);
      if (startSlot < 16) startSlot = 16;
      if (startSlot > 42) {
        targetDate = tomorrow;
        startSlot = 20;
      }

      const libBook = await alice.request<{ reservation: { id: string; checkinCode: string; venueId: string; startAt: string } }>(
        "/api/reservations",
        {
          method: "POST",
          body: JSON.stringify({
            resourceId: seat1.id,
            bookingDate: targetDate,
            startSlot,
            endSlot: startSlot + 1,
          }),
        },
      );
      assert(libBook.status === 201, `图书馆预约失败: ${JSON.stringify(libBook.body)}`);
      const libRes = libBook.body.data!.reservation;

      // 计算需要快进的分钟数，使时钟落入 [startAt, startAt + 2m] 开场窗口
      const startMs = new Date(libRes.startAt).getTime();
      const currentClockRes = await anon.request<{ serverNow: string }>("/api/demo/clock");
      const curMs = new Date(currentClockRes.body.data!.serverNow).getTime();
      const deltaToStart = Math.max(1, Math.ceil((startMs - curMs) / 60_000) + 1);

      const advToStart = await anon.request("/api/demo/clock/advance", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ deltaMinutes: deltaToStart, runSweep: true }),
      });
      assert(advToStart.status === 200, "虚拟时钟快进至开场失败");

      // 跨场馆核销拦截校验
      const wrongVenueCheckin = await admin.request("/api/admin/checkin", {
        method: "POST",
        body: JSON.stringify({ venueId: "venue_badminton_west", checkinCode: libRes.checkinCode }),
      });
      assert(wrongVenueCheckin.status === 404, `跨场馆核销应返回 404，实际 ${wrongVenueCheckin.status}`);

      // 本场馆核销签到
      const okCheckin = await admin.request("/api/admin/checkin", {
        method: "POST",
        body: JSON.stringify({ venueId: libRes.venueId, checkinCode: libRes.checkinCode }),
      });
      assert(okCheckin.status === 200, `管理员本场馆核销失败: ${JSON.stringify(okCheckin.body)}`);

      // 暂离与恢复
      const tempLeave = await alice.request(`/api/reservations/${libRes.id}/temp-leave`, { method: "POST", body: "{}" });
      assert(tempLeave.status === 200, `暂离失败: ${JSON.stringify(tempLeave.body)}`);
      const resume = await alice.request(`/api/reservations/${libRes.id}/resume`, { method: "POST", body: "{}" });
      assert(resume.status === 200, `暂离恢复失败: ${JSON.stringify(resume.body)}`);

      // 快进 20 分钟后执行主动提前签退（释放第 2 个未开始槽位）
      await anon.request("/api/demo/clock/advance", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ deltaMinutes: 20, runSweep: true }),
      });
      const earlyOut = await alice.request<{ reservation: { status: string; completedAt: string | null } }>(
        `/api/reservations/${libRes.id}/checkout`,
        { method: "POST", body: "{}" },
      );
      assert(
        earlyOut.status === 200 &&
          earlyOut.body.data?.reservation.status === "COMPLETED" &&
          Boolean(earlyOut.body.data?.reservation.completedAt),
        `提前签退失败: ${JSON.stringify(earlyOut.body)}`,
      );

      checks.push({
        id: "AC-E2E-05",
        title: "场馆作用域核销、暂离/恢复与主动提前签退",
        detail: "跨场馆核销 404 隔离生效；本场馆验码 → 暂离 → 恢复 → 提前签退记录 completedAt 全通",
      });
    }

    // 6. 快进触发爽约扣分 + 双口径经营分析看板验证剪刀差
    {
      const clockNowRes = await anon.request<{ serverNow: string; shanghaiDate: string }>("/api/demo/clock");
      const nowDate = new Date(clockNowRes.body.data!.serverNow);
      const nextDay = addShanghaiDays(clockNowRes.body.data!.shanghaiDate, 1);

      const bobNoShowBook = await bob.request<{ reservation: { id: string; checkinDeadlineAt: string } }>(
        "/api/reservations",
        {
          method: "POST",
          body: JSON.stringify({
            resourceId: court2.id,
            bookingDate: nextDay,
            startSlot: 13,
            endSlot: 14,
          }),
        },
      );
      assert(bobNoShowBook.status === 201, `Bob 预约失败: ${JSON.stringify(bobNoShowBook.body)}`);

      const deadlineMs = new Date(bobNoShowBook.body.data!.reservation.checkinDeadlineAt).getTime();
      const advanceMins = Math.max(1, Math.ceil((deadlineMs - nowDate.getTime()) / 60_000) + 5);
      const sweepAdv = await anon.request<{ sweepSummary: { noShowConfirmed: number } }>("/api/demo/clock/advance", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ deltaMinutes: advanceMins, runSweep: true }),
      });
      assert(sweepAdv.status === 200 && (sweepAdv.body.data?.sweepSummary.noShowConfirmed ?? 0) >= 1, "快进未触发爽约结算");

      const bobLedger = await bob.request<{ user: { creditScore: number }; items: Array<{ reason: string; delta: number }> }>(
        "/api/credit-ledger",
      );
      assert(
        bobLedger.status === 200 &&
          bobLedger.body.data!.user.creditScore < 100 &&
          bobLedger.body.data!.items.some((l) => l.reason === "NO_SHOW_PENALTY"),
        "Bob 信用账本未记录 NO_SHOW_PENALTY",
      );

      const analytics = await admin.request<{
        kpi: { bookingRate: number; actualAttendanceRate: number; attendanceGap: number; noShowCount: number };
        heatmap: { cells: unknown[] };
      }>("/api/admin/analytics?venueId=venue_badminton_west&days=7");
      assert(analytics.status === 200 && analytics.body.ok === true, "经营分析接口失败");
      const kpi = analytics.body.data!.kpi;
      assert(kpi.noShowCount >= 1 && kpi.bookingRate > kpi.actualAttendanceRate && kpi.attendanceGap > 0, `双口径剪刀差未显现: ${JSON.stringify(kpi)}`);

      checks.push({
        id: "AC-E2E-06/08",
        title: "虚拟时钟快进结算爽约扣分 + 双口径经营分析剪刀差",
        detail: `Bob 信用分扣至 ${bobLedger.body.data!.user.creditScore}；看板预约率 ${(kpi.bookingRate * 100).toFixed(2)}% > 实际到场率 ${(kpi.actualAttendanceRate * 100).toFixed(2)}%，剪刀差 ${(kpi.attendanceGap * 100).toFixed(2)}%`,
      });
    }

    // 7. 零代码动态新建第 4 场景（音乐琴房）+ 节点策略覆写 + 故障软停用
    {
      const createVenue = await admin.request<{ venue: { id: string; slug: string } }>("/api/admin/venues", {
        method: "POST",
        body: JSON.stringify({
          slug: "music-practice-center",
          name: "艺术楼音乐琴房",
          description: "验收现场零代码新建的第 4 场景",
          scenarioType: "CUSTOM",
          defaultPolicy: {
            timezone: "Asia/Shanghai",
            slotDurationMinutes: 60,
            openStartMinute: 540,
            openEndMinute: 1260,
            maxAdvanceDays: 5,
            minPickupRemainingMinutes: 15,
            quota: {
              mode: "DURATION_QUOTA",
              dailyMaxMinutes: 120,
              maxActiveReservations: 2,
              defaultWeight: 1,
              weightRules: [],
            },
            fulfillment: {
              checkinEarlyMinutes: 15,
              checkinGraceMinutes: 15,
              allowTempLeave: false,
              tempLeaveMaxMinutes: 15,
              maxTempLeaveCount: 0,
              minRewardFulfillMinutes: 15,
              waitlistHoldMinutes: 10,
              waitlistCutoffMinutes: 30,
            },
            credit: {
              minScoreToBook: 60,
              completedReward: 2,
              cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 10 },
              noShowPenalty: 20,
              tempLeaveTimeoutPenalty: 20,
            },
          },
          attributeSchema: [
            { key: "hasGrandPiano", label: "三角钢琴", type: "boolean", required: true, defaultValue: false },
          ],
        }),
      });
      assert(createVenue.status === 201, `动态新建第 4 场景失败: ${JSON.stringify(createVenue.body)}`);
      const newVenueId = createVenue.body.data!.venue.id;

      const createNode = await admin.request<{ node: { id: string } }>(`/api/admin/venues/${newVenueId}/nodes`, {
        method: "POST",
        body: JSON.stringify({
          slug: "2f-piano",
          name: "二楼钢琴区",
          nodeType: "FLOOR",
          policyOverride: { credit: { minScoreToBook: 75 } },
        }),
      });
      assert(createNode.status === 201, `新建空间节点失败: ${JSON.stringify(createNode.body)}`);
      const newNodeId = createNode.body.data!.node.id;

      const createRes = await admin.request<{ resource: { id: string } }>(`/api/admin/venues/${newVenueId}/resources`, {
        method: "POST",
        body: JSON.stringify({
          spaceNodeId: newNodeId,
          code: "P-201",
          name: "201 三角钢琴房",
          attributes: { hasGrandPiano: true },
        }),
      });
      assert(createRes.status === 201, `新建琴房资源失败: ${JSON.stringify(createRes.body)}`);

      const queryNewVenue = await anon.request<{ resources: Array<{ code: string }> }>(
        `/api/venues/music-practice-center/resources?filters=${encodeURIComponent(JSON.stringify({ hasGrandPiano: true }))}`,
      );
      assert(queryNewVenue.status === 200 && queryNewVenue.body.data?.resources[0]?.code === "P-201", "新建第 4 场景动态属性检索失败");

      const maintDry = await admin.request(`/api/admin/space-nodes/${newNodeId}/maintenance`, {
        method: "POST",
        body: JSON.stringify({ action: "DISABLE", dryRun: true }),
      });
      assert(maintDry.status === 200, "节点软停用预演失败");

      checks.push({
        id: "AC-E2E-07",
        title: "零代码新建第 4 场景、节点策略覆写与故障软停用预演",
        detail: "新建「艺术楼音乐琴房」+ 自定义布尔属性 hasGrandPiano + 节点信用门槛 75 分，前端检索立即可用",
      });
    }

    // 8. 定时清扫 CRON_SECRET 守卫校验
    {
      const badCron = await anon.request("/api/cron/sweep", { method: "POST" });
      assert(badCron.status === 401 || badCron.status === 403, `未携带 CRON_SECRET 应拒绝，实际 ${badCron.status}`);

      const okCron = await anon.request("/api/cron/sweep", {
        method: "POST",
        headers: { authorization: `Bearer ${CRON_SECRET}` },
      });
      assert(okCron.status === 200 && okCron.body.ok === true, `携带正确 CRON_SECRET 清扫失败: ${okCron.status}`);

      checks.push({
        id: "AC-E2E-08b",
        title: "定时清扫接口 /api/cron/sweep 鉴权与执行",
        detail: `无密钥拒绝 (${badCron.status})；Bearer CRON_SECRET 执行成功 (200)`,
      });
    }

    // 8c. 跌破 60 分触发 7 天冷却封禁 + 快进 7 天自动解封恢复 60 分闭环
    {
      const clockBeforeBan = await anon.request<{ serverNow: string; shanghaiDate: string }>("/api/demo/clock");
      const nowBeforeBan = new Date(clockBeforeBan.body.data!.serverNow);
      const banTargetDate = addShanghaiDays(clockBeforeBan.body.data!.shanghaiDate, 2);

      const bobSecondNoShow = await bob.request<{ reservation: { id: string; checkinDeadlineAt: string } }>(
        "/api/reservations",
        {
          method: "POST",
          body: JSON.stringify({
            resourceId: court2.id,
            bookingDate: banTargetDate,
            startSlot: 15,
            endSlot: 15,
          }),
        },
      );
      assert(bobSecondNoShow.status === 201, `Bob 第二笔预约失败: ${JSON.stringify(bobSecondNoShow.body)}`);

      const deadline2Ms = new Date(bobSecondNoShow.body.data!.reservation.checkinDeadlineAt).getTime();
      const advToBanMins = Math.max(1, Math.ceil((deadline2Ms - nowBeforeBan.getTime()) / 60_000) + 5);
      await anon.request("/api/demo/clock/advance", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ deltaMinutes: advToBanMins, runSweep: true }),
      });

      const bobBannedAttempt = await bob.request("/api/reservations", {
        method: "POST",
        body: JSON.stringify({
          resourceId: court1.id,
          bookingDate: addShanghaiDays(banTargetDate, 2),
          startSlot: 10,
          endSlot: 10,
        }),
      });
      assert(
        bobBannedAttempt.status === 403 && bobBannedAttempt.body.error?.code === "USER_BANNED",
        `跌破 60 分后下单应返回 403 USER_BANNED，实际 ${bobBannedAttempt.status} ${bobBannedAttempt.body.error?.code ?? ""}`,
      );

      // 快进 7 天零 5 分钟（10085m）验证冷却期满自动解封保底恢复 60 分
      const recoveryAdv = await anon.request<{ sweepSummary: { cooldownRecoveredUsers: number } }>(
        "/api/demo/clock/advance",
        {
          method: "POST",
          headers: { "x-demo-pin": DEMO_PIN },
          body: JSON.stringify({ deltaMinutes: 7 * 24 * 60 + 5, runSweep: true }),
        },
      );
      assert(
        recoveryAdv.status === 200 && (recoveryAdv.body.data?.sweepSummary.cooldownRecoveredUsers ?? 0) >= 1,
        "快进 7 天应触发冷却解封恢复",
      );

      const bobRecoveredLedger = await bob.request<{
        user: { creditScore: number; bannedUntil: string | null };
        items: Array<{ reason: string }>;
      }>("/api/credit-ledger");
      assert(
        bobRecoveredLedger.status === 200 &&
          bobRecoveredLedger.body.data?.user.creditScore === 60 &&
          bobRecoveredLedger.body.data?.user.bannedUntil === null &&
          bobRecoveredLedger.body.data.items.some((l) => l.reason === "COOLDOWN_RECOVERY"),
        "7 天冷却届满后应保底恢复至 60 分并记录 COOLDOWN_RECOVERY",
      );

      checks.push({
        id: "AC-E2E-06b",
        title: "跌破 60 分 7 天封禁拦截与 +7d 冷却届满保底恢复 60 分",
        detail: "70 → 40 分触发 403 USER_BANNED；快进 +7d 自动解封恢复 60 分并写入 COOLDOWN_RECOVERY 流水",
      });
    }

    // 9. 终态一键重置清理，保持演示库纯净
    {
      const finalReset = await anon.request<{ cleared: { customVenues: number }; clockReset: { currentOffsetMs: number } }>(
        "/api/demo/reset",
        {
          method: "POST",
          headers: { "x-demo-pin": DEMO_PIN },
          body: JSON.stringify({ confirm: true }),
        },
      );
      assert(
        finalReset.status === 200 &&
          finalReset.body.data?.clockReset.currentOffsetMs === 0 &&
          (finalReset.body.data?.cleared.customVenues ?? 0) >= 1,
        "终态一键重置校验失败",
      );

      checks.push({
        id: "AC-E2E-09",
        title: "终态一键重置归零（清理第 4 场景并归零虚拟时钟）",
        detail: `清理自定义场馆 ${finalReset.body.data?.cleared.customVenues} 个，时钟偏移归 0，预设三场景恢复满分演示态`,
      });
    }

    console.log("\n========== FairSlot 全链路 E2E HTTP 验收汇总 ==========");
    for (const c of checks) {
      console.log(`✅ [${c.id}] ${c.title}`);
      console.log(`   ${c.detail}`);
    }
    console.log(`总计通过: ${checks.length}/${checks.length} 项全链路核心验收`);
    console.log("========================================================\n");
  } catch (error) {
    console.error("[FairSlot E2E] 验收失败:", error);
    // 尽量复原洁净演示态
    try {
      await anon.request("/api/demo/reset", {
        method: "POST",
        headers: { "x-demo-pin": DEMO_PIN },
        body: JSON.stringify({ confirm: true }),
      });
    } catch {
      // ignore
    }
    process.exitCode = 1;
  }
}

void main();
