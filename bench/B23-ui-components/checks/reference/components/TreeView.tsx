import { useEffect, useRef, useState } from "react";

export type TreeNode = { id: string; label: string; children?: TreeNode[] };
export interface TreeViewProps {
  label: string;
  nodes: TreeNode[];
  onSelect?: (id: string) => void;
}

type Visible = { node: TreeNode; parent: string | null };

export function TreeView({ label, nodes, onSelect }: TreeViewProps) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [focused, setFocused] = useState<string | null>(nodes[0]?.id ?? null);
  const refs = useRef(new Map<string, HTMLLIElement>());
  const shouldFocus = useRef(false);

  const visible: Visible[] = [];
  const walk = (list: TreeNode[], parent: string | null) => {
    for (const n of list) {
      visible.push({ node: n, parent });
      if (n.children?.length && expanded.has(n.id)) walk(n.children, n.id);
    }
  };
  walk(nodes, null);

  useEffect(() => {
    if (shouldFocus.current && focused) refs.current.get(focused)?.focus();
    shouldFocus.current = false;
  });

  const moveTo = (id: string) => { shouldFocus.current = true; setFocused(id); };
  const setOpen = (id: string, open: boolean) =>
    setExpanded((s) => { const n = new Set(s); if (open) n.add(id); else n.delete(id); return n; });
  const select = (id: string) => { setSelected(id); onSelect?.(id); };

  const onKeyDown = (e: React.KeyboardEvent, v: Visible) => {
    const i = visible.findIndex((x) => x.node.id === v.node.id);
    const hasKids = !!v.node.children?.length;
    const isOpen = expanded.has(v.node.id);
    let handled = true;
    switch (e.key) {
      case "ArrowDown": if (i < visible.length - 1) moveTo(visible[i + 1].node.id); break;
      case "ArrowUp": if (i > 0) moveTo(visible[i - 1].node.id); break;
      case "Home": moveTo(visible[0].node.id); break;
      case "End": moveTo(visible[visible.length - 1].node.id); break;
      case "ArrowRight":
        if (hasKids && !isOpen) setOpen(v.node.id, true);
        else if (hasKids) moveTo(v.node.children![0].id);
        break;
      case "ArrowLeft":
        if (hasKids && isOpen) setOpen(v.node.id, false);
        else if (v.parent) moveTo(v.parent);
        break;
      case "Enter": select(v.node.id); break;
      default: handled = false;
    }
    if (handled) { e.preventDefault(); e.stopPropagation(); }
  };

  const render = (list: TreeNode[], parent: string | null, level: number) =>
    list.map((n) => {
      const hasKids = !!n.children?.length;
      const isOpen = expanded.has(n.id);
      return (
        <li
          key={n.id}
          ref={(el) => { if (el) refs.current.set(n.id, el); else refs.current.delete(n.id); }}
          role="treeitem"
          aria-level={level}
          aria-expanded={hasKids ? isOpen : undefined}
          aria-selected={selected === n.id}
          tabIndex={focused === n.id ? 0 : -1}
          onKeyDown={(e) => onKeyDown(e, { node: n, parent })}
          onFocus={(e) => { if (e.target === e.currentTarget) setFocused(n.id); }}
          onClick={(e) => { e.stopPropagation(); moveTo(n.id); select(n.id); if (hasKids) setOpen(n.id, !isOpen); }}
        >
          <span>{n.label}</span>
          {hasKids && isOpen && <ul role="group">{render(n.children!, n.id, level + 1)}</ul>}
        </li>
      );
    });

  return (
    <ul role="tree" aria-label={label}>
      {render(nodes, null, 1)}
    </ul>
  );
}
