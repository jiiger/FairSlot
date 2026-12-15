"use client";

import {
  Ban,
  ChevronDown,
  ChevronRight,
  FolderTree,
  Layers,
  ShieldAlert,
  Sparkles,
} from "lucide-react";
import { useMemo, useState } from "react";
import { Badge } from "@/components/ui/badge";
import type { SpaceTreeNodeDto } from "@/lib/contracts";
import { cn } from "@/lib/utils";

interface SpaceTreeNavProps {
  tree: SpaceTreeNodeDto[];
  selectedNodePath: string | null;
  onSelectNodePath: (path: string | null) => void;
  isLoading?: boolean;
}

function findNodeBreadcrumb(
  nodes: SpaceTreeNodeDto[],
  targetPath: string | null,
): Array<{ name: string; path: string }> {
  if (!targetPath) return [];
  for (const node of nodes) {
    if (node.path === targetPath) {
      return [{ name: node.name, path: node.path }];
    }
    if (targetPath.startsWith(node.path)) {
      const childTrail = findNodeBreadcrumb(node.children, targetPath);
      if (childTrail.length > 0) {
        return [{ name: node.name, path: node.path }, ...childTrail];
      }
    }
  }
  return [];
}

function collectDefaultExpandedPaths(nodes: SpaceTreeNodeDto[]): Record<string, boolean> {
  const expanded: Record<string, boolean> = {};
  const walk = (list: SpaceTreeNodeDto[]) => {
    for (const node of list) {
      if (node.children.length > 0 && node.depth <= 2) {
        expanded[node.path] = true;
      }
      walk(node.children);
    }
  };
  walk(nodes);
  return expanded;
}

function getOverrideTags(node: SpaceTreeNodeDto): string[] {
  if (!node.hasPolicyOverride || !node.policyOverride) return [];
  const tags: string[] = [];
  if (node.policyOverride.credit?.minScoreToBook !== undefined) {
    tags.push(`信用≥${node.policyOverride.credit.minScoreToBook}`);
  }
  if (node.policyOverride.fulfillment?.allowTempLeave === false) {
    tags.push("禁暂离");
  }
  if (
    node.policyOverride.quota?.defaultWeight !== undefined ||
    node.policyOverride.quota?.weightRules !== undefined
  ) {
    tags.push("自定义权重");
  }
  return tags;
}

interface TreeNodeRowProps {
  node: SpaceTreeNodeDto;
  selectedNodePath: string | null;
  expandedMap: Record<string, boolean>;
  onToggleExpand: (path: string) => void;
  onSelectNodePath: (path: string) => void;
}

