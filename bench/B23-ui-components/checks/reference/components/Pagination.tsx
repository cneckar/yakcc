export interface PaginationProps {
  page: number;
  pageCount: number;
  onPageChange: (page: number) => void;
}

export function Pagination({ page, pageCount, onPageChange }: PaginationProps) {
  const pages = Array.from({ length: pageCount }, (_, i) => i + 1);
  return (
    <nav aria-label="Pagination">
      <ul>
        <li>
          <button type="button" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous page</button>
        </li>
        {pages.map((n) => (
          <li key={n}>
            <button type="button" aria-label={`Page ${n}`} aria-current={n === page ? "page" : undefined} onClick={() => onPageChange(n)}>
              {n}
            </button>
          </li>
        ))}
        <li>
          <button type="button" disabled={page >= pageCount} onClick={() => onPageChange(page + 1)}>Next page</button>
        </li>
      </ul>
    </nav>
  );
}
