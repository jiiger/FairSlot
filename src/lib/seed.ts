import bcrypt from "bcryptjs";
import type { Prisma } from "@prisma/client";
import {
  validateAttributeSchema,
  validateResourceAttributes,
} from "@/domain/attribute/attributeSchemaValidator";
import {
  buildMaterializedPath,
  resolveEffectivePolicy,
} from "@/domain/policy/policyResolver";
import {
  getDbClock,
  resetVirtualClock,
  VIRTUAL_CLOCK_OFFSET_KEY,
} from "@/lib/clock";
import {
  buildSpaceLayoutConfigKey,
  SpaceNodeLayoutConfigSchema,
  type AttributeSchemaDef,
  type SpaceNodeLayoutConfig,
  type SpaceNodePolicyOverride,
  type VenuePolicy,
} from "@/lib/contracts";
import { prisma } from "@/lib/prisma";

export const DEMO_DEFAULT_PASSWORD = "password123";

interface SeedUserDef {
  id: string;
  email: string;
  name: string;
  role: "USER" | "ADMIN";
  creditScore: number;
}

interface SeedSpaceNodeDef {
  id: string;
  parentId: string | null;
  slug: string;
  name: string;
  nodeType: string;
  depth: number;
  policyOverride?: SpaceNodePolicyOverride;
  isActive?: boolean;
}

interface SeedResourceDef {
  id: string;
  spaceNodeId: string;
  code: string;
  name: string;
  attributes: Record<string, boolean | string | number>;
  isAvailable?: boolean;
}

interface SeedVenueDef {
  id: string;
  slug: string;
  name: string;
  description: string;
  scenarioType: string;
  defaultPolicy: VenuePolicy;
  attributeSchema: AttributeSchemaDef;
  nodes: SeedSpaceNodeDef[];
  resources: SeedResourceDef[];
}

const DEMO_USERS: SeedUserDef[] = [
  {
    id: "user_demo_a",
    email: "alice@fairslot.dev",
    name: "演示用户 A",
    role: "USER",
    creditScore: 100,
  },
  {
    id: "user_demo_b",
    email: "bob@fairslot.dev",
    name: "演示用户 B",
    role: "USER",
    creditScore: 100,
  },
  {
    id: "user_demo_admin",
    email: "admin@fairslot.dev",
    name: "场馆管理员",
    role: "ADMIN",
    creditScore: 100,
  },
];