function TreeNodeRow({
  node,
  selectedNodePath,
  expandedMap,
  onToggleExpand,
  onSelectNodePath,
}: TreeNodeRowProps) {
  const hasChildren = node.children.length > 0;
  const isExpanded = expandedMap[node.path] ?? node.depth <= 2;
  const isSelected = selectedNodePath === node.path;
  const overrideTags = getOverrideTags(node);

  return (
    <li>
      <div
        className={cn(
          "group flex items-center gap-1 rounded-lg px-2 py-1.5 text-sm transition-colors",
          isSelected
            ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200"
            : "text-slate-700 hover:bg-slate-100",
          !node.isEffectiveActive && "opacity-60",
        )}
        style={{ paddingLeft: `${node.depth * 14 + 8}px` }}
      >
        {hasChildren ? (
          <button
            type="button"
            aria-label={isExpanded ? `收起 ${node.name}` : `展开 ${node.name}`}
            onClick={() => onToggleExpand(node.path)}
            className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
          >
            {isExpanded ? (
              <ChevronDown className="h-3.5 w-3.5" />
            ) : (
              <ChevronRight className="h-3.5 w-3.5" />
            )}
          </button>
        ) : (
          <span className="inline-block h-5 w-5 shrink-0" />
        )}

        <button
          type="button"
          onClick={() => onSelectNodePath(node.path)}
          className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 text-left"
        >
          <span className="truncate font-medium">{node.name}</span>
          <span className="flex shrink-0 items-center gap-1">
            {!node.isEffectiveActive && (
              <Badge variant="danger" className="px-1.5 py-0 text-[10px]">
                <Ban className="h-2.5 w-2.5" />
                停用
              </Badge>
            )}
            {overrideTags.map((tag) => (
              <Badge key={tag} variant="warning" className="px-1.5 py-0 text-[10px]">
                <Sparkles className="h-2.5 w-2.5" />
                {tag}
              </Badge>
            ))}
            <span className="rounded-full bg-slate-100 px-1.5 py-0.5 text-[11px] font-medium text-slate-500">
              {node.totalResourceCount}
            </span>
          </span>
        </button>
      </div>

      {hasChildren && isExpanded && (
        <ul className="mt-0.5 space-y-0.5">
          {node.children.map((child) => (
            <TreeNodeRow
              key={child.id}
              node={child}
              selectedNodePath={selectedNodePath}
              expandedMap={expandedMap}
              onToggleExpand={onToggleExpand}
              onSelectNodePath={onSelectNodePath}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

export function SpaceTreeNav({
  tree,
  selectedNodePath,
  onSelectNodePath,
  isLoading,
}: SpaceTreeNavProps) {
  const defaultExpanded = useMemo(() => collectDefaultExpandedPaths(tree), [tree]);
  const [userExpandedOverrides, setUserExpandedOverrides] = useState<Record<string, boolean>>({});

  const expandedMap = useMemo(
    () => ({ ...defaultExpanded, ...userExpandedOverrides }),
    [defaultExpanded, userExpandedOverrides],
  );

  const breadcrumb = useMemo(
    () => findNodeBreadcrumb(tree, selectedNodePath),
    [tree, selectedNodePath],
  );

  const totalResources = useMemo(
    () => tree.reduce((sum, root) => sum + root.totalResourceCount, 0),
    [tree],
  );

  const handleToggleExpand = (path: string) => {
    setUserExpandedOverrides((prev) => ({
      ...prev,
      [path]: !(prev[path] ?? defaultExpanded[path] ?? false),
    }));
  };

  if (isLoading) {
    return (
      <div className="space-y-2">
        <div className="h-8 animate-pulse rounded-lg bg-slate-100" />
        <div className="h-7 w-5/6 animate-pulse rounded-lg bg-slate-100" />
        <div className="h-7 w-4/6 animate-pulse rounded-lg bg-slate-100" />
        <div className="h-7 w-5/6 animate-pulse rounded-lg bg-slate-100" />
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* 空间面包屑导航 */}
      <div className="flex flex-wrap items-center gap-1 rounded-lg border border-slate-200/80 bg-slate-50 px-2.5 py-1.5 text-xs">
        <button
          type="button"
          onClick={() => onSelectNodePath(null)}
          className={cn(
            "cursor-pointer font-medium transition-colors",
            selectedNodePath === null
              ? "text-blue-700"
              : "text-slate-600 hover:text-slate-900",
          )}
        >
          全部区域
        </button>
        {breadcrumb.map((item, idx) => (
          <span key={item.path} className="inline-flex items-center gap-1">
            <ChevronRight className="h-3 w-3 text-slate-400" />
            <button
              type="button"
              onClick={() => onSelectNodePath(item.path)}
              className={cn(
                "cursor-pointer font-medium transition-colors",
                idx === breadcrumb.length - 1
                  ? "text-blue-700"
                  : "text-slate-600 hover:text-slate-900",
              )}
            >
              {item.name}
            </button>
          </span>
        ))}
      </div>

      {/* 全部资源快捷入口 */}
      <button
        type="button"
        onClick={() => onSelectNodePath(null)}
        className={cn(
          "flex w-full cursor-pointer items-center justify-between rounded-lg px-2.5 py-2 text-sm font-medium transition-colors",
          selectedNodePath === null
            ? "bg-blue-50 text-blue-700 ring-1 ring-blue-200"
            : "text-slate-700 hover:bg-slate-100",
        )}
      >
        <span className="inline-flex items-center gap-2">
          <Layers className="h-4 w-4" />
          全部空间资源
        </span>
        <span className="rounded-full bg-white px-2 py-0.5 text-xs text-slate-600 shadow-2xs">
          {totalResources}
        </span>
      </button>

      {/* 无限层级递归空间树 */}
      {tree.length === 0 ? (
        <div className="rounded-lg border border-dashed border-slate-200 p-4 text-center text-xs text-slate-500">
          <FolderTree className="mx-auto mb-1.5 h-4 w-4 text-slate-400" />
          该场馆暂未配置空间层级节点
        </div>
      ) : (
        <ul className="space-y-0.5" aria-label="场馆无限层级空间树">
          {tree.map((root) => (
            <TreeNodeRow
              key={root.id}
              node={root}
              selectedNodePath={selectedNodePath}
              expandedMap={expandedMap}
              onToggleExpand={handleToggleExpand}
              onSelectNodePath={(path) => onSelectNodePath(path)}
            />
          ))}
        </ul>
      )}

      <div className="flex items-start gap-1.5 rounded-lg bg-slate-50 p-2.5 text-[11px] leading-relaxed text-slate-500">
        <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-500" />
        <span>
          标注徽章的区域存在节点级策略覆盖（如更高信用门槛、禁止暂离或调整高峰权重），点击任一父层可检索其全部子孙资源。
        </span>
      </div>
    </div>
  );
}
