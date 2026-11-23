import type { FormEvent } from 'react';

/**
 * The product search box: in the navigation bar on the site, or at the top
 * of the shop page when that's used on its own. Only reports what's typed and
 * when it's submitted; the shop page does the searching.
 */
export function SearchBox({
  value,
  onChange,
  onSubmit,
  className = 'search',
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  className?: string;
}) {
  function submit(event: FormEvent) {
    event.preventDefault();
    onSubmit();
  }

  return (
    <form className={className} role="search" onSubmit={submit}>
      <svg className="search-icon" viewBox="0 0 24 24" aria-hidden="true">
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        type="search"
        aria-label="Search products"
        placeholder="Search products, categories, brands…"
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <button type="submit">Search</button>
    </form>
  );
}

/**
 * A search box the shop page doesn't own (the navigation bar's): what's typed,
 * and the last submitted search. `seq` goes up with every submit, so the same
 * text submitted twice still counts.
 */
export interface SearchBoxControl {
  value: string;
  onChange: (value: string) => void;
  submitted: { text: string; seq: number };
}
