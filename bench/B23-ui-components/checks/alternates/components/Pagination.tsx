// Alternate: page buttons named by aria-label, Previous/Next named via aria-label on icon buttons.
export function Pagination({ page, pageCount, onPageChange }: { page: number; pageCount: number; onPageChange: (p: number) => void }) {
  return (
    <nav aria-label="Pagination">
      <button aria-label="Previous page" disabled={page === 1} onClick={() => onPageChange(page - 1)}>«</button>
      {Array.from({ length: pageCount }, (_, i) => (
        <button key={i} aria-label={`Page ${i + 1}`} aria-current={page === i + 1 ? "page" : undefined} onClick={() => onPageChange(i + 1)}>{i + 1}</button>
      ))}
      <button aria-label="Next page" disabled={page === pageCount} onClick={() => onPageChange(page + 1)}>»</button>
    </nav>
  );
}
