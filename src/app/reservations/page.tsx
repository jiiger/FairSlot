import { ArrowLeft, CalendarCheck2 } from "lucide-react";
import Link from "next/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";

export default function ReservationsPlaceholderPage() {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <Card>
        <CardHeader>
          <div className="flex items-center justify-between gap-2">
            <CardTitle className="flex items-center gap-2">
              <CalendarCheck2 className="h-5 w-5 text-blue-600" />
              我的预约与信用账本
            </CardTitle>
            <Badge variant="outline">Day 4 接入</Badge>
          </div>
          <CardDescription>
            此页面将展示个人生效预约、6 位去混淆核销码、限次暂离/主动提前签退、整单取消扣分预览以及 0–100 分信用流水账本。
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
