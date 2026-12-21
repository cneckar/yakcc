//# source: radix-ui@1.9.1
//# source: lucide-react@0.474.0
//# source: cn@0.2.4
//# source: class-variance-authority@0.7.1
//# file: ../_shadcn-registry/button.tsx => src/components/ui/button.tsx
//# file: ../_shadcn-registry/pagination.local-import.tsx => src/components/ui/pagination.tsx
//# extra-lines: 1  (the pagination copy changes its "@/registry/new-york-v4/ui/button" import to "./button")
//# result: 0/3 passed, 14 wrapper lines (run with run-wrapper.mjs, 12-21); failing: renders a labelled nav with a button per page and marks the current one; calls onPageChange from page, previous and next buttons; disables previous on the first page and next on the last
import { Pagination as Nav, PaginationContent, PaginationItem, PaginationLink, PaginationNext, PaginationPrevious } from "./ui/pagination";
type Props = { page: number; pageCount: number; onPageChange: (page: number) => void };
export function Pagination({ page, pageCount, onPageChange }: Props) {
  return (
    <Nav aria-label="Pagination"><PaginationContent>
      <PaginationItem><PaginationPrevious aria-label="Previous page" onClick={() => onPageChange(page - 1)} /></PaginationItem>
      {Array.from({ length: pageCount }, (_, i) => (
        <PaginationItem key={i}><PaginationLink isActive={i + 1 === page} aria-label={`Page ${i + 1}`} onClick={() => onPageChange(i + 1)}>{i + 1}</PaginationLink></PaginationItem>
      ))}
      <PaginationItem><PaginationNext aria-label="Next page" onClick={() => onPageChange(page + 1)} /></PaginationItem>
    </PaginationContent></Nav>
  );
}
