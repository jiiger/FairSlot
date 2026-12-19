import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // FairSlot 领域核心层物理架构护栏：零 DB/Next 依赖、零宿主机时区、圈复杂度 <= 12
  {
    files: ["src/domain/**/*.ts"],
    ignores: ["src/domain/**/*.test.ts", "src/domain/**/__tests__/**"],
    rules: {
      complexity: ["error", 12],
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              group: ["@prisma/*", "prisma/*"],
              message: "src/domain/ 严禁直接导入 Prisma，请通过纯数据入参传入。",
            },
            {
              group: ["next", "next/*"],
              message: "src/domain/ 严禁依赖 Next.js 框架 API。",
            },
            {
              group: ["@/lib/prisma", "@/services/*", "@/app/*"],
              message: "src/domain/ 不得反向依赖基础设施/服务/接入层。",
            },
          ],
        },
      ],
      "no-restricted-syntax": [
        "error",
        {
          selector: "CallExpression[callee.object.name='Date'][callee.property.name='now']",
          message: "src/domain/ 严禁直接调用 Date.now()，请注入 Clock.now() 时间参数。",
        },
        {
          selector: "NewExpression[callee.name='Date'][arguments.length=0]",
          message: "src/domain/ 严禁调用无参 new Date()，请注入 Clock.now() 时间参数。",
        },
        {
          selector:
            "CallExpression[callee.property.name=/^(getHours|getDay|getDate|getMonth|getFullYear|getMinutes|getSeconds)$/]",
          message:
            "src/domain/ 严禁调用依赖宿主机本地时区的 Date 实例方法，请使用 shanghaiTime.ts 或 getUTC*。",
        },
      ],
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    ".next/**",
    "out/**",
    "build/**",
    "coverage/**",
    "next-env.d.ts",
  ]),
]);

export default eslintConfig;
