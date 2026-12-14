# src/domain/ 纯领域核心层局部规则（AGENTS.md）

本目录是 FairSlot 的**教材级白盒测试靶心**，编辑此目录下任何文件必须严格满足：

1. **零外部依赖**：禁止导入 `@prisma/client`、`next/*`、`@/lib/prisma`、`@/services/*` 或任何 I/O 库。
2. **零宿主机时区依赖**：禁止调用 `Date.now()`、无参 `new Date()`、`Date.prototype.getDay()/getHours()` 等依赖宿主机本地时区的方法；所有当前时间必须通过入参 `now: Date`（由 `Clock.now()` 注入）传入，所有上海日期/星期运算必须通过 `src/domain/time/shanghaiTime.ts` 纯算术完成。
3. **圈复杂度受控**：单函数 McCabe 圈复杂度严格控制在 `V(G) <= 12`（对齐 ESLint `complexity` 门禁）；编写复合条件时注意原子条件清晰可拆分为 CFG 节点。
4. **白盒测试与文档同步覆盖**：每新增或修改一条分支/临界条件（如 `<` vs `<=`），必须在对应 `__tests__/*.test.ts` 中补齐判定-条件与边界值测试，确保 V8 `statements / branches / functions / lines` 覆盖率均 `>= 95%`，并同步更新 Notion《白盒测试》文档中的 CFG/边界用例表。
