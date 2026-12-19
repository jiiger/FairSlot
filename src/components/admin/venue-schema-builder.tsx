"use client";

import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  CheckCircle2,
  Eye,
  Lock,
  Music,
  Plus,
  Save,
  ShieldAlert,
  Sparkles,
  Trash2,
  Users,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useCreateVenue, useUpdateVenue } from "@/hooks/useAdminConfig";
import type {
  AttributeFieldDef,
  AttributeSchemaDef,
  CreateVenueRequest,
  VenuePolicy,
  VenueSummaryDto,
} from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface VenueSchemaBuilderProps {
  activeVenue: VenueSummaryDto | null;
  onVenueCreated?: (venue: VenueSummaryDto) => void;
}

interface DraftField {
  uid: string;
  key: string;
  label: string;
  type: "boolean" | "select" | "number";
  required: boolean;
  defaultBool: boolean;
  optionsText: string;
  defaultSelect: string;
  minText: string;
  maxText: string;
  unit: string;
  isExistingLocked?: boolean;
}

const DEFAULT_NEW_POLICY: VenuePolicy = {
  timezone: "Asia/Shanghai",
  slotDurationMinutes: 60,
  openStartMinute: 480,
  openEndMinute: 1320,
  maxAdvanceDays: 7,
  minPickupRemainingMinutes: 15,
  quota: {
    mode: "DURATION_QUOTA",
    dailyMaxMinutes: 180,
    maxActiveReservations: 2,
    defaultWeight: 1,
  },
  fulfillment: {
    checkinEarlyMinutes: 15,
    checkinGraceMinutes: 15,
    allowTempLeave: true,
    tempLeaveMaxMinutes: 20,
    maxTempLeaveCount: 1,
    minRewardFulfillMinutes: 15,
    waitlistHoldMinutes: 10,
    waitlistCutoffMinutes: 30,
  },
  credit: {
    minScoreToBook: 60,
    completedReward: 2,
    cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
    noShowPenalty: 30,
    tempLeaveTimeoutPenalty: 30,
  },
};

function schemaToDrafts(schema: AttributeSchemaDef, lockExisting: boolean): DraftField[] {
  return schema.map((f, idx) => ({
    uid: `${f.key}-${idx}`,
    key: f.key,
    label: f.label,
    type: f.type,
    required: f.required,
    defaultBool: f.type === "boolean" ? (f.defaultValue ?? false) : false,
    optionsText: f.type === "select" ? f.options.join(", ") : "",
    defaultSelect: f.type === "select" ? (f.defaultValue ?? "") : "",
    minText: f.type === "number" && f.min !== undefined ? String(f.min) : "",
    maxText: f.type === "number" && f.max !== undefined ? String(f.max) : "",
    unit: f.type === "number" ? (f.unit ?? "") : "",
    isExistingLocked: lockExisting,
  }));
}

