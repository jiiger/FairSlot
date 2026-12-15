import { prisma } from "@/lib/prisma";
import { seedDatabase } from "@/lib/seed";

async function main() {
  const summary = await seedDatabase();
  console.log(
    `[FairSlot Seed] 完成确定性初始化: ${summary.users} 用户, ${summary.venues} 场馆, ${summary.spaceNodes} 空间节点, ${summary.resources} 资源`,
  );
}

main()
  .catch((error) => {
    console.error("[FairSlot Seed] 初始化失败:", error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
