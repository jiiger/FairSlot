-- FairSlot 自定义约束与部分索引（Prisma Schema 原生语法无法表达，独立迁移文件维护）

-- 1. User 信用分 0-100 物理兜底
ALTER TABLE "User"
  ADD CONSTRAINT "User_creditScore_range_chk"
  CHECK ("creditScore" >= 0 AND "creditScore" <= 100);

-- 2. Reservation 槽位区间、配额权重与暂离次数非负兜底
ALTER TABLE "Reservation"
  ADD CONSTRAINT "Reservation_slots_and_counters_chk"
  CHECK (
    "startSlot" >= 0
    AND "endSlot" >= "startSlot"
    AND "quotaCost" >= 0
    AND "tempLeaveCount" >= 0
  );

-- 3. SpaceNode 路径前缀检索索引（LIKE 'path%'）
CREATE INDEX "SpaceNode_venueId_path_prefix_idx"
  ON "SpaceNode" ("venueId", "path" text_pattern_ops);

-- 4. WaitlistEntry 活跃候补唯一约束（防同用户对同一时段重复排队）
CREATE UNIQUE INDEX "WaitlistEntry_active_uniq"
  ON "WaitlistEntry" ("userId", "resourceId", "bookingDate", "startSlot", "endSlot")
  WHERE "status" IN ('WAITING', 'OFFERED');

-- 5. Reservation 活跃签到码唯一约束（同场馆下活跃订单签到码不可碰撞）
CREATE UNIQUE INDEX "Reservation_active_code_uniq"
  ON "Reservation" ("venueId", "checkinCode")
  WHERE "status" IN ('CONFIRMED', 'CHECKED_IN', 'TEMP_LEAVE');
