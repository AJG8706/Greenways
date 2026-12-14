"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

export type PropertyOption = { value: string; label: string };

export type FilterLabels = {
  range: string;
  rangeAll: string;
  range7: string;
  range30: string;
  range90: string;
  property: string;
  allProperties: string;
  kind: string;
  kindAll: string;
  kindProspect: string;
  kindPublic: string;
  lang: string;
  langAll: string;
};

/**
 * Filter bar for the portfolio Analytics page. Selections live in the URL
 * (?range=30&property=…&kind=prospect&lang=es) so a filtered report is
 * shareable and the back button works; the server page re-queries on each
 * change.
 */
export function AnalyticsFilters({
  properties,
  labels,
}: {
  properties: PropertyOption[];
  labels: FilterLabels;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  function set(key: string, value: string) {
    const next = new URLSearchParams(params.toString());
    if (value) next.set(key, value);
    else next.delete(key);
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname);
  }
  const sel = (key: string) => params.get(key) ?? "";

  return (
    <div
      className="row"
      style={{ gap: "var(--gw-s-3)", flexWrap: "wrap", alignItems: "flex-end" }}
      data-testid="analytics-filters"
    >
      <label className="stack" style={{ gap: 4 }}>
        <span className="t-label">{labels.range}</span>
        <select
          className="input"
          value={sel("range")}
          onChange={(e) => set("range", e.target.value)}
          data-testid="filter-range"
        >
          <option value="">{labels.rangeAll}</option>
          <option value="7">{labels.range7}</option>
          <option value="30">{labels.range30}</option>
          <option value="90">{labels.range90}</option>
        </select>
      </label>
      <label className="stack" style={{ gap: 4 }}>
        <span className="t-label">{labels.property}</span>
        <select
          className="input"
          value={sel("property")}
          onChange={(e) => set("property", e.target.value)}
          data-testid="filter-property"
        >
          <option value="">{labels.allProperties}</option>
          {properties.map((p) => (
            <option key={p.value} value={p.value}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className="stack" style={{ gap: 4 }}>
        <span className="t-label">{labels.kind}</span>
        <select
          className="input"
          value={sel("kind")}
          onChange={(e) => set("kind", e.target.value)}
          data-testid="filter-kind"
        >
          <option value="">{labels.kindAll}</option>
          <option value="prospect">{labels.kindProspect}</option>
          <option value="public">{labels.kindPublic}</option>
        </select>
      </label>
      <label className="stack" style={{ gap: 4 }}>
        <span className="t-label">{labels.lang}</span>
        <select
          className="input"
          value={sel("lang")}
          onChange={(e) => set("lang", e.target.value)}
          data-testid="filter-lang"
        >
          <option value="">{labels.langAll}</option>
          <option value="en">EN</option>
          <option value="es">ES</option>
        </select>
      </label>
    </div>
  );
}
