/**
 * FairSlot 统一时钟注入接口（DIP）
 * 领域层与服务层严禁直接调用 Date.now() / new Date()，统一通过 Clock.now() 获取当前时间，
 * 以同时支持白盒测试确定性断言与答辩虚拟时钟单调正向快进。
 */
export interface Clock {
  now(): Date;
}
