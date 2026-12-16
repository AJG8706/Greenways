"use client";

import { useMemo, useState } from "react";

/**
 * Sortable leads table shared by the portfolio Analytics page (with a
 * property column and an include-archived toggle) and the per-property
 * Analytics tab. Click a header to sort; archived properties' leads are
 * excluded by default on the portfolio view.
 */

export type LeadRowData = {
  id: string;
  createdAt: string;
  name: string | null;
  phone: string | null;
  propertyName: string | null;
  propertyHref: string | null;
  archived: boolean;
  locale: string;
  source: string;
};

export type LeadsLabels = {
  date: string;
  name: string;
  phone: string;
  property: string;
  lang: string;
  source: string;
  includeArchived: string;
};

type Dir = "asc" | "desc";
type Sort = { key: string; dir: Dir } | null;

export function LeadsTable({
  rows,
  labels,
  showProperty,
  testId,
}: {
  rows: LeadRowData[];
  labels: LeadsLabels;
  showProperty: boolean;
  testId: string;
}) {
  const [sort, setSort] = useState<Sort>(null);
  const [includeArchived, setIncludeArchived] = useState(false);
  const archivedCount = rows.filter((r) => r.archived).length;

  const visible = useMemo(() => {
    const kept = rows.filter((r) => includeArchived || !r.archived);
    if (!sort) return kept;
    const dir = sort.dir === "asc" ? 1 : -1;
    const value = (r: LeadRowData): string => {
      switch (sort.key) {
        case "date":
          return r.createdAt;
        case "name":
          return r.name ?? "";
        case "phone":
          return r.phone ?? "";
        case "property":
          return r.propertyName ?? "";
        case "lang":
          return r.locale;
        default:
          return r.source;
      }
    };
    return [...kept].sort((a, b) => dir * value(a).localeCompare(value(b)));
  }, [rows, sort, includeArchived]);

  function header(label: string, key: string) {
    const active = sort?.key === key;
    return (
      <th
        aria-sort={
          active
            ? sort!.dir === "asc"
              ? "ascending"
              : "descending"
            : undefined
        }
      >
        <button
          type="button"
          onClick={() =>
            setSort(
              active
                ? { key, dir: sort!.dir === "asc" ? "desc" : "asc" }
                : { key, dir: key === "date" ? "desc" : "asc" },
            )
          }
          data-testid={`sort-${testId}-${key}`}
          style={{
            all: "unset",
            cursor: "pointer",
            font: "inherit",
            color: "inherit",
            whiteSpace: "nowrap",
          }}
        >
          {label}
          <span
            aria-hidden
            style={{ opacity: active ? 1 : 0.35, marginLeft: 4 }}
          >
            {active ? (sort!.dir === "asc" ? "▲" : "▼") : "↕"}
          </span>
        </button>
      </th>
    );
  }

  return (
    <div className="stack" style={{ gap: "var(--gw-s-2)" }}>
      {showProperty && archivedCount > 0 ? (
        <label
          className="row t-small muted"
          style={{ gap: 6, alignItems: "center", width: "fit-content" }}
        >
          <input
            type="checkbox"
            checked={includeArchived}
            onChange={(e) => setIncludeArchived(e.target.checked)}
            data-testid={`${testId}-include-archived`}
          />
          {labels.includeArchived} ({archivedCount})
        </label>
      ) : null}
      <div className="table-wrap">
        <table data-testid={testId}>
          <thead>
            <tr>
              {header(labels.date, "date")}
              {header(labels.name, "name")}
              {header(labels.phone, "phone")}
              {showProperty ? header(labels.property, "property") : null}
              {header(labels.lang, "lang")}
              {header(labels.source, "source")}
            </tr>
          </thead>
          <tbody>
            {visible.map((l) => (
              <tr key={l.id}>
                <td className="t-small muted">
                  {new Date(l.createdAt).toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </td>
                <td className="t-body-m">{l.name ?? "—"}</td>
                <td className="num">
                  {l.phone ? <a href={`tel:${l.phone}`}>{l.phone}</a> : "—"}
                </td>
                {showProperty ? (
                  <td className="t-small">
                    {l.propertyHref && l.propertyName ? (
                      <a href={l.propertyHref}>{l.propertyName}</a>
                    ) : (
                      "—"
                    )}
                  </td>
                ) : null}
                <td className="t-small">{l.locale.toUpperCase()}</td>
                <td className="t-small muted">
                  {l.source === "swipe" ? "Swipe" : "Form"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
