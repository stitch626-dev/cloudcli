import { useMemo, useState } from 'react';

import { useFileTreeData } from '@/modules/file-tree/hooks/useFileTreeData';
import type { FileTreeNode, Project } from '@/shared/types';

function filterByName(nodes: FileTreeNode[], query: string, ancestors: Set<string>): FileTreeNode[] {
  const result: FileTreeNode[] = [];
  for (const node of nodes) {
    if (node.name.toLowerCase().includes(query)) {
      // A matching folder is a browsing root. Preserve its children and lazy-loading state.
      result.push(node);
    } else if (node.children) {
      const children = filterByName(node.children, query, ancestors);
      if (children.length) {
        ancestors.add(node.path);
        result.push({ ...node, children });
      }
    }
  }
  return result;
}

export function useFileTreeSearch(project: Project | null, browseDirs: Set<string>, showIgnored: boolean, pinDirs: Set<string>) {
  // Each filter has its own manual overrides and never writes to the browsing tree.
  const [searchQuery, setQuery] = useState('');
  const [overrides, setOverrides] = useState(() => new Map<string, boolean>());
  const [autoExpand, setAutoExpand] = useState(true);
  const query = searchQuery.trim().toLowerCase();
  const requestedDirs = useMemo(() => {
    const dirs = new Set([...browseDirs, ...pinDirs]);
    for (const [path, open] of overrides) if (open) dirs.add(path);
    return dirs;
  }, [browseDirs, pinDirs, overrides]);
  const data = useFileTreeData(project, requestedDirs, showIgnored);
  const matches = useMemo(() => {
    const ancestors = new Set<string>();
    const files = query ? filterByName(data.files, query, ancestors) : data.files;
    return { files, ancestors };
  }, [data.files, query]);
  const expandedDirs = useMemo(() => {
    if (!query) return browseDirs;
    const dirs = new Set(autoExpand ? matches.ancestors : []);
    for (const [path, open] of overrides) {
      if (open) dirs.add(path);
      else dirs.delete(path);
    }
    return dirs;
  }, [query, browseDirs, matches, autoExpand, overrides]);

  function setSearchQuery(value: string) {
    if (value.trim().toLowerCase() !== query) {
      setOverrides(new Map());
      setAutoExpand(true);
    }
    setQuery(value);
  }
  function toggleSearchDirectory(path: string) {
    setOverrides(previous => new Map(previous).set(path, !expandedDirs.has(path)));
  }
  function collapseSearch() {
    setOverrides(new Map());
    setAutoExpand(false);
  }
  return { ...data, searchQuery, setSearchQuery, filtering: Boolean(query), filteredFiles: matches.files, expandedDirs, toggleSearchDirectory, collapseSearch };
}
