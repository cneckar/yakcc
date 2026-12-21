// Alternate: every group is always rendered (hidden when collapsed), items are named with aria-labelledby.
import { useRef, useState, type KeyboardEvent } from "react";

type TreeNode = { id: string; label: string; children?: TreeNode[] };

export function TreeView({ label, nodes, onSelect }: { label: string; nodes: TreeNode[]; onSelect?: (id: string) => void }) {
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [sel, setSel] = useState<string>();
  const [cur, setCur] = useState(nodes[0]?.id);
  const root = useRef<HTMLUListElement>(null);
  const parentOf = new Map<string, string>();
  const index = (ns: TreeNode[], p?: string) => ns.forEach((n) => { if (p) parentOf.set(n.id, p); if (n.children) index(n.children, n.id); });
  index(nodes);
  const visibleIds = () => Array.from(root.current!.querySelectorAll<HTMLElement>('[role="treeitem"]')).filter((el) => !el.closest("[hidden]")).map((el) => el.dataset.id!);
  const focus = (id: string) => { setCur(id); root.current!.querySelector<HTMLElement>(`[data-id="${id}"]`)?.focus(); };
  const key = (e: KeyboardEvent, n: TreeNode) => {
    e.stopPropagation();
    const vis = visibleIds();
    const i = vis.indexOf(n.id);
    const isOpen = open.has(n.id);
    const act: Record<string, () => void> = {
      ArrowDown: () => vis[i + 1] && focus(vis[i + 1]),
      ArrowUp: () => vis[i - 1] && focus(vis[i - 1]),
      Home: () => focus(vis[0]),
      End: () => focus(vis[vis.length - 1]),
      ArrowRight: () => { if (n.children && !isOpen) setOpen(new Set(open).add(n.id)); else if (n.children) focus(n.children[0].id); },
      ArrowLeft: () => {
        if (n.children && isOpen) { const s = new Set(open); s.delete(n.id); setOpen(s); }
        else if (parentOf.has(n.id)) focus(parentOf.get(n.id)!);
      },
      Enter: () => { setSel(n.id); onSelect?.(n.id); },
    };
    if (act[e.key]) { e.preventDefault(); act[e.key](); }
  };
  const draw = (ns: TreeNode[]) =>
    ns.map((n) => (
      <li key={n.id} role="treeitem" data-id={n.id} aria-labelledby={`lbl-${n.id}`} aria-expanded={n.children ? open.has(n.id) : undefined}
        aria-selected={sel === n.id} tabIndex={cur === n.id ? 0 : -1} onKeyDown={(e) => key(e, n)}
        onClick={(e) => { e.stopPropagation(); setCur(n.id); setSel(n.id); onSelect?.(n.id); }}>
        <span id={`lbl-${n.id}`}>{n.label}</span>
        {n.children && <ul role="group" hidden={!open.has(n.id)}>{draw(n.children)}</ul>}
      </li>
    ));
  return <ul ref={root} role="tree" aria-label={label}>{draw(nodes)}</ul>;
}
