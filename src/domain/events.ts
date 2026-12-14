/**
 * FairSlot 进程内同步领域事件契约（DIP）
 * 在 Serverless 环境下于同一 PostgreSQL 事务的 SAVEPOINT 内同步 await 分发，
 * 既避免响应返回后函数实例冻结丢事件，又防止候补异常回滚主退订事务。
 */
export interface SlotReleasedEvent {
  type: "SLOT_RELEASED";
  venueId: string;
  resourceId: string;
  bookingDate: string;
  releasedStartSlot: number;
  releasedEndSlot: number;
  occurredAt: Date;
}

export type DomainEvent = SlotReleasedEvent;
