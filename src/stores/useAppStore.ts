"use client";

import { create } from "zustand";

export interface PresetVenueOption {
  slug: string;
  name: string;
  scenarioLabel: string;
  quotaBadge: string;
}

/** Day 1 预设三类异构场景选项（Day 2 接入 Neon 场馆接口后自动同步真实场馆列表） */
export const PRESET_VENUE_OPTIONS: readonly PresetVenueOption[] = [
  {
    slug: "badminton-hall",
    name: "综合羽毛球馆",
    scenarioLabel: "分时权重配额",
    quotaBadge: "60m/槽 · 周权重积分",
  },
  {
    slug: "central-library",
    name: "中心多层图书馆",
    scenarioLabel: "无限层级空间树",
    quotaBadge: "30m/槽 · 日时长上限",
  },
  {
    slug: "ev-garage",
    name: "地下新能源充电车库",
    scenarioLabel: "动态属性筛选",
    quotaBadge: "30m/槽 · 快充/功率",
  },
] as const;

interface AppState {
  activeVenueSlug: string;
  loginDialogOpen: boolean;
  setActiveVenueSlug: (slug: string) => void;
  setLoginDialogOpen: (open: boolean) => void;
}

export const useAppStore = create<AppState>((set) => ({
  activeVenueSlug: PRESET_VENUE_OPTIONS[0].slug,
  loginDialogOpen: false,
  setActiveVenueSlug: (slug) => set({ activeVenueSlug: slug }),
  setLoginDialogOpen: (open) => set({ loginDialogOpen: open }),
}));
