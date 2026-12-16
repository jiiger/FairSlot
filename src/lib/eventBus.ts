import type { Prisma } from "@prisma/client";
import type { DomainEvent } from "@/domain/events";

export type SavepointExecutor = Pick<Prisma.TransactionClient, "$executeRawUnsafe">;

export type DomainEventHandler<TEvent extends DomainEvent = DomainEvent> = (
  tx: Prisma.TransactionClient,
  event: TEvent,
) => Promise<void> | void;

export type SavepointRunResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: unknown };

export interface SavepointDispatchSummary {
  dispatched: number;
  succeeded: number;
  failed: number;
  errors: unknown[];
}

let savepointCounter = 0;

function sanitizeSavepointIdentifier(rawName: string): string {
  const cleaned = rawName.toLowerCase().replace(/[^a-z0-9_]/g, "_").replace(/^_+/, "");
  const base = cleaned.length > 0 ? cleaned.slice(0, 40) : "sp";
  savepointCounter = (savepointCounter + 1) % 1_000_000;
  return `sp_${base}_${savepointCounter}`;
}

/**
 * 在当前 PostgreSQL 交互事务内建立独立 SAVEPOINT 执行回调：
 * - 成功时 RELEASE SAVEPOINT；
 * - 抛错时强制 ROLLBACK TO SAVEPOINT + RELEASE SAVEPOINT，恢复外层事务健康状态（防止 PG 25P02 中止主事务）。
 */
export async function runInSavepoint<T>(
  tx: SavepointExecutor,
  label: string,
  fn: () => Promise<T>,
): Promise<SavepointRunResult<T>> {
  const spName = sanitizeSavepointIdentifier(label);
  await tx.$executeRawUnsafe(`SAVEPOINT ${spName}`);
  try {
    const value = await fn();
    await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${spName}`);
    return { ok: true, value };
  } catch (error) {
    try {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${spName}`);
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${spName}`);
    } catch {
      // 忽略释放阶段的二次异常，保留原始业务/数据库错误供调用方记录
    }
    return { ok: false, error };
  }
}

/**
 * 同事务 SAVEPOINT 同步领域事件总线（Serverless 无常驻进程友好）：
 * 所有订阅者在主事务 COMMIT 之前按注册顺序同步 await 执行，并由各自独立 SAVEPOINT 隔离异常。
 */
export class SavepointEventBus {
  private readonly listeners = new Map<DomainEvent["type"], Set<DomainEventHandler>>();

  subscribe<TType extends DomainEvent["type"]>(
    eventType: TType,
    handler: DomainEventHandler<Extract<DomainEvent, { type: TType }>>,
  ): () => void {
    const existing = this.listeners.get(eventType) ?? new Set<DomainEventHandler>();
    existing.add(handler as DomainEventHandler);
    this.listeners.set(eventType, existing);
    return () => {
      existing.delete(handler as DomainEventHandler);
    };
  }

  clear(eventType?: DomainEvent["type"]): void {
    if (eventType) {
      this.listeners.delete(eventType);
      return;
    }
    this.listeners.clear();
  }

  async dispatch(
    tx: Prisma.TransactionClient,
    event: DomainEvent,
  ): Promise<SavepointDispatchSummary> {
    const handlers = this.listeners.get(event.type);
    if (!handlers || handlers.size === 0) {
      return { dispatched: 0, succeeded: 0, failed: 0, errors: [] };
    }

    let dispatched = 0;
    let succeeded = 0;
    let failed = 0;
    const errors: unknown[] = [];

    for (const handler of handlers) {
      dispatched += 1;
      const result = await runInSavepoint(tx, `ev_${event.type}_${dispatched}`, async () => {
        await handler(tx, event);
      });
      if (result.ok) {
        succeeded += 1;
      } else {
        failed += 1;
        errors.push(result.error);
      }
    }

    return { dispatched, succeeded, failed, errors };
  }
}
