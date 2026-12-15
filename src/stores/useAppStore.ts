"use client";

import { create } from "zustand";
import type { AttributeFilterMap, AttributeFilterValue } from "@/lib/contracts";

export const DEFAULT_VENUE_SLUG = "badminton-west";

interface AppState {
  activeVenueSlug: string;
  selectedNodePath: string | null;
  attributeFilters: AttributeFilterMap;
  selectedResourceId: string | null;
  loginDialogOpen: boolean;
  setActiveVenueSlug: (slug: string) => void;
  setSelectedNodePath: (nodePath: string | null) => void;
  setAttributeFilter: (key: string, value: AttributeFilterValue | undefined) => void;
  clearAttributeFilters: () => void;
  clearAllVenueFilters: () => void;
  setSelectedResourceId: (resourceId: string | null) => void;
  setLoginDialogOpen: (open: boolean) => void;
}

export const useAppStore = create<AppState>((set) => ({
  activeVenueSlug: DEFAULT_VENUE_SLUG,
  selectedNodePath: null,
  attributeFilters: {},
  selectedResourceId: null,
  loginDialogOpen: false,
  // 切换场馆时自动重置空间路径、动态筛选条件与已选资源（防残留上一场馆的筛选 key）
  setActiveVenueSlug: (slug) =>
    set({
      activeVenueSlug: slug,
      selectedNodePath: null,
      attributeFilters: {},
      selectedResourceId: null,
    }),
  setSelectedNodePath: (selectedNodePath) =>
    set({
      selectedNodePath,
      selectedResourceId: null,
    }),
  setAttributeFilter: (key, value) =>
    set((state) => {
      const next = { ...state.attributeFilters };
      if (value === undefined) {
        delete next[key];
      } else {
        next[key] = value;
      }
      return { attributeFilters: next, selectedResourceId: null };
    }),
  clearAttributeFilters: () => set({ attributeFilters: {}, selectedResourceId: null }),
  clearAllVenueFilters: () =>
    set({ selectedNodePath: null, attributeFilters: {}, selectedResourceId: null }),
  setSelectedResourceId: (selectedResourceId) => set({ selectedResourceId }),
  setLoginDialogOpen: (loginDialogOpen) => set({ loginDialogOpen }),
}));