function draftsToSchema(drafts: DraftField[]): AttributeSchemaDef {
  return drafts.map((d) => {
    if (d.type === "boolean") {
      return {
        key: d.key.trim(),
        label: d.label.trim(),
        type: "boolean" as const,
        required: d.required,
        defaultValue: d.defaultBool,
      };
    }
    if (d.type === "select") {
      const options = d.optionsText
        .split(/[,，\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      return {
        key: d.key.trim(),
        label: d.label.trim(),
        type: "select" as const,
        required: d.required,
        options,
        ...(d.defaultSelect.trim() ? { defaultValue: d.defaultSelect.trim() } : {}),
      };
    }
    const min = d.minText.trim() !== "" ? Number(d.minText) : undefined;
    const max = d.maxText.trim() !== "" ? Number(d.maxText) : undefined;
    return {
      key: d.key.trim(),
      label: d.label.trim(),
      type: "number" as const,
      required: d.required,
      ...(min !== undefined && Number.isFinite(min) ? { min } : {}),
      ...(max !== undefined && Number.isFinite(max) ? { max } : {}),
      ...(d.unit.trim() ? { unit: d.unit.trim() } : {}),
    };
  });
}

function minuteToTimeStr(min: number): string {
  const h = Math.floor(min / 60);
  const m = min % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

function timeStrToMinute(val: string, fallback: number): number {
  const parts = val.split(":");
  if (parts.length !== 2) return fallback;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (!Number.isInteger(h) || !Number.isInteger(m)) return fallback;
  return h * 60 + m;
}

const PIANO_PRESET_ZONES: NonNullable<CreateVenueRequest["initialZones"]> = [
  {
    slug: "grand-hall",
    name: "1F 三角钢琴琴房区",
    nodeType: "ZONE",
    policyOverride: {
      credit: { minScoreToBook: 75 },
    },
    resources: [
      {
        code: "PF-101",
        name: "101 施坦威三角琴房",
        attributes: { pianoType: "三角钢琴", soundproofLevel: 5, hasMetronome: true },
      },
      {
        code: "PF-102",
        name: "102 雅马哈三角琴房",
        attributes: { pianoType: "三角钢琴", soundproofLevel: 5, hasMetronome: true },
      },
    ],
  },
  {
    slug: "upright-rooms",
    name: "2F 立式钢琴练习区",
    nodeType: "ZONE",
    resources: [
      {
        code: "PF-201",
        name: "201 标准立式琴房",
        attributes: { pianoType: "立式钢琴", soundproofLevel: 4, hasMetronome: true },
      },
      {
        code: "PF-202",
        name: "202 电钢静音练琴房",
        attributes: { pianoType: "电钢琴", soundproofLevel: 3, hasMetronome: false },
      },
    ],
  },
];

const SEMINAR_PRESET_ZONES: NonNullable<CreateVenueRequest["initialZones"]> = [
  {
    slug: "floor-4",
    name: "4F 创新研讨区",
    nodeType: "FLOOR",
    resources: [
      {
        code: "SM-401",
        name: "401 智慧白板研讨室",
        attributes: { displayType: "86寸触控屏", capacity: 8, hasWhiteboard: true },
      },
      {
        code: "SM-402",
        name: "402 小型组会研讨室",
        attributes: { displayType: "4K投影", capacity: 6, hasWhiteboard: true },
      },
    ],
  },
];

export function VenueSchemaBuilder({
  activeVenue,
  onVenueCreated,
}: VenueSchemaBuilderProps) {
  const [mode, setMode] = useState<"edit" | "create">(activeVenue ? "edit" : "create");

  // 表单状态（根据 mode 与 activeVenue 初始化）
  const [slug, setSlug] = useState(activeVenue?.slug ?? "");
  const [name, setName] = useState(activeVenue?.name ?? "");
  const [description, setDescription] = useState(activeVenue?.description ?? "");
  const [scenarioType, setScenarioType] = useState(activeVenue?.scenarioType ?? "CUSTOM");
  const [policy, setPolicy] = useState<VenuePolicy>(
    activeVenue ? activeVenue.defaultPolicy : DEFAULT_NEW_POLICY,
  );
  const [draftFields, setDraftFields] = useState<DraftField[]>(
    activeVenue ? schemaToDrafts(activeVenue.attributeSchema, true) : [],
  );
  const [initialZones, setInitialZones] = useState<
    NonNullable<CreateVenueRequest["initialZones"]>
  >([]);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; text: string } | null>(
    null,
  );

  const createVenue = useCreateVenue();
  const updateVenue = useUpdateVenue();

  const switchToEditMode = () => {
    setMode("edit");
    setFeedback(null);
    if (activeVenue) {
      setSlug(activeVenue.slug);
      setName(activeVenue.name);
      setDescription(activeVenue.description ?? "");
      setScenarioType(activeVenue.scenarioType);
      setPolicy(activeVenue.defaultPolicy);
      setDraftFields(schemaToDrafts(activeVenue.attributeSchema, true));
      setInitialZones([]);
    }
  };

  const switchToCreateMode = () => {
    setMode("create");
    setFeedback(null);
    setSlug("");
    setName("");
    setDescription("");
    setScenarioType("CUSTOM");
    setPolicy(DEFAULT_NEW_POLICY);
    setDraftFields([]);
    setInitialZones([]);
  };

  const loadPianoTemplate = () => {
    setMode("create");
    setFeedback(null);
    setSlug("music-piano-hall");
    setName("音乐学院琴房");
    setDescription("零代码现场构建的第 4 场景：支持按钢琴类型、隔音等级与节拍器配置检索，单日时长配额制且支持 1 次短时暂离。");
    setScenarioType("PIANO_ROOM");
    setPolicy({
      timezone: "Asia/Shanghai",
      slotDurationMinutes: 30,
      openStartMinute: 480,
      openEndMinute: 1320,
      maxAdvanceDays: 5,
      minPickupRemainingMinutes: 15,
      quota: {
        mode: "DURATION_QUOTA",
        dailyMaxMinutes: 180,
        maxActiveReservations: 2,
      },
      fulfillment: {
        checkinEarlyMinutes: 10,
        checkinGraceMinutes: 15,
        allowTempLeave: true,
        tempLeaveMaxMinutes: 15,
        maxTempLeaveCount: 1,
        minRewardFulfillMinutes: 15,
        waitlistHoldMinutes: 10,
        waitlistCutoffMinutes: 30,
      },
      credit: {
        minScoreToBook: 60,
        completedReward: 2,
        cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
        noShowPenalty: 30,
        tempLeaveTimeoutPenalty: 30,
      },
    });
    setDraftFields(
      schemaToDrafts(
        [
          {
            key: "pianoType",
            label: "钢琴类型",
            type: "select",
            required: true,
            options: ["三角钢琴", "立式钢琴", "电钢琴"],
            defaultValue: "立式钢琴",
          },
          {
            key: "soundproofLevel",
            label: "隔音等级",
            type: "number",
            required: true,
            min: 1,
            max: 5,
            unit: "级",
          },
          {
            key: "hasMetronome",
            label: "配节拍器",
            type: "boolean",
            required: true,
            defaultValue: true,
          },
        ],
        false,
      ),
    );
    setInitialZones(PIANO_PRESET_ZONES);
  };

  const loadSeminarTemplate = () => {
    setMode("create");
    setFeedback(null);
    setSlug("innovation-seminar");
    setName("创新学院研讨室");
    setDescription("支持按大屏类型、容纳人数和白板配置动态筛选，按周权重配额错峰调度。");
    setScenarioType("SEMINAR");
    setPolicy({
      timezone: "Asia/Shanghai",
      slotDurationMinutes: 60,
      openStartMinute: 480,
      openEndMinute: 1320,
      maxAdvanceDays: 7,
      minPickupRemainingMinutes: 15,
      quota: {
        mode: "WEIGHTED_QUOTA",
        weeklyPointLimit: 8,
        maxActiveReservations: 2,
        defaultWeight: 1,
        weightRules: [
          { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 840, endMinute: 1080, weight: 2 },
        ],
      },
      fulfillment: {
        checkinEarlyMinutes: 15,
        checkinGraceMinutes: 15,
        allowTempLeave: false,
        tempLeaveMaxMinutes: 15,
        maxTempLeaveCount: 0,
        minRewardFulfillMinutes: 15,
        waitlistHoldMinutes: 10,
        waitlistCutoffMinutes: 30,
      },
      credit: {
        minScoreToBook: 65,
        completedReward: 2,
        cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
        noShowPenalty: 30,
        tempLeaveTimeoutPenalty: 30,
      },
    });
    setDraftFields(
      schemaToDrafts(
        [
          {
            key: "displayType",
            label: "显示设备",
            type: "select",
            required: true,
            options: ["86寸触控屏", "4K投影", "无屏幕"],
            defaultValue: "86寸触控屏",
          },
          {
            key: "capacity",
            label: "容纳人数",
            type: "number",
            required: true,
            min: 2,
            max: 24,
            unit: "人",
          },
          {
            key: "hasWhiteboard",
            label: "磁性白板",
            type: "boolean",
            required: true,
            defaultValue: true,
          },
        ],
        false,
      ),
    );
    setInitialZones(SEMINAR_PRESET_ZONES);
  };

  const addDraftField = () => {
    setDraftFields((prev) => [
      ...prev,
      {
        uid: `field-${Date.now()}-${prev.length}`,
        key: `attr_${prev.length + 1}`,
        label: `自定义属性 ${prev.length + 1}`,
        type: "boolean",
        required: false,
        defaultBool: false,
        optionsText: "选项A, 选项B",
        defaultSelect: "选项A",
        minText: "0",
        maxText: "100",
        unit: "",
        isExistingLocked: false,
      },
    ]);
  };

  const moveDraftField = (index: number, delta: -1 | 1) => {
    setDraftFields((prev) => {
      const target = index + delta;
      if (target < 0 || target >= prev.length) return prev;
      const copy = [...prev];
      const [item] = copy.splice(index, 1);
      copy.splice(target, 0, item);
      return copy;
    });
  };

  const updateDraftField = (uid: string, patch: Partial<DraftField>) => {
    setDraftFields((prev) => prev.map((f) => (f.uid === uid ? { ...f, ...patch } : f)));
  };

  const removeDraftField = (uid: string) => {
    setDraftFields((prev) => prev.filter((f) => f.uid !== uid));
  };

  const previewSchema: AttributeFieldDef[] = useMemo(() => {
    try {
      return draftsToSchema(draftFields);
    } catch {
      return [];
    }
  }, [draftFields]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const attributeSchema = draftsToSchema(draftFields);

    const normalizedPolicy: VenuePolicy = {
      ...policy,
      quota:
        policy.quota.mode === "WEIGHTED_QUOTA"
          ? {
              mode: "WEIGHTED_QUOTA",
              weeklyPointLimit: policy.quota.weeklyPointLimit ?? 10,
              maxActiveReservations: policy.quota.maxActiveReservations,
              defaultWeight: policy.quota.defaultWeight ?? 1,
              ...(policy.quota.weightRules ? { weightRules: policy.quota.weightRules } : {}),
            }
          : {
              mode: "DURATION_QUOTA",
              dailyMaxMinutes: policy.quota.dailyMaxMinutes ?? 180,
              maxActiveReservations: policy.quota.maxActiveReservations,
            },
    };

    try {
      if (mode === "create") {
        const res = await createVenue.mutateAsync({
          slug: slug.trim().toLowerCase(),
          name: name.trim(),
          description: description.trim() || null,
          scenarioType: scenarioType.trim().toUpperCase(),
          defaultPolicy: normalizedPolicy,
          attributeSchema,
          ...(initialZones.length > 0 ? { initialZones } : {}),
        });
        setFeedback({
          type: "success",
          text: `零代码新建场景「${res.venue.name}」（/${res.venue.slug}/）成功！已创建 ${res.createdNodeCount ?? 1} 个空间节点与 ${res.createdResourceCount ?? 0} 项初始资源，首页选座器已实时生效。`,
        });
        onVenueCreated?.(res.venue);
      } else if (activeVenue) {
        const res = await updateVenue.mutateAsync({
          venueId: activeVenue.id,
          body: {
            name: name.trim(),
            description: description.trim() || null,
            scenarioType: scenarioType.trim().toUpperCase(),
            defaultPolicy: normalizedPolicy,
            attributeSchema,
          },
        });
        setDraftFields(schemaToDrafts(res.venue.attributeSchema, true));
        setFeedback({
          type: "success",
          text: `已保存「${res.venue.name}」的动态属性 Schema 与默认策略（已完成全空间树策略一致性递归校验）。`,
        });
      }
    } catch (error) {
      setFeedback({
        type: "error",
        text: error instanceof Error ? error.message : "保存场馆配置失败",
      });
    }
  };

  const isPending = createVenue.isPending || updateVenue.isPending;

  return (
    <div className="space-y-5">
      {/* 顶部模式切换 + 零代码预设模板快捷栏 */}
      <Card>
        <CardHeader className="pb-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <CardTitle className="flex items-center gap-2 text-base">
                <Sparkles className="h-4 w-4 text-blue-600" />
                动态场景与自定义属性 Schema 构建器
              </CardTitle>
              <CardDescription>
                遵循开闭原则（OCP）：零改代码即可定义新场景的动态属性表单、配额模式与履约奖惩规则；编辑已有场馆时自动强制演进护栏（禁止更改已有字段类型）。
              </CardDescription>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {activeVenue && (
                <Button
                  size="sm"
                  variant={mode === "edit" ? "primary" : "outline"}
                  onClick={switchToEditMode}
                >
                  编辑当前场馆（{activeVenue.name}）
                </Button>
              )}
              <Button
                size="sm"
                variant={mode === "create" ? "primary" : "outline"}
                onClick={switchToCreateMode}
              >
                <Plus className="h-3.5 w-3.5" />
                新建空白场景
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent>
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-blue-100 bg-blue-50/60 p-3 text-xs">
            <span className="font-semibold text-blue-900">答辩现场一键载入第 4 场景模板：</span>
            <Button size="sm" variant="outline" onClick={loadPianoTemplate}>
              <Music className="h-3.5 w-3.5 text-indigo-600" />
              载入「音乐学院琴房」（含 2 分区 + 4 间琴房）
            </Button>
            <Button size="sm" variant="outline" onClick={loadSeminarTemplate}>
              <Users className="h-3.5 w-3.5 text-emerald-600" />
              载入「创新学院研讨室」（含 1 分区 + 2 研讨室）
            </Button>
          </div>
        </CardContent>
      </Card>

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

      <form onSubmit={(e) => void handleSubmit(e)} className="grid gap-5 lg:grid-cols-12">
        {/* 左侧 8 列：基础信息 + Schema 构建器 + 默认策略配置 */}
        <div className="min-w-0 space-y-5 lg:col-span-8">
          {/* 1. 基础信息 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">1. 场馆基础信息</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">
                  场馆唯一 Slug（仅小写字母/数字/连字符）
                </label>
                <Input
                  value={slug}
                  disabled={mode === "edit"}
                  onChange={(e) =>
                    setSlug(e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ""))
                  }
                  placeholder="例如：music-piano-hall"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">场馆显示名称</label>
                <Input
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="例如：音乐学院琴房"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">
                  场景类型标识（大写字母/下划线）
                </label>
                <Input
                  value={scenarioType}
                  onChange={(e) =>
                    setScenarioType(e.target.value.toUpperCase().replace(/[^A-Z0-9_]/g, ""))
                  }
                  placeholder="例如：PIANO_ROOM"
                  required
                />
              </div>
              <div className="space-y-1">
                <label className="text-xs font-medium text-slate-700">场景简介</label>
                <Input
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="简述预约规则与场景特色"
                />
              </div>
            </CardContent>
          </Card>

          {/* 2. 可视化自定义属性 Schema 构建器 */}
          <Card>
            <CardHeader className="pb-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <CardTitle className="text-sm">
                    2. 可视化自定义属性 Schema 构建器（{draftFields.length} 字段）
                  </CardTitle>
                  <CardDescription>
                    定义布尔开关、枚举下拉或数值范围字段，前台筛选栏与后台资源表单将自动据此渲染。
                  </CardDescription>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={addDraftField}>
                  <Plus className="h-3.5 w-3.5" />
                  添加属性字段
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-3">
              {draftFields.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 px-4 py-6 text-center text-xs text-slate-500">
                  暂无动态属性字段，点击右上角「添加属性字段」或载入「琴房」预设模板快速配置。
                </div>
              ) : (
                draftFields.map((field, index) => (
                  <div
                    key={field.uid}
                    className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/50 p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" className="font-mono text-[11px]">
                          #{index + 1}
                        </Badge>
                        {field.isExistingLocked && (
                          <Badge variant="secondary" className="gap-1 text-[10px]">
                            <Lock className="h-2.5 w-2.5" />
                            演进护栏：类型已锁定
                          </Badge>
                        )}
                      </div>
                      <div className="flex items-center gap-1">
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={index === 0}
                          onClick={() => moveDraftField(index, -1)}
                        >
                          <ArrowUp className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={index === draftFields.length - 1}
                          onClick={() => moveDraftField(index, 1)}
                        >
                          <ArrowDown className="h-3.5 w-3.5" />
                        </Button>
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          onClick={() => removeDraftField(field.uid)}
                          className="text-rose-600 hover:bg-rose-50 hover:text-rose-700"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </Button>
                      </div>
                    </div>

                    <div className="grid gap-2.5 sm:grid-cols-4">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-slate-600">
                          属性 Key（英文）
                        </label>
                        <Input
                          value={field.key}
                          disabled={field.isExistingLocked}
                          onChange={(e) =>
                            updateDraftField(field.uid, {
                              key: e.target.value.replace(/[^a-zA-Z0-9_]/g, ""),
                            })
                          }
                          placeholder="如 pianoType"
                          className="h-8 font-mono text-xs"
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-slate-600">显示名称</label>
                        <Input
                          value={field.label}
                          onChange={(e) => updateDraftField(field.uid, { label: e.target.value })}
                          placeholder="如 钢琴类型"
                          className="h-8 text-xs"
                          required
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-slate-600">字段类型</label>
                        <select
                          value={field.type}
                          disabled={field.isExistingLocked}
                          onChange={(e) =>
                            updateDraftField(field.uid, {
                              type: e.target.value as DraftField["type"],
                            })
                          }
                          className="h-8 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs text-slate-900 disabled:bg-slate-100"
                        >
                          <option value="boolean">布尔开关 (boolean)</option>
                          <option value="select">下拉单选 (select)</option>
                          <option value="number">数值范围 (number)</option>
                        </select>
                      </div>
                      <div className="flex items-end pb-1">
                        <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
                          <input
                            type="checkbox"
                            checked={field.required}
                            onChange={(e) =>
                              updateDraftField(field.uid, { required: e.target.checked })
                            }
                            className="rounded border-slate-300"
                          />
                          资源录入必填
                        </label>
                      </div>
                    </div>

                    {field.type === "boolean" && (
                      <div className="flex items-center gap-3 text-xs text-slate-600">
                        <span>默认值：</span>
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="radio"
                            checked={field.defaultBool}
                            onChange={() => updateDraftField(field.uid, { defaultBool: true })}
                          />
                          是 (true)
                        </label>
                        <label className="inline-flex items-center gap-1">
                          <input
                            type="radio"
                            checked={!field.defaultBool}
                            onChange={() => updateDraftField(field.uid, { defaultBool: false })}
                          />
                          否 (false)
                        </label>
                      </div>
                    )}

                    {field.type === "select" && (
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <div className="space-y-1 sm:col-span-2">
                          <label className="text-[11px] font-medium text-slate-600">
                            下拉选项（用逗号分隔）
                          </label>
                          <Input
                            value={field.optionsText}
                            onChange={(e) =>
                              updateDraftField(field.uid, { optionsText: e.target.value })
                            }
                            placeholder="例如：三角钢琴, 立式钢琴, 电钢琴"
                            className="h-8 text-xs"
                            required
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-600">
                            默认值（须在选项内）
                          </label>
                          <Input
                            value={field.defaultSelect}
                            onChange={(e) =>
                              updateDraftField(field.uid, { defaultSelect: e.target.value })
                            }
                            placeholder="可选"
                            className="h-8 text-xs"
                          />
                        </div>
                      </div>
                    )}

                    {field.type === "number" && (
                      <div className="grid gap-2.5 sm:grid-cols-3">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-600">最小值 min</label>
                          <Input
                            type="number"
                            value={field.minText}
                            onChange={(e) => updateDraftField(field.uid, { minText: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-600">最大值 max</label>
                          <Input
                            type="number"
                            value={field.maxText}
                            onChange={(e) => updateDraftField(field.uid, { maxText: e.target.value })}
                            className="h-8 text-xs"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-slate-600">单位</label>
                          <Input
                            value={field.unit}
                            onChange={(e) => updateDraftField(field.uid, { unit: e.target.value })}
                            placeholder="如 级 / 人 / 米"
                            className="h-8 text-xs"
                          />
                        </div>
                      </div>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>

          {/* 3. 默认业务策略配置 */}
          <Card>
            <CardHeader className="pb-3">
              <CardTitle className="text-sm">3. 场馆默认策略（VenuePolicy）</CardTitle>
              <CardDescription>
                配置时间槽粒度、营业窗口、配额模式、履约暂离与声誉扣分参数。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="grid gap-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">槽位粒度</label>
                  <select
                    value={policy.slotDurationMinutes}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        slotDurationMinutes: Number(e.target.value) as 30 | 60,
                      }))
                    }
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value={30}>30 分钟 / 槽</option>
                    <option value={60}>60 分钟 / 槽</option>
                  </select>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">营业开始时间</label>
                  <Input
                    type="time"
                    value={minuteToTimeStr(policy.openStartMinute)}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        openStartMinute: timeStrToMinute(e.target.value, p.openStartMinute),
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">营业结束时间</label>
                  <Input
                    type="time"
                    value={minuteToTimeStr(policy.openEndMinute)}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        openEndMinute: timeStrToMinute(e.target.value, p.openEndMinute),
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">提前可约天数</label>
                  <Input
                    type="number"
                    min={0}
                    max={30}
                    value={policy.maxAdvanceDays}
                    onChange={(e) =>
                      setPolicy((p) => ({ ...p, maxAdvanceDays: Number(e.target.value) || 0 }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">配额模式</label>
                  <select
                    value={policy.quota.mode}
                    onChange={(e) => {
                      const nextMode = e.target.value as VenuePolicy["quota"]["mode"];
                      setPolicy((p) => ({
                        ...p,
                        quota:
                          nextMode === "WEIGHTED_QUOTA"
                            ? {
                                mode: "WEIGHTED_QUOTA",
                                weeklyPointLimit: p.quota.weeklyPointLimit ?? 10,
                                maxActiveReservations: p.quota.maxActiveReservations,
                                defaultWeight: p.quota.defaultWeight ?? 1,
                              }
                            : {
                                mode: "DURATION_QUOTA",
                                dailyMaxMinutes: p.quota.dailyMaxMinutes ?? 180,
                                maxActiveReservations: p.quota.maxActiveReservations,
                              },
                      }));
                    }}
                    className="h-9 w-full rounded-lg border border-slate-200 bg-white px-2 text-xs"
                  >
                    <option value="WEIGHTED_QUOTA">周权重积分制</option>
                    <option value="DURATION_QUOTA">单日时长上限制</option>
                  </select>
                </div>

                {policy.quota.mode === "WEIGHTED_QUOTA" ? (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-slate-600">每周权重上限</label>
                    <Input
                      type="number"
                      min={1}
                      value={policy.quota.weeklyPointLimit ?? 10}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          quota: { ...p.quota, weeklyPointLimit: Number(e.target.value) || 1 },
                        }))
                      }
                      className="h-9 text-xs"
                    />
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="text-[11px] font-medium text-slate-600">
                      单日时长上限（分钟）
                    </label>
                    <Input
                      type="number"
                      min={30}
                      max={1440}
                      step={30}
                      value={policy.quota.dailyMaxMinutes ?? 180}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          quota: { ...p.quota, dailyMaxMinutes: Number(e.target.value) || 60 },
                        }))
                      }
                      className="h-9 text-xs"
                    />
                  </div>
                )}

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">同时活跃单上限</label>
                  <Input
                    type="number"
                    min={1}
                    max={20}
                    value={policy.quota.maxActiveReservations}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        quota: { ...p.quota, maxActiveReservations: Number(e.target.value) || 1 },
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>

                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">准入最低信用分</label>
                  <Input
                    type="number"
                    min={60}
                    max={100}
                    value={policy.credit.minScoreToBook}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        credit: { ...p.credit, minScoreToBook: Number(e.target.value) || 60 },
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              <div className="grid gap-3 border-t border-slate-100 pt-3 sm:grid-cols-4">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">签到宽限（分钟）</label>
                  <Input
                    type="number"
                    min={1}
                    max={120}
                    value={policy.fulfillment.checkinGraceMinutes}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        fulfillment: {
                          ...p.fulfillment,
                          checkinGraceMinutes: Number(e.target.value) || 15,
                        },
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
                <div className="flex items-end pb-1.5">
                  <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-slate-700">
                    <input
                      type="checkbox"
                      checked={policy.fulfillment.allowTempLeave}
                      onChange={(e) =>
                        setPolicy((p) => ({
                          ...p,
                          fulfillment: {
                            ...p.fulfillment,
                            allowTempLeave: e.target.checked,
                            maxTempLeaveCount: e.target.checked
                              ? Math.max(1, p.fulfillment.maxTempLeaveCount)
                              : 0,
                          },
                        }))
                      }
                    />
                    允许中途暂离
                  </label>
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">暂离上限（分钟）</label>
                  <Input
                    type="number"
                    min={1}
                    max={240}
                    value={policy.fulfillment.tempLeaveMaxMinutes}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        fulfillment: {
                          ...p.fulfillment,
                          tempLeaveMaxMinutes: Number(e.target.value) || 15,
                        },
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-slate-600">爽约扣分</label>
                  <Input
                    type="number"
                    min={0}
                    max={100}
                    value={policy.credit.noShowPenalty}
                    onChange={(e) =>
                      setPolicy((p) => ({
                        ...p,
                        credit: { ...p.credit, noShowPenalty: Number(e.target.value) || 0 },
                      }))
                    }
                    className="h-9 text-xs"
                  />
                </div>
              </div>

              {mode === "create" && initialZones.length > 0 && (
                <div className="rounded-xl border border-indigo-100 bg-indigo-50/70 p-3 text-xs text-indigo-900">
                  <p className="font-semibold">
                    已附带模板初始空间结构：{initialZones.length} 个分区，共{" "}
                    {initialZones.reduce((sum, z) => sum + (z.resources?.length ?? 0), 0)} 项示例资源
                  </p>
                  <p className="mt-1 text-[11px] text-indigo-700">
                    {initialZones.map((z) => `${z.name}(${z.resources?.length ?? 0}项)`).join(" · ")}
                  </p>
                </div>
              )}

              <div className="flex justify-end pt-2">
                <Button type="submit" disabled={isPending}>
                  <Save className="h-4 w-4" />
                  {isPending
                    ? "校验并保存中..."
                    : mode === "create"
                      ? "立即零代码创建场馆场景"
                      : "保存场馆 Schema 与默认策略"}
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* 右侧 4 列：所见即所得实时动态表单预览 */}
        <div className="min-w-0 lg:col-span-4">
          <Card className="sticky top-20 border-blue-200/70">
            <CardHeader className="pb-3">
              <CardTitle className="flex items-center gap-2 text-sm">
                <Eye className="h-4 w-4 text-blue-600" />
                实时动态表单预览
              </CardTitle>
              <CardDescription>
                所见即所得：新建资源表单与首页用户筛选栏将严格按以下 Schema 自动生成。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {previewSchema.length === 0 ? (
                <p className="rounded-lg border border-dashed border-slate-200 bg-slate-50 p-4 text-center text-xs text-slate-400">
                  添加字段后此处将实时渲染预览控件
                </p>
              ) : (
                previewSchema.map((field, idx) => (
                  <div
                    key={`${field.key}-${idx}`}
                    className="space-y-1.5 rounded-lg border border-slate-200 bg-white p-2.5"
                  >
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-medium text-slate-800">
                        {field.label || "未命名字段"}
                        {field.required && <span className="ml-0.5 text-rose-500">*</span>}
                      </span>
                      <Badge variant="outline" className="font-mono text-[10px]">
                        {field.type}
                      </Badge>
                    </div>
                    {field.type === "boolean" && (
                      <div className="flex items-center gap-2 text-xs text-slate-600">
                        <Badge variant={field.defaultValue ? "success" : "secondary"}>
                          默认：{field.defaultValue ? "有 / 开启" : "无 / 关闭"}
                        </Badge>
                      </div>
                    )}
                    {field.type === "select" && (
                      <div className="flex flex-wrap gap-1">
                        {field.options.map((opt) => (
                          <Badge
                            key={opt}
                            variant={field.defaultValue === opt ? "default" : "outline"}
                            className="text-[10px]"
                          >
                            {opt}
                          </Badge>
                        ))}
                      </div>
                    )}
                    {field.type === "number" && (
                      <p className="text-[11px] text-slate-500">
                        数值区间：{field.min ?? "-∞"} ~ {field.max ?? "+∞"}{" "}
                        {field.unit ? `(${field.unit})` : ""}
                      </p>
                    )}
                  </div>
                ))
              )}
            </CardContent>
          </Card>
        </div>
      </form>
    </div>
  );
}
