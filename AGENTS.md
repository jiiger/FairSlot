# FairSlot — 项目工程宪法（AGENTS.md）

> 任何新开的 AI 对话在修改本项目前**必须**遵守本文件。具体业务公式、策略参数、接口字段与用例矩阵以 **Notion 单一事实源** 和 `prisma/schema.prisma` 为准；本文件只保留架构红线、工程不变量与变更联动机制。

## 1. 单一事实源与「四位一体」变更联动铁律

本项目实行 **「代码 ↔ 数据契约 ↔ PRD/技术文档 ↔ 白盒测试」联动闭环**。**严禁**只改代码不改文档、只改文档不落代码，或调整业务逻辑却不更新白盒测试文档与单测。

| 维度 | 单一事实源 | 触发联动的变更类型 |
| :--- | :--- | :--- |
| **产品规则与验收口径** | Notion [PRD](https://app.notion.com/p/435ec49479f08160ab44f9e1778ee0a1) / [总体分析](https://app.notion.com/p/435ec49479f08187aaccf76768fce13c) | 业务规则、策略参数、状态机、场景配置或交互验收口径变更 |
| **架构、Schema 与 API 契约** | Notion [技术文档](https://app.notion.com/p/435ec49479f08100bebdd4519a7fede1) + `prisma/schema.prisma` | 表结构、索引/约束、并发锁协议、API 路径/入出参/错误码变更 |
| **白盒测试与覆盖率** | Notion [白盒测试](https://app.notion.com/p/436ec49479f0819fad82c6b15f27e508) + `src/domain/**/__tests__/` | `src/domain/` 新增或修改分支条件、边界判定（`<` vs `<=`）、圈复杂度或模块拆分 |
| **开发进度与排期** | Notion [7 天工作日程](https://app.notion.com/p/435ec49479f0815ba84fd6eb1461dfa9) | 里程碑范围调整或关键交付项增删 |

- **强制联动规则**：任意改动触及上述维度时，**必须在同一任务内同步更新全部关联产物**（若暂不直接改写 Notion，必须明确列出具体变更清单并待用户确认）；反向亦然——先调整 Notion 文档时，须同步评估并落地对应代码、迁移脚本与测试。
- **单模块开发标准流水线**：业务与对外接口模块严格按 **「单模块 PRD（`US/BR/AC`）→ 模块技术文档（架构/契约/错误码）→ 代码实现 → 自动化单测与白盒文档同步 → Commit & Push」** 闭环推进；纯底层基础设施或无交互重构可省略 PRD，直接走「技术文档 → 代码 → 测试」。

## 2. 技术栈与范围红线

- **允许技术栈**：Next.js (App Router + TypeScript) + Tailwind CSS + shadcn/ui + Zod + React Hook Form + TanStack Query + Zustand + ECharts + Prisma ORM v6 + PostgreSQL (Neon) + 无状态 JWT (`jose` + `bcryptjs`) + Vitest (`@vitest/coverage-v8`)。
- **严禁引入（Forbidden）**：
  1. 严禁引入 Redis、Kafka/RabbitMQ 或任何外部消息队列；
  2. 严禁引入第三方支付、钱包余额或货币扣款（全系统纯无货币：配额权重 + 信用分声誉机制）；
  3. 严禁为楼层/区域建固定表（必须复用 `SpaceNode` 无限层级空间树）；
  4. 严禁跨零点隔夜订单或部分槽位退订（仅允许单日连续多槽、整单取消，以及已签到后的「主动提前签退」）。

## 3. 四层架构单向依赖

- `src/app/`（UI + 薄 REST Route）：仅调用 `src/services/` 与 `src/lib/`；Route 只做鉴权、Zod 校验与 HTTP 状态码映射，禁写核心业务规则与复杂 SQL。
- `src/services/`（应用编排层）：调用 `src/domain/` 与 `src/lib/`；负责 Prisma `$transaction`、行锁/CAS 与同事务 `SAVEPOINT` 事件派发。
- `src/domain/`（纯领域核心层 / 白盒测试靶心）：**零外部依赖**（禁导 `@prisma/*`、`next/*`、`@/lib/prisma`、`@/services/*`），由 ESLint 物理拦截，细则见 `src/domain/AGENTS.md`。
- `src/lib/`（基础设施与共享契约）：Prisma 单例、Savepoint EventBus、JWT、`DbClock` 及前后端复用的 Zod 契约。

## 4. 不可破坏的工程不变量

1. **时区与虚拟时钟一致**：全系统锁定 `Asia/Shanghai (UTC+8)` 纯算术运算（`src/domain/time/shanghaiTime.ts`）；所有写操作显式传入 `Clock.now()`，禁止 Prisma `@updatedAt` 与宿主机 `Date.now()`/`new Date()`；虚拟时钟仅允许单调正向快进。
2. **并发防线与固定锁序**：写事务严格遵循 `User FOR UPDATE` → 懒清扫 → 订单快照与 `SlotOccupancy` 联合唯一约束防超卖 → CAS 状态更新；释槽触发候补须在同事务 `SAVEPOINT` 内同步执行并结合 `FOR UPDATE SKIP LOCKED`，异常必 `ROLLBACK TO SAVEPOINT`。
3. **迁移纪律与自定义约束保护**：所有表结构改动必须经由 Prisma Migration 落库；`prisma/migrations/20261214014001_custom_constraints_and_indexes/` 维护了 5 条 Prisma 原生语法无法表达的 `CHECK` / 部分唯一索引 / `text_pattern_ops` 索引，后续 `migrate dev` 必须复核 SQL，严禁误删。
4. **安全、契约与演示门禁**：严禁提交或打印 `.env*`、`.neon` 及任何真实密钥；演示/虚拟时钟接口必须受 `ENABLE_DEMO_SWITCH` + `DEMO_PIN` 双重保护；所有 API 入出参统一走 `src/lib/` Zod 契约与语义化 HTTP 状态码。

## 5. Git 协作与提交前强制验证门禁

- **Git 分支与提交规范**：
  - 开发分支按 `feat/<主题>`、`fix/<主题>`、`docs/<主题>` 命名，禁止直接向 `main` 强推（`force push`）；
  - Commit Message 统一使用 `<类型>: <中文说明做了什么>`（类型：`feat` / `fix` / `docs` / `test` / `refactor` / `chore`，例如 `feat: 初始化 Neon 数据库迁移与工程脚手架`）。
- **提交前强制验证**：每次代码改动后必须全部通过：
  1. `pnpm typecheck`
  2. `pnpm lint`
  3. `pnpm test:coverage`（`src/domain/` V8 四项覆盖率均 `>= 95%`，且需验证 `TZ=UTC` 与 `TZ=Asia/Shanghai` 双时区一致）

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
