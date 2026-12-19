"use client";

import { useMemo, useState } from "react";
import {
  Ban,
  CheckCircle2,
  FolderPlus,
  Layers,
  Lock,
  Plus,
  Power,
  RotateCcw,
  Save,
  ShieldAlert,
  SlidersHorizontal,
  Wrench,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  useCreateResource,
  useCreateSpaceNode,
  useResourceMaintenance,
  useSpaceNodeMaintenance,
  useUpdateSpaceNode,
} from "@/hooks/useAdminConfig";
import { useVenueResources, useVenueTree } from "@/hooks/useVenues";
import type {
  AttributeFieldDef,
  MaintenanceActionData,
  ResourceItemDto,
  SpaceNodePolicyOverride,
  SpaceTreeNodeDto,
  VenueSummaryDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface SpacePolicyMaintenancePanelProps {
  venue: VenueSummaryDto;
}

function flattenTree(nodes: SpaceTreeNodeDto[]): SpaceTreeNodeDto[] {
  const result: SpaceTreeNodeDto[] = [];
  const walk = (list: SpaceTreeNodeDto[]) => {
    for (const n of list) {
      result.push(n);
      walk(n.children);
    }
  };
  walk(nodes);
  return result;
}

function minuteToTimeStr(min: number | undefined): string {
  if (min === undefined) return "";
  return `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;
}

function timeStrToOptionalMinute(val: string): number | undefined {
  if (!val.trim()) return undefined;
  const parts = val.split(":");
  if (parts.length !== 2) return undefined;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return undefined;
  return h * 60 + m;
}

function parseOptionalInt(val: string): number | undefined {
  if (!val.trim()) return undefined;
  const num = Number(val);
  return Number.isInteger(num) ? num : undefined;
}

function buildDefaultAttrValues(schema: AttributeFieldDef[]): Record<string, unknown> {
  const init: Record<string, unknown> = {};
  for (const field of schema) {
    if (field.type === "boolean") {
      init[field.key] = field.defaultValue ?? false;
    } else if (field.type === "select") {
      init[field.key] = field.defaultValue ?? field.options[0] ?? "";
    } else {
      init[field.key] = field.min ?? 1;
    }
  }
  return init;
}

interface PolicyFormState {
  openStart: string;
  openEnd: string;
  defaultWeight: string;
  checkinGrace: string;
  allowTempLeave: "inherit" | "true" | "false";
  tempLeaveMax: string;
  maxTempLeaveCount: string;
  minScore: string;
  noShowPenalty: string;
}

function buildPolicyFormFromNode(node: SpaceTreeNodeDto | null): PolicyFormState {
  const ov = node?.policyOverride;
  return {
    openStart: minuteToTimeStr(ov?.openStartMinute),
    openEnd: minuteToTimeStr(ov?.openEndMinute),
    defaultWeight:
      ov?.quota?.defaultWeight !== undefined ? String(ov.quota.defaultWeight) : "",
    checkinGrace:
      ov?.fulfillment?.checkinGraceMinutes !== undefined
        ? String(ov.fulfillment.checkinGraceMinutes)
        : "",
    allowTempLeave:
      ov?.fulfillment?.allowTempLeave === undefined
        ? "inherit"
        : ov.fulfillment.allowTempLeave
          ? "true"
          : "false",
    tempLeaveMax:
      ov?.fulfillment?.tempLeaveMaxMinutes !== undefined
        ? String(ov.fulfillment.tempLeaveMaxMinutes)
        : "",
    maxTempLeaveCount:
      ov?.fulfillment?.maxTempLeaveCount !== undefined
        ? String(ov.fulfillment.maxTempLeaveCount)
        : "",
    minScore:
      ov?.credit?.minScoreToBook !== undefined ? String(ov.credit.minScoreToBook) : "",
    noShowPenalty:
      ov?.credit?.noShowPenalty !== undefined ? String(ov.credit.noShowPenalty) : "",
  };
}

export function SpacePolicyMaintenancePanel({ venue }: SpacePolicyMaintenancePanelProps) {
  const { data: treeData, isLoading: treeLoading } = useVenueTree(venue.slug);
  const flatNodes = useMemo(() => flattenTree(treeData?.tree ?? []), [treeData]);

  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const effectiveNode =
    flatNodes.find((n) => n.id === selectedNodeId) ?? flatNodes[0] ?? null;

  const { data: resourcesData } = useVenueResources(
    venue.slug,
    effectiveNode?.path ?? null,
    {},
  );

  // 新建子节点表单状态
  const [showAddNode, setShowAddNode] = useState(false);
  const [newNodeSlug, setNewNodeSlug] = useState("");
  const [newNodeName, setNewNodeName] = useState("");
  const [newNodeType, setNewNodeType] = useState("ZONE");

  // 节点白名单 policyOverride 派生+草稿态（零 useEffect）
  const [policyDraft, setPolicyDraft] = useState<{
    nodeId: string;
    form: PolicyFormState;
  } | null>(null);

  const policyForm: PolicyFormState =
    policyDraft && effectiveNode && policyDraft.nodeId === effectiveNode.id
      ? policyDraft.form
      : buildPolicyFormFromNode(effectiveNode);

  const updatePolicyForm = (patch: Partial<PolicyFormState>) => {
    if (!effectiveNode) return;
    setPolicyDraft((prev) => {
      const base =
        prev && prev.nodeId === effectiveNode.id
          ? prev.form
          : buildPolicyFormFromNode(effectiveNode);
      return {
        nodeId: effectiveNode.id,
        form: { ...base, ...patch },
      };
    });
  };

  // 新增动态资源表单状态（按 Schema 签名派生默认值，零 useEffect）
  const schemaSignature = useMemo(
    () => JSON.stringify(venue.attributeSchema),
    [venue.attributeSchema],
  );
  const [showAddResource, setShowAddResource] = useState(false);
  const [newResCode, setNewResCode] = useState("");
  const [newResName, setNewResName] = useState("");
  const [attrDraft, setAttrDraft] = useState<{
    schemaSig: string;
    values: Record<string, unknown>;
  } | null>(null);

  const newResAttrs: Record<string, unknown> =
    attrDraft && attrDraft.schemaSig === schemaSignature
      ? attrDraft.values
      : buildDefaultAttrValues(venue.attributeSchema);

  const updateNewResAttr = (key: string, value: unknown) => {
    setAttrDraft((prev) => {
      const base =
        prev && prev.schemaSig === schemaSignature
          ? prev.values
          : buildDefaultAttrValues(venue.attributeSchema);
      return {
        schemaSig: schemaSignature,
        values: { ...base, [key]: value },
      };
    });
  };

  // 故障免责清退预检确认弹窗态
  const [maintenancePreview, setMaintenancePreview] = useState<MaintenanceActionData | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const createNode = useCreateSpaceNode();
  const updateNode = useUpdateSpaceNode();
  const nodeMaintenance = useSpaceNodeMaintenance();
  const createResource = useCreateResource();
  const resourceMaintenance = useResourceMaintenance();

  const handleCreateChildNode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveNode) return;
    setFeedback(null);
    try {
      const res = await createNode.mutateAsync({
        venueId: venue.id,
        body: {
          parentId: effectiveNode.id,
          slug: newNodeSlug.trim().toLowerCase(),
          name: newNodeName.trim(),
          nodeType: newNodeType.trim().toUpperCase(),
        },
      });
      setSelectedNodeId(res.node.id);
      setNewNodeSlug("");
      setNewNodeName("");
      setShowAddNode(false);
      setFeedback({
        type: "success",
        text: `已新增空间节点「${res.node.name}」（路径 ${res.node.path}）。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "新建空间节点失败",
      });
    }
  };

  const handleSavePolicyOverride = async (clearAll = false) => {
    if (!effectiveNode) return;
    setFeedback(null);

    let payload: SpaceNodePolicyOverride | null = null;
    if (!clearAll) {
      const prev = effectiveNode.policyOverride;
      const next: SpaceNodePolicyOverride = {};
      const openStart = timeStrToOptionalMinute(policyForm.openStart);
      const openEnd = timeStrToOptionalMinute(policyForm.openEnd);
      if (openStart !== undefined) next.openStartMinute = openStart;
      if (openEnd !== undefined) next.openEndMinute = openEnd;

      const weight = parseOptionalInt(policyForm.defaultWeight);
      const preservedWeightRules = prev?.quota?.weightRules;
      if (weight !== undefined || preservedWeightRules !== undefined) {
        next.quota = {
          ...(weight !== undefined ? { defaultWeight: weight } : {}),
          ...(preservedWeightRules !== undefined ? { weightRules: preservedWeightRules } : {}),
        };
      }

      const grace = parseOptionalInt(policyForm.checkinGrace);
      const tlMax = parseOptionalInt(policyForm.tempLeaveMax);
      const tlCount = parseOptionalInt(policyForm.maxTempLeaveCount);
      const preservedEarly = prev?.fulfillment?.checkinEarlyMinutes;
      if (
        preservedEarly !== undefined ||
        grace !== undefined ||
        policyForm.allowTempLeave !== "inherit" ||
        tlMax !== undefined ||
        tlCount !== undefined
      ) {
        next.fulfillment = {
          ...(preservedEarly !== undefined ? { checkinEarlyMinutes: preservedEarly } : {}),
          ...(grace !== undefined ? { checkinGraceMinutes: grace } : {}),
          ...(policyForm.allowTempLeave !== "inherit"
            ? { allowTempLeave: policyForm.allowTempLeave === "true" }
            : {}),
          ...(tlMax !== undefined ? { tempLeaveMaxMinutes: tlMax } : {}),
          ...(tlCount !== undefined ? { maxTempLeaveCount: tlCount } : {}),
        };
      }

      const minScore = parseOptionalInt(policyForm.minScore);
      const noShow = parseOptionalInt(policyForm.noShowPenalty);
      const preservedReward = prev?.credit?.completedReward;
      const preservedCancelPenalty = prev?.credit?.cancelPenalty;
      const preservedTempLeavePenalty = prev?.credit?.tempLeaveTimeoutPenalty;
      if (
        minScore !== undefined ||
        noShow !== undefined ||
        preservedReward !== undefined ||
        preservedCancelPenalty !== undefined ||
        preservedTempLeavePenalty !== undefined
      ) {
        next.credit = {
          ...(minScore !== undefined ? { minScoreToBook: minScore } : {}),
          ...(preservedReward !== undefined ? { completedReward: preservedReward } : {}),
          ...(preservedCancelPenalty !== undefined
            ? { cancelPenalty: preservedCancelPenalty }
            : {}),
          ...(noShow !== undefined ? { noShowPenalty: noShow } : {}),
          ...(preservedTempLeavePenalty !== undefined
            ? { tempLeaveTimeoutPenalty: preservedTempLeavePenalty }
            : {}),
        };
      }
      payload = Object.keys(next).length > 0 ? next : null;
    }

    try {
      const res = await updateNode.mutateAsync({
        spaceNodeId: effectiveNode.id,
        body: { policyOverride: payload },
      });
      setPolicyDraft(null);
      setFeedback({
        type: "success",
        text:
          payload === null
            ? `已清空「${res.node.name}」的策略覆写，现已完全继承父级策略。`
            : `已保存「${res.node.name}」的白名单策略覆写（最终准入分 ≥ ${res.node.effectivePolicy.credit.minScoreToBook}，营业 ${minuteToTimeStr(res.node.effectivePolicy.openStartMinute)}–${minuteToTimeStr(res.node.effectivePolicy.openEndMinute)}）。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "保存策略覆写失败",
      });
    }
  };

  const handlePreviewMaintenance = async (
    targetType: "SPACE_NODE" | "RESOURCE",
    targetId: string,
  ) => {
    setFeedback(null);
    try {
      const preview =
        targetType === "SPACE_NODE"
          ? await nodeMaintenance.mutateAsync({
              spaceNodeId: targetId,
              body: { action: "DISABLE", evictActiveReservations: true, dryRun: true },
            })
          : await resourceMaintenance.mutateAsync({
              resourceId: targetId,
              body: { action: "DISABLE", evictActiveReservations: true, dryRun: true },
            });
      setMaintenancePreview(preview);
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "预检受影响订单失败",
      });
    }
  };

  const handleConfirmMaintenanceDisable = async () => {
    if (!maintenancePreview) return;
    setFeedback(null);
    try {
      const res =
        maintenancePreview.targetType === "SPACE_NODE"
          ? await nodeMaintenance.mutateAsync({
              spaceNodeId: maintenancePreview.targetId,
              body: { action: "DISABLE", evictActiveReservations: true, dryRun: false },
            })
          : await resourceMaintenance.mutateAsync({
              resourceId: maintenancePreview.targetId,
              body: { action: "DISABLE", evictActiveReservations: true, dryRun: false },
            });
      setMaintenancePreview(null);
      setFeedback({
        type: "success",
        text: `已对「${res.targetName}」完成软停用并执行 ADMIN_MAINTENANCE 免责清退：免责退订 ${res.evictedReservationCount} 笔活跃预约（0 扣分、全额退配额）、取消 ${res.cancelledWaitlistCount} 条候补。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "执行故障清退软停用失败",
      });
    }
  };

  const handleEnableTarget = async (
    targetType: "SPACE_NODE" | "RESOURCE",
    targetId: string,
  ) => {
    setFeedback(null);
    try {
      const res =
        targetType === "SPACE_NODE"
          ? await nodeMaintenance.mutateAsync({
              spaceNodeId: targetId,
              body: { action: "ENABLE", evictActiveReservations: false, dryRun: false },
            })
          : await resourceMaintenance.mutateAsync({
              resourceId: targetId,
              body: { action: "ENABLE", evictActiveReservations: false, dryRun: false },
            });
      setFeedback({
        type: "success",
        text: `已恢复启用「${res.targetName}」，现可正常预约。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "恢复启用失败",
      });
    }
  };

  const handleCreateResource = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!effectiveNode) return;
    setFeedback(null);
    try {
      const res = await createResource.mutateAsync({
        venueId: venue.id,
        body: {
          spaceNodeId: effectiveNode.id,
          code: newResCode.trim().toUpperCase(),
          name: newResName.trim(),
          attributes: newResAttrs,
        },
      });
      setNewResCode("");
      setNewResName("");
      setShowAddResource(false);
      setFeedback({
        type: "success",
        text: `已在「${effectiveNode.name}」下新增资源「${res.resource.name}（${res.resource.code}）」，已通过动态属性 Schema 严格校验。`,
      });
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "新增资源失败",
      });
    }
  };

  const resources: ResourceItemDto[] = resourcesData?.resources ?? [];

  return (
    <div className="space-y-4">
      {feedback && (
        <div
          className={cn(
            "flex items-start gap-2 rounded-xl border px-4 py-3 text-xs",
            feedback.type === "success"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800",
          )}
        >
          {feedback.type === "success" ? (
            <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0 text-emerald-600" />
          ) : (
            <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-rose-600" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* 故障免责清退预检确认条 */}
      {maintenancePreview && (
        <Card className="border-amber-300 bg-amber-50/90">
          <CardHeader className="pb-2">
            <CardTitle className="flex items-center gap-2 text-sm text-amber-950">
              <Wrench className="h-4 w-4 text-amber-700" />
              故障免责清退与软停用影响预检：{maintenancePreview.targetName}
            </CardTitle>
            <CardDescription className="text-amber-800">
              确认后将在单事务内软停用目标（影响 {maintenancePreview.affectedResourceCount} 项资源），并以{" "}
              <code>ADMIN_MAINTENANCE</code> 免责清退{" "}
              <strong>{maintenancePreview.activeReservationCount}</strong> 笔未结束活跃预约（0 扣分、全额退还配额、不触发候补递补）及取消{" "}
              <strong>{maintenancePreview.activeWaitlistCount}</strong> 条排队候补。
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {maintenancePreview.affectedReservations.length > 0 && (
              <div className="max-h-36 space-y-1 overflow-y-auto rounded-lg border border-amber-200 bg-white/80 p-2 text-xs text-slate-700">
                {maintenancePreview.affectedReservations.map((r) => (
                  <div key={r.id} className="flex items-center justify-between gap-2">
                    <span>
                      {r.resourceName}（{r.resourceCode}）· {r.userName}
                    </span>
                    <span className="font-mono text-[11px] text-slate-500">
                      {r.bookingDate} [{r.status}]
                    </span>
                  </div>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                variant="destructive"
                disabled={nodeMaintenance.isPending || resourceMaintenance.isPending}
                onClick={() => void handleConfirmMaintenanceDisable()}
              >
                确认执行免责清退并软停用
              </Button>
              <Button
                size="sm"
                variant="outline"
                onClick={() => setMaintenancePreview(null)}
              >
                取消
              </Button>
            </div>
          </CardContent>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-12">
        {/* 左侧 4 列：场馆无限层级空间树 */}
        <Card className="min-w-0 lg:col-span-4 lg:self-start">
          <CardHeader className="pb-3">
            <div className="flex items-center justify-between gap-2">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Layers className="h-4 w-4 text-blue-600" />
                空间层级树（{flatNodes.length}）
              </CardTitle>
              <Button
                size="sm"
                variant="outline"
                disabled={!effectiveNode}
                onClick={() => setShowAddNode((v) => !v)}
              >
                <FolderPlus className="h-3.5 w-3.5" />
                加子节点
              </Button>
            </div>
            <CardDescription>点击任意节点配置白名单策略、管理资源或执行片区故障软停用。</CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            {showAddNode && effectiveNode && (
              <form
                onSubmit={(e) => void handleCreateChildNode(e)}
                className="space-y-2 rounded-xl border border-blue-200 bg-blue-50/50 p-3 text-xs"
              >
                <p className="font-semibold text-blue-950">
                  在「{effectiveNode.name}」下新建子节点
                </p>
                <Input
                  value={newNodeSlug}
                  onChange={(e) =>
                    setNewNodeSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
                  }
                  placeholder="slug（如 zone-c）"
                  className="h-8 font-mono text-xs"
                  required
                />
                <Input
                  value={newNodeName}
                  onChange={(e) => setNewNodeName(e.target.value)}
                  placeholder="节点名称（如 C 区安静自习区）"
                  className="h-8 text-xs"
                  required
                />
                <Input
                  value={newNodeType}
                  onChange={(e) => setNewNodeType(e.target.value.toUpperCase())}
                  placeholder="类型（如 FLOOR / ZONE / ROW）"
                  className="h-8 font-mono text-xs"
                  required
                />
                <p className="font-mono text-[10px] text-slate-500">
                  预览路径：{effectiveNode.path}
                  {newNodeSlug || "<slug>"}/
                </p>
                <div className="flex gap-2">
                  <Button type="submit" size="sm" disabled={createNode.isPending}>
                    创建节点
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => setShowAddNode(false)}
                  >
                    取消
                  </Button>
                </div>
              </form>
            )}

            {treeLoading ? (
              <div className="h-48 animate-pulse rounded-xl bg-slate-100" />
            ) : (
              <div className="space-y-1">
                {flatNodes.map((node) => {
                  const selected = effectiveNode?.id === node.id;
                  return (
                    <button
                      key={node.id}
                      type="button"
                      onClick={() => {
                        setSelectedNodeId(node.id);
                        setPolicyDraft(null);
                        setMaintenancePreview(null);
                      }}
                      style={{ paddingLeft: `${10 + node.depth * 14}px` }}
                      className={cn(
                        "flex w-full items-center justify-between gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors",
                        selected
                          ? "border-blue-600 bg-blue-50 text-blue-950"
                          : "border-transparent hover:border-slate-200 hover:bg-slate-50",
                      )}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate font-medium">{node.name}</span>
                          {node.hasPolicyOverride && (
                            <Badge variant="default" className="px-1 py-0 text-[9px]">
                              覆写
                            </Badge>
                          )}
                          {!node.isEffectiveActive && (
                            <Badge variant="danger" className="px-1 py-0 text-[9px]">
                              停用
                            </Badge>
                          )}
                        </div>
                        <p className="truncate font-mono text-[10px] text-slate-400">
                          {node.path}
                        </p>
                      </div>
                      <Badge variant="secondary" className="shrink-0 text-[10px]">
                        {node.totalResourceCount}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            )}
          </CardContent>
        </Card>

        {/* 右侧 8 列：白名单策略台 + 节点维护 + 资源管理 */}
        <div className="min-w-0 space-y-5 lg:col-span-8">
          {effectiveNode && (
            <>
              {/* 1. SpaceNodePolicyOverride 白名单策略配置台 */}
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="flex items-center gap-2 text-sm">
                        <SlidersHorizontal className="h-4 w-4 text-blue-600" />
                        节点白名单策略台：{effectiveNode.name}
                      </CardTitle>
                      <CardDescription>
                        路径 <code className="font-mono">{effectiveNode.path}</code> · 留空字段自动继承父级；信用准入分仅允许向上收紧（只紧不松）。
                      </CardDescription>
                    </div>
                    <div className="flex items-center gap-2">
                      {effectiveNode.isActive ? (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() =>
                            void handlePreviewMaintenance("SPACE_NODE", effectiveNode.id)
                          }
                        >
                          <Wrench className="h-3.5 w-3.5 text-amber-600" />
                          片区故障清退并软停用
                        </Button>
                      ) : (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleEnableTarget("SPACE_NODE", effectiveNode.id)}
                        >
                          <Power className="h-3.5 w-3.5 text-emerald-600" />
                          恢复启用该节点
                        </Button>
                      )}
                    </div>
                  </div>
                </CardHeader>

                <CardContent className="space-y-4">
                  {/* 受保护锁定字段说明条 */}
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-600">
                    <div className="flex items-center gap-1.5 font-semibold text-slate-800">
                      <Lock className="h-3.5 w-3.5 text-slate-500" />
                      以下受保护场馆级字段严禁子节点覆写（后端 .strict() 白名单物理拦截 422）：
                    </div>
                    <div className="mt-1.5 flex flex-wrap gap-1.5">
                      <Badge variant="outline">
                        槽粒度：{effectiveNode.effectivePolicy.slotDurationMinutes}m
                      </Badge>
                      <Badge variant="outline">
                        配额模式：{effectiveNode.effectivePolicy.quota.mode}
                      </Badge>
                      <Badge variant="outline">
                        并发活跃单上限：{effectiveNode.effectivePolicy.quota.maxActiveReservations}
                      </Badge>
                      <Badge variant="outline">
                        候补预锁/截止：{effectiveNode.effectivePolicy.fulfillment.waitlistHoldMinutes}m /{" "}
                        {effectiveNode.effectivePolicy.fulfillment.waitlistCutoffMinutes}m
                      </Badge>
                    </div>
                  </div>

                  {/* 白名单可覆写字段表单 */}
                  <div className="grid gap-3 sm:grid-cols-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        营业开始（生效：
                        {minuteToTimeStr(effectiveNode.effectivePolicy.openStartMinute)}）
                      </label>
                      <Input
                        type="time"
                        value={policyForm.openStart}
                        onChange={(e) => updatePolicyForm({ openStart: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        营业结束（生效：
                        {minuteToTimeStr(effectiveNode.effectivePolicy.openEndMinute)}）
                      </label>
                      <Input
                        type="time"
                        value={policyForm.openEnd}
                        onChange={(e) => updatePolicyForm({ openEnd: e.target.value })}
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        准入最低信用分（生效：≥{effectiveNode.effectivePolicy.credit.minScoreToBook}）
                      </label>
                      <Input
                        type="number"
                        min={60}
                        max={100}
                        value={policyForm.minScore}
                        onChange={(e) => updatePolicyForm({ minScore: e.target.value })}
                        placeholder="留空继承父级"
                        className="h-8 text-xs"
                      />
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        局部默认权重（生效：{effectiveNode.effectivePolicy.quota.defaultWeight ?? "-"}）
                      </label>
                      <Input
                        type="number"
                        min={1}
                        max={100}
                        value={policyForm.defaultWeight}
                        onChange={(e) => updatePolicyForm({ defaultWeight: e.target.value })}
                        placeholder="留空继承"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        签到宽限分钟（生效：
                        {effectiveNode.effectivePolicy.fulfillment.checkinGraceMinutes}m）
                      </label>
                      <Input
                        type="number"
                        min={1}
                        max={120}
                        value={policyForm.checkinGrace}
                        onChange={(e) => updatePolicyForm({ checkinGrace: e.target.value })}
                        placeholder="留空继承"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        允许中途暂离（生效：
                        {effectiveNode.effectivePolicy.fulfillment.allowTempLeave ? "允许" : "禁止"}）
                      </label>
                      <select
                        value={policyForm.allowTempLeave}
                        onChange={(e) =>
                          updatePolicyForm({
                            allowTempLeave: e.target.value as "inherit" | "true" | "false",
                          })
                        }
                        className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                      >
                        <option value="inherit">继承父级</option>
                        <option value="true">覆写：允许暂离</option>
                        <option value="false">覆写：禁止暂离</option>
                      </select>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        暂离单次上限（生效：
                        {effectiveNode.effectivePolicy.fulfillment.tempLeaveMaxMinutes}m）
                      </label>
                      <Input
                        type="number"
                        min={1}
                        max={240}
                        value={policyForm.tempLeaveMax}
                        onChange={(e) => updatePolicyForm({ tempLeaveMax: e.target.value })}
                        placeholder="留空继承"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        暂离次数上限（生效：
                        {effectiveNode.effectivePolicy.fulfillment.maxTempLeaveCount}次）
                      </label>
                      <Input
                        type="number"
                        min={0}
                        max={10}
                        value={policyForm.maxTempLeaveCount}
                        onChange={(e) => updatePolicyForm({ maxTempLeaveCount: e.target.value })}
                        placeholder="留空继承"
                        className="h-8 text-xs"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-slate-700">
                        爽约扣分（生效：-{effectiveNode.effectivePolicy.credit.noShowPenalty}）
                      </label>
                      <Input
                        type="number"
                        min={0}
                        max={100}
                        value={policyForm.noShowPenalty}
                        onChange={(e) => updatePolicyForm({ noShowPenalty: e.target.value })}
                        placeholder="留空继承"
                        className="h-8 text-xs"
                      />
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                    {effectiveNode.hasPolicyOverride && (
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={updateNode.isPending}
                        onClick={() => void handleSavePolicyOverride(true)}
                      >
                        <RotateCcw className="h-3.5 w-3.5" />
                        清空覆写（恢复继承）
                      </Button>
                    )}
                    <Button
                      size="sm"
                      disabled={updateNode.isPending}
                      onClick={() => void handleSavePolicyOverride(false)}
                    >
                      <Save className="h-3.5 w-3.5" />
                      {updateNode.isPending ? "校验并保存..." : "保存白名单策略覆写"}
                    </Button>
                  </div>
                </CardContent>
              </Card>

              {/* 2. 当前子树资源列表 + 动态属性资源新增 + 单资源故障软停用 */}
              <Card>
                <CardHeader className="pb-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <CardTitle className="text-sm">
                        节点下资源管理与故障软停用（{resources.length}）
                      </CardTitle>
                      <CardDescription>
                        新增资源表单根据当前场馆 <code>attributeSchema</code> 自动生成；故障维护遵循软停用纪律，严禁硬删除历史数据。
                      </CardDescription>
                    </div>
                    <Button
                      size="sm"
                      variant={showAddResource ? "outline" : "primary"}
                      onClick={() => setShowAddResource((v) => !v)}
                    >
                      <Plus className="h-3.5 w-3.5" />
                      {showAddResource ? "收起表单" : "新增资源"}
                    </Button>
                  </div>
                </CardHeader>

                <CardContent className="space-y-3">
                  {showAddResource && (
                    <form
                      onSubmit={(e) => void handleCreateResource(e)}
                      className="space-y-3 rounded-xl border border-blue-200 bg-blue-50/40 p-4"
                    >
                      <p className="text-xs font-semibold text-blue-950">
                        在「{effectiveNode.name}」直接新增资源（自动校验动态属性 Schema）
                      </p>
                      <div className="grid gap-3 sm:grid-cols-2">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-700">
                            资源唯一编码
                          </label>
                          <Input
                            value={newResCode}
                            onChange={(e) =>
                              setNewResCode(e.target.value.toUpperCase().replace(/[^A-Z0-9_-]/g, ""))
                            }
                            placeholder="例如：PF-103"
                            className="h-8 font-mono text-xs"
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-700">资源名称</label>
                          <Input
                            value={newResName}
                            onChange={(e) => setNewResName(e.target.value)}
                            placeholder="例如：103 施坦威演奏琴房"
                            className="h-8 text-xs"
                            required
                          />
                        </div>
                      </div>

                      {venue.attributeSchema.length > 0 && (
                        <div className="grid gap-3 border-t border-blue-100 pt-3 sm:grid-cols-3">
                          {venue.attributeSchema.map((field) => (
                            <div key={field.key} className="space-y-1">
                              <label className="text-[11px] font-medium text-slate-700">
                                {field.label}
                                {field.type === "number" && field.unit ? ` (${field.unit})` : ""}
                                {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                              </label>
                              {field.type === "boolean" && (
                                <label className="flex h-8 cursor-pointer items-center gap-2 rounded-lg border border-slate-200 bg-white px-2.5 text-xs">
                                  <input
                                    type="checkbox"
                                    checked={Boolean(newResAttrs[field.key])}
                                    onChange={(e) =>
                                      updateNewResAttr(field.key, e.target.checked)
                                    }
                                  />
                                  <span>{newResAttrs[field.key] ? "是" : "否"}</span>
                                </label>
                              )}
                              {field.type === "select" && (
                                <select
                                  value={String(newResAttrs[field.key] ?? "")}
                                  onChange={(e) =>
                                    updateNewResAttr(field.key, e.target.value)
                                  }
                                  className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                                >
                                  {field.options.map((opt) => (
                                    <option key={opt} value={opt}>
                                      {opt}
                                    </option>
                                  ))}
                                </select>
                              )}
                              {field.type === "number" && (
                                <Input
                                  type="number"
                                  min={field.min}
                                  max={field.max}
                                  step="any"
                                  value={
                                    newResAttrs[field.key] === undefined
                                      ? ""
                                      : String(newResAttrs[field.key])
                                  }
                                  onChange={(e) =>
                                    updateNewResAttr(field.key, Number(e.target.value))
                                  }
                                  className="h-8 text-xs"
                                  required={field.required}
                                />
                              )}
                            </div>
                          ))}
                        </div>
                      )}

                      <div className="flex justify-end gap-2">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => setShowAddResource(false)}
                        >
                          取消
                        </Button>
                        <Button type="submit" size="sm" disabled={createResource.isPending}>
                          {createResource.isPending ? "校验并创建..." : "确认新增资源"}
                        </Button>
                      </div>
                    </form>
                  )}

                  {resources.length === 0 ? (
                    <p className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-8 text-center text-xs text-slate-500">
                      该空间节点下暂无资源，点击右上角「新增资源」即可录入。
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {resources.map((res) => (
                        <div
                          key={res.id}
                          className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3"
                        >
                          <div className="space-y-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] font-bold text-slate-700">
                                {res.code}
                              </span>
                              <span className="text-xs font-semibold text-slate-900">
                                {res.name}
                              </span>
                              {res.isEffectiveAvailable ? (
                                <Badge variant="success">启用中</Badge>
                              ) : (
                                <Badge variant="danger">
                                  <Ban className="h-3 w-3" />
                                  {res.isAvailable ? "祖先节点停用" : "维护软停用"}
                                </Badge>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500">
                              {res.spaceBreadcrumb.join(" / ")} ·{" "}
                              {Object.entries(res.attributes)
                                .map(([k, v]) => `${k}=${String(v)}`)
                                .join(" · ")}
                            </p>
                          </div>

                          <div>
                            {res.isAvailable ? (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handlePreviewMaintenance("RESOURCE", res.id)}
                              >
                                <Wrench className="h-3.5 w-3.5 text-amber-600" />
                                故障清退并软停用
                              </Button>
                            ) : (
                              <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void handleEnableTarget("RESOURCE", res.id)}
                              >
                                <Power className="h-3.5 w-3.5 text-emerald-600" />
                                恢复启用
                              </Button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </CardContent>
              </Card>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
