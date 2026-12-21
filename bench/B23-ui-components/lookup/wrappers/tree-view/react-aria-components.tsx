//# source: react-aria-components@1.23.0
//# result: 0/2 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: starts collapsed and expands with the keyboard; moves to parent and collapses with ArrowLeft, selects with Enter and click
import { Collection, Tree, TreeItem, TreeItemContent } from "react-aria-components";
type TreeNode = { id: string; label: string; children?: TreeNode[] };
type Props = { label: string; nodes: TreeNode[]; onSelect?: (id: string) => void };
const item = (n: TreeNode) => (
  <TreeItem id={n.id} textValue={n.label}>
    <TreeItemContent>{n.label}</TreeItemContent>
    {n.children && <Collection items={n.children}>{item}</Collection>}
  </TreeItem>
);
export function TreeView({ label, nodes, onSelect }: Props) {
  return (
    <Tree aria-label={label} items={nodes} selectionMode="single" onSelectionChange={(k) => k !== "all" && k.size && onSelect?.(String([...k][0]))}>{item}</Tree>
  );
}
