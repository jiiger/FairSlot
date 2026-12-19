# FairSlot — 无货币公平时空资源调度平台

基于「非价格配给（分时权重 / 日时长配额）+ 声誉信用分奖惩 + 事务内 Savepoint 候补递补」的多场景通用时空资源预约、核销与防爽约调度系统。

## 核心亮点

- **多场景配置驱动（零代码扩展）**：内置西区羽毛球馆（2 层空间树 · 分时权重配额）、中心图书馆（4 层空间树 · 日时长配额 + 暂离管理）、南门地下车库（5 层空间树 · 24h 预约），并支持管理员在后台通过「可视化属性 Schema 构建器」现场零代码新建任意第 4 场景（如音乐琴房、会议室）。
- **四层单向依赖与教材级白盒测试靶心**：`src/domain/` 纯领域核心层零外部依赖、零宿主机时区依赖，ESLint 物理护栏强制 `complexity <= 12`，`TZ=UTC` 与 `TZ=Asia/Shanghai` 双时区下 Vitest + V8 四项覆盖率全线 **100%**（`>= 95%` 门禁）。
- **高并发防超卖与零死锁事务协议**：`User FOR UPDATE` 行锁 → 前置单用户懒清扫 → `Reservation` 快照（6 位去混淆核销码碰撞 `SAVEPOINT` 隔离） → `SlotOccupancy` 联合唯一约束防超卖；退订/提前签退释槽在同事务 `SAVEPOINT` 内通过 `FOR UPDATE SKIP LOCKED` 原子交接 10 分钟 `HOLDING` 预锁给队首候补，杜绝外部抢槽截胡。
- **双口径经营分析与答辩防翻车控制台**：ECharts 实时呈现「预约率」vs「实际到场上座率（`[startAt, coalesce(completedAt, endAt))`）」热力图、虚高剪刀差、分时爽约峰值与空间分区拆解；顶部可折叠演示栏受 `ENABLE_DEMO_SWITCH` + `DEMO_PIN` 双重保护，支持单调正向虚拟时钟快进与固定 ID 一键重置归零。

## 技术栈

- **前端**：Next.js 16 (App Router + TypeScript) · Tailwind CSS v4 · shadcn/ui 风格组件 · TanStack Query · Zustand · ECharts v6 · Zod
- **后端与数据**：Prisma ORM v6 · Neon Serverless PostgreSQL (`@prisma/adapter-neon` 走 443 WSS 隧道) · 无状态 JWT (`jose` + `bcryptjs`)
- **质量与验证**：Vitest (`@vitest/coverage-v8`) · ESLint v10 · 真实 Neon 100 并发压测脚本

## 目录结构

```text
src/
├── app/           # 表现层页面（/、/reservations、/admin）与 35 个薄 REST API Route（38 个 HTTP 端点）
├── components/    # 导航壳、时间网格选座、平面图、后台配置台、ECharts 双口径看板、DEMO_PIN 控制台
├── hooks/         # TanStack Query 数据 hooks 与缓存失效编排
├── stores/        # Zustand 场馆/空间树/属性筛选状态
├── services/      # 应用编排层（$transaction、行锁、CAS 懒清扫、Savepoint 候补、经营聚合）
├── domain/        # 纯领域核心层（零外部依赖，6 大纯函数引擎 V8 100% 覆盖：time/policy/attribute/quota/state-machine/penalty）
└── lib/           # Prisma 单例、DbClock 虚拟时钟、Savepoint EventBus、JWT 鉴权、共享 Zod 契约
prisma/
├── schema.prisma  # 9 张核心业务表
├── migrations/    # 含独立 SQL 迁移（5 条 CHECK / 部分唯一索引 / text_pattern_ops）
└── seed.ts        # 确定性主键三场景种子数据 + 6 张默认平面图
scripts/
├── concurrency-stress.ts  # 真实 Neon 4 场景百人并发压测脚本（自动清理无污染）
└── e2e-acceptance.ts      # 全链路 HTTP E2E 验收脚本（启动服务后一键回归）
```

## 快速启动与常用命令

```bash
# 1. 安装依赖并生成 Prisma Client
pnpm install
pnpm db:generate

# 2. 配置环境变量（参考 .env.example 填写 .env）
# 必填：DATABASE_URL, DATABASE_URL_UNPOOLED, JWT_SECRET, CRON_SECRET
# 可选演示开关：ENABLE_DEMO_SWITCH="true", DEMO_PIN="<你的答辩PIN>"

# 3. 同步数据库迁移并写入确定性演示种子
pnpm db:migrate
pnpm db:seed

# 4. 启动本地开发服务器
pnpm dev

# 5. 提交前全量质量验证（类型检查 + ESLint + 双时区覆盖率 + 生产构建）
pnpm typecheck
pnpm lint
pnpm test:coverage
pnpm build

# 6. 运行真实 Neon PostgreSQL 四场景百人并发压测（结束后自动清理临时压测数据）
pnpm test:stress

# 7. 运行全链路 HTTP E2E 自动化验收（需先启动 pnpm dev 或 pnpm start，并配置 DEMO_PIN 与 CRON_SECRET）
pnpm test:e2e
```

## 预设演示账号（种子数据）

| 角色 | 邮箱 | 默认密码 | 说明 |
| --- | --- | --- | --- |
| 演示用户 A | `alice@fairslot.dev` | `password123` | 普通用户，初始信用分 100 |
| 演示用户 B | `bob@fairslot.dev` | `password123` | 普通用户，适合配合候补递补与抢座演示 |
| 场馆管理员 | `admin@fairslot.dev` | `password123` | 管理员，可访问 `/admin` 全部 5 大工作台 |

## Vercel (`sin1`) + Neon (`ap-southeast-1`) 同域生产部署清单

1. **Neon 数据库**：创建位于 **Singapore (`ap-southeast-1`)** 的 PostgreSQL 16 实例，执行 `prisma migrate deploy` 与 `pnpm db:seed`。
2. **Vercel 导入**：导入 GitHub 仓库，项目根目录已内置 `vercel.json` 锁定 `"regions": ["sin1"]` 以与 Neon 同域低延迟通信。
3. **环境变量**：在 Vercel Project Settings 配置 `DATABASE_URL`（Pooler）、`DATABASE_URL_UNPOOLED`（Direct）、`JWT_SECRET`（32+ 位随机串）、`CRON_SECRET`；答辩演示期可按需配置 `ENABLE_DEMO_SWITCH="true"` 与高强度 `DEMO_PIN`（切勿泄露至客户端源码）。
4. **外部定时清扫回调**：在 cron-job.org 或 GitHub Actions 配置每 5 分钟调用 `POST https://<你的域名>/api/cron/sweep` 并携带请求头 `Authorization: Bearer <CRON_SECRET>`，即可在无请求时段自动结算逾期爽约、候补顺延与冷却解封。