const SEED_VENUES: SeedVenueDef[] = [
  // 场景 A：西区羽毛球馆（2 层空间树，WEIGHTED_QUOTA）
  {
    id: "venue_badminton_west",
    slug: "badminton-west",
    name: "西区羽毛球馆",
    description: "高校西区室内羽毛球馆，采用分时权重配额（闲时 1 点 / 黄金档与周末 2 点），引导错峰打球。",
    scenarioType: "BADMINTON",
    defaultPolicy: {
      timezone: "Asia/Shanghai",
      slotDurationMinutes: 60,
      openStartMinute: 480,
      openEndMinute: 1320,
      maxAdvanceDays: 7,
      minPickupRemainingMinutes: 15,
      quota: {
        mode: "WEIGHTED_QUOTA",
        weeklyPointLimit: 10,
        maxActiveReservations: 2,
        defaultWeight: 1,
        weightRules: [
          { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 2 },
          { daysOfWeek: [6, 7], startMinute: 480, endMinute: 1320, weight: 2 },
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
        minScoreToBook: 60,
        completedReward: 2,
        cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
        noShowPenalty: 30,
        tempLeaveTimeoutPenalty: 30,
      },
    },
    attributeSchema: [
      {
        key: "floorType",
        label: "地板材质",
        type: "select",
        required: true,
        options: ["塑胶", "木地板"],
        defaultValue: "塑胶",
      },
      {
        key: "hasAirConditioner",
        label: "室内空调",
        type: "boolean",
        required: true,
        defaultValue: true,
      },
      {
        key: "maxPlayers",
        label: "最大人数",
        type: "number",
        required: true,
        min: 2,
        max: 8,
        unit: "人",
      },
    ],
    nodes: [
      {
        id: "node_bm_root",
        parentId: null,
        slug: "badminton-w",
        name: "西区羽毛球馆",
        nodeType: "VENUE_ROOT",
        depth: 0,
      },
      {
        id: "node_bm_hall_a",
        parentId: "node_bm_root",
        slug: "hall-a",
        name: "A 区塑胶主场",
        nodeType: "HALL",
        depth: 1,
      },
      {
        id: "node_bm_hall_b",
        parentId: "node_bm_root",
        slug: "hall-b",
        name: "B 区专业木地板馆",
        nodeType: "HALL",
        depth: 1,
        policyOverride: {
          quota: {
            defaultWeight: 2,
            weightRules: [
              { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 1080, endMinute: 1320, weight: 3 },
              { daysOfWeek: [6, 7], startMinute: 480, endMinute: 1320, weight: 3 },
            ],
          },
          credit: {
            minScoreToBook: 75,
          },
        },
      },
    ],
    resources: [
      {
        id: "res_bm_a1",
        spaceNodeId: "node_bm_hall_a",
        code: "BM-A1",
        name: "A1 号标准塑胶场",
        attributes: { floorType: "塑胶", hasAirConditioner: true, maxPlayers: 4 },
      },
      {
        id: "res_bm_a2",
        spaceNodeId: "node_bm_hall_a",
        code: "BM-A2",
        name: "A2 号标准塑胶场",
        attributes: { floorType: "塑胶", hasAirConditioner: true, maxPlayers: 4 },
      },
      {
        id: "res_bm_a3",
        spaceNodeId: "node_bm_hall_a",
        code: "BM-A3",
        name: "A3 号团体加宽场",
        attributes: { floorType: "塑胶", hasAirConditioner: true, maxPlayers: 6 },
      },
      {
        id: "res_bm_a4",
        spaceNodeId: "node_bm_hall_a",
        code: "BM-A4",
        name: "A4 号自然通风场",
        attributes: { floorType: "塑胶", hasAirConditioner: false, maxPlayers: 4 },
      },
      {
        id: "res_bm_b1",
        spaceNodeId: "node_bm_hall_b",
        code: "BM-B1",
        name: "B1 号赛事木地板场",
        attributes: { floorType: "木地板", hasAirConditioner: true, maxPlayers: 4 },
      },
      {
        id: "res_bm_b2",
        spaceNodeId: "node_bm_hall_b",
        code: "BM-B2",
        name: "B2 号赛事双打场",
        attributes: { floorType: "木地板", hasAirConditioner: true, maxPlayers: 6 },
      },
    ],
  },

  // 场景 B：中心图书馆（4 层空间树，DURATION_QUOTA + 考研区策略覆盖）
  {
    id: "venue_central_library",
    slug: "central-library",
    name: "中心图书馆",
    description: "多层自习与阅览空间，30 分钟一槽，单日累计时长上限 8 小时，支持限次暂离与静音/考研分级准入。",
    scenarioType: "LIBRARY",
    defaultPolicy: {
      timezone: "Asia/Shanghai",
      slotDurationMinutes: 30,
      openStartMinute: 480,
      openEndMinute: 1320,
      maxAdvanceDays: 7,
      minPickupRemainingMinutes: 15,
      quota: {
        mode: "DURATION_QUOTA",
        dailyMaxMinutes: 480,
        maxActiveReservations: 1,
      },
      fulfillment: {
        checkinEarlyMinutes: 15,
        checkinGraceMinutes: 15,
        allowTempLeave: true,
        tempLeaveMaxMinutes: 30,
        maxTempLeaveCount: 2,
        minRewardFulfillMinutes: 15,
        waitlistHoldMinutes: 10,
        waitlistCutoffMinutes: 30,
      },
      credit: {
        minScoreToBook: 60,
        completedReward: 2,
        cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 10 },
        noShowPenalty: 20,
        tempLeaveTimeoutPenalty: 20,
      },
    },
    attributeSchema: [
      {
        key: "hasPower",
        label: "电源插座",
        type: "boolean",
        required: true,
        defaultValue: true,
      },
      {
        key: "nearWindow",
        label: "靠窗位置",
        type: "boolean",
        required: true,
        defaultValue: false,
      },
      {
        key: "deskType",
        label: "桌面类型",
        type: "select",
        required: true,
        options: ["标准单人", "宽桌静音", "研讨圆桌"],
        defaultValue: "标准单人",
      },
    ],
    nodes: [
      {
        id: "node_lib_root",
        parentId: null,
        slug: "lib",
        name: "中心图书馆",
        nodeType: "BUILDING",
        depth: 0,
      },
      {
        id: "node_lib_2f",
        parentId: "node_lib_root",
        slug: "2f",
        name: "2 楼综合阅览层",
        nodeType: "FLOOR",
        depth: 1,
      },
      {
        id: "node_lib_2f_open",
        parentId: "node_lib_2f",
        slug: "open",
        name: "开放阅览区",
        nodeType: "ZONE",
        depth: 2,
      },
      {
        id: "node_lib_2f_open_row_a",
        parentId: "node_lib_2f_open",
        slug: "row-a",
        name: "A 排南窗自习带",
        nodeType: "ROW",
        depth: 3,
      },
      {
        id: "node_lib_2f_open_row_b",
        parentId: "node_lib_2f_open",
        slug: "row-b",
        name: "B 排协作研讨排",
        nodeType: "ROW",
        depth: 3,
      },
      {
        id: "node_lib_3f",
        parentId: "node_lib_root",
        slug: "3f",
        name: "3 楼深度自习层",
        nodeType: "FLOOR",
        depth: 1,
      },
      {
        id: "node_lib_3f_quiet",
        parentId: "node_lib_3f",
        slug: "quiet",
        name: "静音自习区",
        nodeType: "ZONE",
        depth: 2,
        policyOverride: {
          credit: { minScoreToBook: 70 },
        },
      },
      {
        id: "node_lib_3f_quiet_row_a",
        parentId: "node_lib_3f_quiet",
        slug: "row-a",
        name: "静音 A 排",
        nodeType: "ROW",
        depth: 3,
      },
      {
        id: "node_lib_3f_exam",
        parentId: "node_lib_3f",
        slug: "exam",
        name: "考研冲刺专区",
        nodeType: "ZONE",
        depth: 2,
        policyOverride: {
          fulfillment: {
            allowTempLeave: false,
            maxTempLeaveCount: 0,
          },
          credit: {
            minScoreToBook: 80,
          },
        },
      },
      {
        id: "node_lib_3f_exam_row_a",
        parentId: "node_lib_3f_exam",
        slug: "row-a",
        name: "考研专座 A 排",
        nodeType: "ROW",
        depth: 3,
      },
    ],
    resources: [
      {
        id: "res_lib_2f_a01",
        spaceNodeId: "node_lib_2f_open_row_a",
        code: "LIB-2F-A01",
        name: "2F-A01 靠窗单人座",
        attributes: { hasPower: true, nearWindow: true, deskType: "标准单人" },
      },
      {
        id: "res_lib_2f_a02",
        spaceNodeId: "node_lib_2f_open_row_a",
        code: "LIB-2F-A02",
        name: "2F-A02 靠窗无电座",
        attributes: { hasPower: false, nearWindow: true, deskType: "标准单人" },
      },
      {
        id: "res_lib_2f_a03",
        spaceNodeId: "node_lib_2f_open_row_a",
        code: "LIB-2F-A03",
        name: "2F-A03 内侧插座座",
        attributes: { hasPower: true, nearWindow: false, deskType: "标准单人" },
      },
      {
        id: "res_lib_2f_b01",
        spaceNodeId: "node_lib_2f_open_row_b",
        code: "LIB-2F-B01",
        name: "2F-B01 协作研讨圆桌",
        attributes: { hasPower: true, nearWindow: false, deskType: "研讨圆桌" },
      },
      {
        id: "res_lib_2f_b02",
        spaceNodeId: "node_lib_2f_open_row_b",
        code: "LIB-2F-B02",
        name: "2F-B02 临窗研讨圆桌",
        attributes: { hasPower: true, nearWindow: true, deskType: "研讨圆桌" },
      },
      {
        id: "res_lib_3f_q01",
        spaceNodeId: "node_lib_3f_quiet_row_a",
        code: "LIB-3F-Q01",
        name: "3F-Q01 静音靠窗宽桌",
        attributes: { hasPower: true, nearWindow: true, deskType: "宽桌静音" },
      },
      {
        id: "res_lib_3f_q02",
        spaceNodeId: "node_lib_3f_quiet_row_a",
        code: "LIB-3F-Q02",
        name: "3F-Q02 静音宽桌座",
        attributes: { hasPower: true, nearWindow: false, deskType: "宽桌静音" },
      },
      {
        id: "res_lib_3f_q03",
        spaceNodeId: "node_lib_3f_quiet_row_a",
        code: "LIB-3F-Q03",
        name: "3F-Q03 静音阅览座",
        attributes: { hasPower: false, nearWindow: true, deskType: "标准单人" },
      },
      {
        id: "res_lib_3f_e01",
        spaceNodeId: "node_lib_3f_exam_row_a",
        code: "LIB-3F-E01",
        name: "3F-E01 考研冲刺靠窗座",
        attributes: { hasPower: true, nearWindow: true, deskType: "宽桌静音" },
      },
      {
        id: "res_lib_3f_e02",
        spaceNodeId: "node_lib_3f_exam_row_a",
        code: "LIB-3F-E02",
        name: "3F-E02 考研冲刺专座",
        attributes: { hasPower: true, nearWindow: false, deskType: "宽桌静音" },
      },
    ],
  },

  // 场景 C：南门地下车库（5 层空间树，00:00–24:00，WEIGHTED_QUOTA + 新能源区覆盖）
  {
    id: "venue_south_garage",
    slug: "south-garage",
    name: "南门地下车库",
    description: "5 层立体地下智慧车库，支持全天 00:00–24:00 单日内预约，新能源快充带采用高权重调节与信用准入。",
    scenarioType: "PARKING",
    defaultPolicy: {
      timezone: "Asia/Shanghai",
      slotDurationMinutes: 60,
      openStartMinute: 0,
      openEndMinute: 1440,
      maxAdvanceDays: 7,
      minPickupRemainingMinutes: 15,
      quota: {
        mode: "WEIGHTED_QUOTA",
        weeklyPointLimit: 14,
        maxActiveReservations: 2,
        defaultWeight: 1,
        weightRules: [
          { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 480, endMinute: 1140, weight: 2 },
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
        minScoreToBook: 60,
        completedReward: 2,
        cancelPenalty: { over24h: 0, between2hAnd24h: 5, under2h: 15 },
        noShowPenalty: 25,
        tempLeaveTimeoutPenalty: 25,
      },
    },
    attributeSchema: [
      {
        key: "hasFastCharger",
        label: "快充桩",
        type: "boolean",
        required: true,
        defaultValue: false,
      },
      {
        key: "bayWidth",
        label: "车位宽度",
        type: "select",
        required: true,
        options: ["标准", "宽体"],
        defaultValue: "标准",
      },
      {
        key: "heightLimit",
        label: "限高",
        type: "number",
        required: true,
        min: 1.8,
        max: 3.0,
        unit: "m",
      },
    ],
    nodes: [
      {
        id: "node_pk_root",
        parentId: null,
        slug: "park",
        name: "南门地下车库",
        nodeType: "GARAGE",
        depth: 0,
      },
      {
        id: "node_pk_b1",
        parentId: "node_pk_root",
        slug: "b1",
        name: "B1 层",
        nodeType: "LEVEL",
        depth: 1,
      },
      {
        id: "node_pk_b1_zone_a",
        parentId: "node_pk_b1",
        slug: "zone-a",
        name: "A 区（近南门电梯）",
        nodeType: "ZONE",
        depth: 2,
      },
      {
        id: "node_pk_b1_zone_a_normal",
        parentId: "node_pk_b1_zone_a",
        slug: "normal-lane",
        name: "标准车道",
        nodeType: "LANE",
        depth: 3,
      },
      {
        id: "node_pk_b1_zone_a_normal_g1",
        parentId: "node_pk_b1_zone_a_normal",
        slug: "group-1",
        name: "1 号车位组",
        nodeType: "BAY_GROUP",
        depth: 4,
      },
      {
        id: "node_pk_b2",
        parentId: "node_pk_root",
        slug: "b2",
        name: "B2 层",
        nodeType: "LEVEL",
        depth: 1,
      },
      {
        id: "node_pk_b2_zone_c",
        parentId: "node_pk_b2",
        slug: "zone-c",
        name: "C 区",
        nodeType: "ZONE",
        depth: 2,
      },
      {
        id: "node_pk_b2_zone_c_ev",
        parentId: "node_pk_b2_zone_c",
        slug: "ev-lane",
        name: "新能源快充带",
        nodeType: "LANE",
        depth: 3,
        policyOverride: {
          quota: {
            defaultWeight: 2,
            weightRules: [
              { daysOfWeek: [1, 2, 3, 4, 5], startMinute: 480, endMinute: 1200, weight: 3 },
            ],
          },
          credit: {
            minScoreToBook: 70,
          },
        },
      },
      {
        id: "node_pk_b2_zone_c_ev_g1",
        parentId: "node_pk_b2_zone_c_ev",
        slug: "group-1",
        name: "快充 1 组",
        nodeType: "BAY_GROUP",
        depth: 4,
      },
      {
        id: "node_pk_b2_zone_c_wide",
        parentId: "node_pk_b2_zone_c",
        slug: "wide-lane",
        name: "SUV 宽体通道",
        nodeType: "LANE",
        depth: 3,
      },
      {
        id: "node_pk_b2_zone_c_wide_g2",
        parentId: "node_pk_b2_zone_c_wide",
        slug: "group-2",
        name: "宽体 2 组",
        nodeType: "BAY_GROUP",
        depth: 4,
      },
    ],
    resources: [
      {
        id: "res_pk_b1_a01",
        spaceNodeId: "node_pk_b1_zone_a_normal_g1",
        code: "PK-B1-A01",
        name: "B1-A01 近电梯标准车位",
        attributes: { hasFastCharger: false, bayWidth: "标准", heightLimit: 2.1 },
      },
      {
        id: "res_pk_b1_a02",
        spaceNodeId: "node_pk_b1_zone_a_normal_g1",
        code: "PK-B1-A02",
        name: "B1-A02 标准车位",
        attributes: { hasFastCharger: false, bayWidth: "标准", heightLimit: 2.1 },
      },
      {
        id: "res_pk_b1_a03",
        spaceNodeId: "node_pk_b1_zone_a_normal_g1",
        code: "PK-B1-A03",
        name: "B1-A03 宽体无障碍车位",
        attributes: { hasFastCharger: false, bayWidth: "宽体", heightLimit: 2.3 },
      },
      {
        id: "res_pk_b2_ev01",
        spaceNodeId: "node_pk_b2_zone_c_ev_g1",
        code: "PK-B2-EV01",
        name: "B2-C-EV01 直流快充车位",
        attributes: { hasFastCharger: true, bayWidth: "标准", heightLimit: 2.2 },
      },
      {
        id: "res_pk_b2_ev02",
        spaceNodeId: "node_pk_b2_zone_c_ev_g1",
        code: "PK-B2-EV02",
        name: "B2-C-EV02 宽体快充车位",
        attributes: { hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.4 },
      },
      {
        id: "res_pk_b2_ev03",
        spaceNodeId: "node_pk_b2_zone_c_ev_g1",
        code: "PK-B2-EV03",
        name: "B2-C-EV03 超充加高车位",
        attributes: { hasFastCharger: true, bayWidth: "宽体", heightLimit: 2.6 },
      },
      {
        id: "res_pk_b2_w01",
        spaceNodeId: "node_pk_b2_zone_c_wide_g2",
        code: "PK-B2-W01",
        name: "B2-C-W01 SUV 宽体车位",
        attributes: { hasFastCharger: false, bayWidth: "宽体", heightLimit: 2.5 },
      },
      {
        id: "res_pk_b2_w02",
        spaceNodeId: "node_pk_b2_zone_c_wide_g2",
        code: "PK-B2-W02",
        name: "B2-C-W02 商务车加高车位",
        attributes: { hasFastCharger: false, bayWidth: "宽体", heightLimit: 2.8 },
      },
    ],
  },
];

const SEED_FLOOR_LAYOUTS: Array<{ spaceNodeId: string; layout: SpaceNodeLayoutConfig }> = [
  // 西区羽毛球馆 A 区（4×6）
  {
    spaceNodeId: "node_bm_hall_a",
    layout: {
      rows: 4,
      cols: 6,
      landmarks: [
        { id: "bm-a-ent", row: 3, col: 0, type: "ENTRANCE", label: "主入口" },
        { id: "bm-a-desk", row: 3, col: 1, type: "DESK", label: "前台核销" },
        { id: "bm-a-win1", row: 0, col: 1, type: "WINDOW", label: "北侧采光窗" },
        { id: "bm-a-win2", row: 0, col: 4, type: "WINDOW", label: "北侧采光窗" },
        { id: "bm-a-rest", row: 3, col: 5, type: "RESTROOM", label: "更衣/饮水" },
      ],
      placements: [
        { resourceId: "res_bm_a1", row: 1, col: 1 },
        { resourceId: "res_bm_a2", row: 1, col: 2 },
        { resourceId: "res_bm_a3", row: 1, col: 3 },
        { resourceId: "res_bm_a4", row: 1, col: 4 },
      ],
    },
  },
  // 西区羽毛球馆 B 区（4×5）
  {
    spaceNodeId: "node_bm_hall_b",
    layout: {
      rows: 4,
      cols: 5,
      landmarks: [
        { id: "bm-b-ent", row: 3, col: 0, type: "ENTRANCE", label: "B区入口" },
        { id: "bm-b-win", row: 0, col: 2, type: "WINDOW", label: "专业照明顶窗" },
        { id: "bm-b-label", row: 3, col: 4, type: "LABEL", label: "木地板专属区" },
      ],
      placements: [
        { resourceId: "res_bm_b1", row: 1, col: 1 },
        { resourceId: "res_bm_b2", row: 1, col: 3 },
      ],
    },
  },
  // 主图书馆 2F 综合阅览区（5×6）
  {
    spaceNodeId: "node_lib_2f",
    layout: {
      rows: 5,
      cols: 6,
      landmarks: [
        { id: "lib-2f-ent", row: 4, col: 0, type: "ENTRANCE", label: "2F扶梯口" },
        { id: "lib-2f-elev", row: 4, col: 1, type: "ELEVATOR", label: "客梯" },
        { id: "lib-2f-win1", row: 0, col: 1, type: "WINDOW", label: "南向落地窗" },
        { id: "lib-2f-win2", row: 0, col: 3, type: "WINDOW", label: "南向落地窗" },
        { id: "lib-2f-pillar", row: 2, col: 3, type: "PILLAR", label: "立柱" },
        { id: "lib-2f-desk", row: 4, col: 5, type: "DESK", label: "借阅台" },
      ],
      placements: [
        { resourceId: "res_lib_2f_a01", row: 1, col: 1 },
        { resourceId: "res_lib_2f_a02", row: 1, col: 2 },
        { resourceId: "res_lib_2f_a03", row: 1, col: 3 },
        { resourceId: "res_lib_2f_b01", row: 3, col: 1 },
        { resourceId: "res_lib_2f_b02", row: 3, col: 2 },
      ],
    },
  },
  // 主图书馆 3F 静音与考研专区（5×6）
  {
    spaceNodeId: "node_lib_3f",
    layout: {
      rows: 5,
      cols: 6,
      landmarks: [
        { id: "lib-3f-elev", row: 4, col: 0, type: "ELEVATOR", label: "3F电梯" },
        { id: "lib-3f-win1", row: 0, col: 1, type: "WINDOW", label: "静音窗景" },
        { id: "lib-3f-win2", row: 0, col: 4, type: "WINDOW", label: "考研窗景" },
        { id: "lib-3f-aisle", row: 2, col: 3, type: "AISLE", label: "分区隔断" },
        { id: "lib-3f-label", row: 4, col: 4, type: "LABEL", label: "考研≥80分" },
      ],
      placements: [
        { resourceId: "res_lib_3f_q01", row: 1, col: 1 },
        { resourceId: "res_lib_3f_q02", row: 1, col: 2 },
        { resourceId: "res_lib_3f_q03", row: 3, col: 1 },
        { resourceId: "res_lib_3f_e01", row: 1, col: 4 },
        { resourceId: "res_lib_3f_e02", row: 1, col: 5 },
      ],
    },
  },
  // 地下车库 B2 新能源与宽体车位区（5×6）
  {
    spaceNodeId: "node_pk_b2",
    layout: {
      rows: 5,
      cols: 6,
      landmarks: [
        { id: "pk-b2-ent", row: 2, col: 0, type: "ENTRANCE", label: "B2坡道口" },
        { id: "pk-b2-aisle1", row: 2, col: 1, type: "AISLE", label: "行车道" },
        { id: "pk-b2-aisle2", row: 2, col: 2, type: "AISLE", label: "行车道" },
        { id: "pk-b2-aisle3", row: 2, col: 3, type: "AISLE", label: "行车道" },
        { id: "pk-b2-elev", row: 4, col: 5, type: "ELEVATOR", label: "直达电梯厅" },
      ],
      placements: [
        { resourceId: "res_pk_b2_ev01", row: 1, col: 1 },
        { resourceId: "res_pk_b2_ev02", row: 1, col: 2 },
        { resourceId: "res_pk_b2_ev03", row: 1, col: 3 },
        { resourceId: "res_pk_b2_w01", row: 3, col: 1 },
        { resourceId: "res_pk_b2_w02", row: 3, col: 2 },
      ],
    },
  },
  // 地下车库 B1 A 区常规车位（4×5）
  {
    spaceNodeId: "node_pk_b1",
    layout: {
      rows: 4,
      cols: 5,
      landmarks: [
        { id: "pk-b1-ent", row: 2, col: 0, type: "ENTRANCE", label: "B1主入口" },
        { id: "pk-b1-elev", row: 0, col: 4, type: "ELEVATOR", label: "近电梯口" },
      ],
      placements: [
        { resourceId: "res_pk_b1_a01", row: 1, col: 3 },
        { resourceId: "res_pk_b1_a02", row: 1, col: 2 },
        { resourceId: "res_pk_b1_a03", row: 1, col: 1 },
      ],
    },
  },
];

export const SEED_USER_IDS = DEMO_USERS.map((u) => u.id);
export const SEED_VENUE_IDS = SEED_VENUES.map((v) => v.id);
export const SEED_SPACE_NODE_IDS = SEED_VENUES.flatMap((v) => v.nodes.map((n) => n.id));
export const SEED_RESOURCE_IDS = SEED_VENUES.flatMap((v) => v.resources.map((r) => r.id));
export const SEED_LAYOUT_KEYS = SEED_FLOOR_LAYOUTS.map((item) =>
  buildSpaceLayoutConfigKey(item.spaceNodeId),
);

export interface SeedDatabaseOptions {
  /** 是否同时将虚拟时钟偏移归零（Day 6 一键重置演示数据时开启） */
  resetClock?: boolean;
  /** 是否将预设演示用户的信用分恢复为 100 并解除封禁（Day 6 一键重置演示数据时开启） */
  resetDemoUsers?: boolean;
  /** 显式注入操作时间（未传时从 DbClock 获取，避免直接依赖宿主机 Date） */
  now?: Date;
}

export async function seedDatabase(options?: SeedDatabaseOptions) {
  const passwordHash = bcrypt.hashSync(DEMO_DEFAULT_PASSWORD, 10);
  const now = options?.now ?? (await getDbClock()).now();

  // 1. 幂等写入 3 个固定主键演示账号
  for (const user of DEMO_USERS) {
    await prisma.user.upsert({
      where: { id: user.id },
      update: {
        email: user.email,
        name: user.name,
        role: user.role,
        passwordHash,
        ...(options?.resetDemoUsers
          ? { creditScore: user.creditScore, bannedUntil: null }
          : {}),
      },
      create: {
        id: user.id,
        email: user.email,
        name: user.name,
        role: user.role,
        passwordHash,
        creditScore: user.creditScore,
        bannedUntil: null,
        createdAt: now,
      },
    });
  }

  // 2. 幂等写入 3 大预设场馆、无限层级空间树与资源（写前用领域校验器自检）
  for (const venue of SEED_VENUES) {
    const validatedSchema = validateAttributeSchema(venue.attributeSchema);
    const validatedDefaultPolicy = resolveEffectivePolicy(venue.defaultPolicy, []);

    await prisma.venue.upsert({
      where: { id: venue.id },
      update: {
        slug: venue.slug,
        name: venue.name,
        description: venue.description,
        scenarioType: venue.scenarioType,
        attributeSchema: validatedSchema as unknown as Prisma.InputJsonValue,
        defaultPolicy: validatedDefaultPolicy as unknown as Prisma.InputJsonValue,
        isActive: true,
      },
      create: {
        id: venue.id,
        slug: venue.slug,
        name: venue.name,
        description: venue.description,
        scenarioType: venue.scenarioType,
        attributeSchema: validatedSchema as unknown as Prisma.InputJsonValue,
        defaultPolicy: validatedDefaultPolicy as unknown as Prisma.InputJsonValue,
        isActive: true,
        createdAt: now,
      },
    });

    const pathByNodeId = new Map<string, string>();
    const overrideChainByNodeId = new Map<string, Array<SpaceNodePolicyOverride | undefined>>();

    for (const node of venue.nodes) {
      const parentPath = node.parentId ? (pathByNodeId.get(node.parentId) ?? null) : null;
      if (node.parentId && !parentPath) {
        throw new Error(`种子数据节点顺序错误：找不到父节点 ${node.parentId}`);
      }
      const materializedPath = buildMaterializedPath(parentPath, node.slug);
      pathByNodeId.set(node.id, materializedPath);

      const parentOverrides = node.parentId
        ? (overrideChainByNodeId.get(node.parentId) ?? [])
        : [];
      const currentChain = [...parentOverrides, node.policyOverride];
      overrideChainByNodeId.set(node.id, currentChain);

      // 自检节点策略覆盖符合白名单与信用只紧不松规则
      resolveEffectivePolicy(validatedDefaultPolicy, currentChain);

      const policyOverrideJson: Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput | undefined =
        node.policyOverride === undefined
          ? undefined
          : (node.policyOverride as unknown as Prisma.InputJsonValue);

      await prisma.spaceNode.upsert({
        where: { id: node.id },
        update: {
          venueId: venue.id,
          parentId: node.parentId,
          slug: node.slug,
          name: node.name,
          nodeType: node.nodeType,
          path: materializedPath,
          depth: node.depth,
          policyOverride: policyOverrideJson,
          isActive: node.isActive ?? true,
        },
        create: {
          id: node.id,
          venueId: venue.id,
          parentId: node.parentId,
          slug: node.slug,
          name: node.name,
          nodeType: node.nodeType,
          path: materializedPath,
          depth: node.depth,
          policyOverride: policyOverrideJson,
          isActive: node.isActive ?? true,
          createdAt: now,
        },
      });
    }

    for (const resource of venue.resources) {
      const normalizedAttrs = validateResourceAttributes(validatedSchema, resource.attributes);
      await prisma.resource.upsert({
        where: { id: resource.id },
        update: {
          venueId: venue.id,
          spaceNodeId: resource.spaceNodeId,
          code: resource.code,
          name: resource.name,
          attributes: normalizedAttrs as unknown as Prisma.InputJsonValue,
          isAvailable: resource.isAvailable ?? true,
        },
        create: {
          id: resource.id,
          venueId: venue.id,
          spaceNodeId: resource.spaceNodeId,
          code: resource.code,
          name: resource.name,
          attributes: normalizedAttrs as unknown as Prisma.InputJsonValue,
          isAvailable: resource.isAvailable ?? true,
          createdAt: now,
        },
      });
    }
  }

  // 2.5 幂等写入三大预设场馆的开箱即用轻量网格平面图布局
  for (const preset of SEED_FLOOR_LAYOUTS) {
    const validatedLayout = SpaceNodeLayoutConfigSchema.parse(preset.layout);
    await prisma.systemConfig.upsert({
      where: { key: buildSpaceLayoutConfigKey(preset.spaceNodeId) },
      update: {
        value: JSON.stringify(validatedLayout),
        updatedAt: now,
      },
      create: {
        key: buildSpaceLayoutConfigKey(preset.spaceNodeId),
        value: JSON.stringify(validatedLayout),
        updatedAt: now,
      },
    });
  }

  // 3. 初始化（或重置）虚拟时钟偏移量配置
  if (options?.resetClock) {
    await resetVirtualClock();
  } else {
    await prisma.systemConfig.upsert({
      where: { key: VIRTUAL_CLOCK_OFFSET_KEY },
      update: {},
      create: { key: VIRTUAL_CLOCK_OFFSET_KEY, value: "0", updatedAt: now },
    });
  }

  return {
    users: DEMO_USERS.length,
    venues: SEED_VENUES.length,
    spaceNodes: SEED_VENUES.reduce((sum, v) => sum + v.nodes.length, 0),
    resources: SEED_VENUES.reduce((sum, v) => sum + v.resources.length, 0),
  };
}
