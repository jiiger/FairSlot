import { ArrowLeft, Shield } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function AdminPlaceholderPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <Shield className="h-5 w-5 text-blue-600" />
              场馆管理与核销工作台
            </CardTitle>
            <Badge variant="outline">Day 4–6 接入</Badge>
          </div>
          <CardDescription>
            此后台仅对 ADMIN 角色开放，后续将依次接入本场馆核销台、动态属性 Schema 构建器、空间树策略白名单配置、故障免责清退与 ECharts 双口径经营看板。
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Link href="/">
            <Button variant="outline" size="sm">
              <ArrowLeft className="h-3.5 w-3.5" />
              返回场馆选座首页
            </Button>
          </Link>
        </CardContent>
      </Card>
    </div>
  );
}
