import type { ComponentProps } from 'react';

import type { FileTreeNode as TreeNode } from '@/shared/types';
import FileTreeNode from '@/modules/file-tree/FileTreeNode';

type FileTreeListProps = Omit<ComponentProps<typeof FileTreeNode>, 'item' | 'level'> & {
  items: TreeNode[];
};

/** Used by FileTree and FileTreeBody for pinned entries and ordinary explorer rows. */
export default function FileTreeList({ items, ...rowProps }: FileTreeListProps) {
  return (
    <div>
      {items.map(item => <FileTreeNode key={item.path} item={item} level={0} {...rowProps} />)}
    </div>
  );
}
