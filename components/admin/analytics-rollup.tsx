"use client";

import { useMemo, useState } from "react";
import type { FunnelCounts } from "@/lib/analytics/funnel";
import type { WalkAggregate } from "@/lib/analytics/walk-aggregate";
import { fmtSeconds } from "@/lib/analytics/format";

/**
 * Rollup + funnel tables shared by the master-tract Analytics tab (one row
 * per lot) and the portfolio Analytics page (one row per property). One
 * component so the two views never drift. Client-side: every column
 * header sorts (click to flip), and each table can pull archived
 * properties back in with its own toggle (they're excluded by default).
 */

export type RollupRow = {
  id: string;
  name: string;
  href: string;
  archived: boolean;
  agg: WalkAggregate;
  funnel: FunnelCounts;
};

export type RollupLabels = {
  sessions: string;
  completion: string;
  median: string;
  colEn: string;
  colEs: string;
  prospect: string;
  totalRow: string;
  funnel: string;
  funnelHint: string;
  fIssued: string;
  fOpened: string;
  fStarted: string;
  fCompleted: string;
  fInterested: string;
  includeArchived: string;
};

type Dir = "asc" | "desc";
type Sort = { key: string; dir: Dir } | null;

function nextSort(sort: Sort, key: string, numeric: boolean): Sort {
  if (sort?.key === key) {
    return { key, dir: sort.dir === "asc" ? "desc" : "asc" };
  }
  return { key, dir: numeric ? "desc" : "asc" };
}

function sortRows(
  rows: RollupRow[],
  sort: Sort,
  value: (r: RollupRow, key: string) => number | string,
): RollupRow[] {
  if (!sort) return rows;
  const dir = sort.dir === "asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    const va = value(a, sort.key);
    const vb = value(b, sort.key);
    if (typeof va === "string" || typeof vb === "string") {
      return dir * String(va).localeCompare(String(vb));
    }
    return dir * (va - vb);
  });
}

function SortTh({
  label,
  k,
  sort,
  onSort,
  numeric,
  table,
}: {
  label: string;
  k: string;
  sort: Sort;
  onSort: (s: Sort) => void;
  numeric?: boolean;
  table: string;
}) {
  const active = sort?.key === k;
  return (
    <th
      className={numeric ? "num" : undefined}
      aria-sort={
        active ? (sort!.dir === "asc" ? "ascending" : "descending") : undefined
      }
    >
      <button
        type="button"
        onClick={() => onSort(nextSort(sort, k, Boolean(numeric)))}
        data-testid={`sort-${table}-${k}`}
        style={{
          all: "unset",
          cursor: "pointer",
          font: "inherit",
          color: "inherit",
          whiteSpace: "nowrap",
        }}
      >
        {label}
        <span aria-hidden style={{ opacity: active ? 1 : 0.35, marginLeft: 4 }}>
          {active ? (sort!.dir === "asc" ? "▲" : "▼") : "↕"}
        </span>
      </button>
    </th>
  );
}

function ArchiveToggle({
  label,
  count,
  checked,
  onChange,
  testId,
}: {
  label: string;
  count: number;
  checked: boolean;
  onChange: (v: boolean) => void;
  testId: string;
}) {
  if (count === 0) return null;
  return (
    <label
      className="row t-small muted"
      style={{ gap: 6, alignItems: "center", width: "fit-content" }}
    >
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testId}
      />
      {label} ({count})
    </label>
  );
}

function LegendDot({ color }: { color: string }) {
  return (
    <span
      aria-hidden
      style={{
        display: "inline-block",
        width: 8,
        height: 8,
        borderRadius: 4,
        background: color,
      }}
    />
  );
}

export function AnalyticsRollup({
  rows,
  nameCol,
  labels,
}: {
  rows: RollupRow[];
  /** First-column header: "Lot" on a master tract, "Property" portfolio-wide. */
  nameCol: string;
  labels: RollupLabels;
}) {
  const archivedCount = rows.filter((r) => r.archived).length;
  const [rollupArchived, setRollupArchived] = useState(false);
  const [funnelArchived, setFunnelArchived] = useState(false);
  const [rollupSort, setRollupSort] = useState<Sort>(null);
  const [funnelSort, setFunnelSort] = useState<Sort>(null);

  const rollupValue = (r: RollupRow, key: string): number | string => {
    switch (key) {
      case "name":
        return r.name;
      case "walks":
        return r.agg.buyerWalks;
      case "completion":
        return r.agg.completed;
      case "median":
        // Ascending puts the quickest lots first; rows without a median sink.
        return r.agg.medianCornerSeconds ?? Number.MAX_SAFE_INTEGER;
      case "en":
        return r.agg.languages.en;
      case "es":
        return r.agg.languages.es;
      default:
        return r.agg.prospectWalks;
    }
  };
  const funnelValue = (r: RollupRow, key: string): number | string => {
    switch (key) {
      case "name":
        return r.name;
      case "issued":
        return r.funnel.issued;
      case "opened":
        return r.funnel.opened;
      case "started":
        return r.funnel.started;
      case "completed":
        return r.funnel.completed;
      default:
        return r.funnel.interested;
    }
  };

  const rollupRows = useMemo(
    () =>
      sortRows(
        rows.filter((r) => rollupArchived || !r.archived),
        rollupSort,
        rollupValue,
      ),
    [rows, rollupArchived, rollupSort],
  );
  const funnelRows = useMemo(
    () =>
      sortRows(
        rows.filter((r) => funnelArchived || !r.archived),
        funnelSort,
        funnelValue,
      ),
    [rows, funnelArchived, funnelSort],
  );

  const maxOpened = Math.max(1, ...funnelRows.map((r) => r.funnel.opened));
  const totals = rollupRows.reduce(
    (acc, r) => ({
      walks: acc.walks + r.agg.buyerWalks,
      completed: acc.completed + r.agg.completed,
      en: acc.en + r.agg.languages.en,
      es: acc.es + r.agg.languages.es,
      prospect: acc.prospect + r.agg.prospectWalks,
    }),
    { walks: 0, completed: 0, en: 0, es: 0, prospect: 0 },
  );

  return (
    <>
      <div className="stack" style={{ gap: "var(--gw-s-2)" }}>
        <ArchiveToggle
          label={labels.includeArchived}
          count={archivedCount}
          checked={rollupArchived}
          onChange={setRollupArchived}
          testId="rollup-include-archived"
        />
        <div className="table-wrap">
          <table data-testid="master-analytics">
            <thead>
              <tr>
                <SortTh
                  label={nameCol}
                  k="name"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  table="rollup"
                />
                <SortTh
                  label={labels.sessions}
                  k="walks"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
                <SortTh
                  label={labels.completion}
                  k="completion"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
                <SortTh
                  label={labels.median}
                  k="median"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
                <SortTh
                  label={labels.colEn}
                  k="en"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
                <SortTh
                  label={labels.colEs}
                  k="es"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
                <SortTh
                  label={labels.prospect}
                  k="prospect"
                  sort={rollupSort}
                  onSort={setRollupSort}
                  numeric
                  table="rollup"
                />
              </tr>
            </thead>
            <tbody>
              {rollupRows.map((r) => (
                <tr key={r.id}>
                  <td>
                    <a href={r.href} className="t-body-m">
                      {r.name}
                    </a>
                  </td>
                  <td className="num">{r.agg.buyerWalks}</td>
                  <td className="num">
                    {r.agg.buyerWalks
                      ? `${r.agg.completed} (${r.agg.completionPct}%)`
                      : "—"}
                  </td>
                  <td className="num">
                    {fmtSeconds(r.agg.medianCornerSeconds)}
                  </td>
                  <td className="num">{r.agg.languages.en}</td>
                  <td className="num">{r.agg.languages.es}</td>
                  <td className="num">{r.agg.prospectWalks}</td>
                </tr>
              ))}
              <tr>
                <td className="t-body-m">{labels.totalRow}</td>
                <td className="num t-body-m">{totals.walks}</td>
                <td className="num t-body-m">{totals.completed}</td>
                <td />
                <td className="num t-body-m">{totals.en}</td>
                <td className="num t-body-m">{totals.es}</td>
                <td className="num t-body-m">{totals.prospect}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
        <h3>{labels.funnel}</h3>
        <p className="t-small muted">{labels.funnelHint}</p>
        <ArchiveToggle
          label={labels.includeArchived}
          count={archivedCount}
          checked={funnelArchived}
          onChange={setFunnelArchived}
          testId="funnel-include-archived"
        />
        <div className="table-wrap">
          <table data-testid="funnel-table">
            <thead>
              <tr>
                <SortTh
                  label={nameCol}
                  k="name"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  table="funnel"
                />
                <SortTh
                  label={labels.fIssued}
                  k="issued"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  numeric
                  table="funnel"
                />
                <SortTh
                  label={labels.fOpened}
                  k="opened"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  numeric
                  table="funnel"
                />
                <SortTh
                  label={labels.fStarted}
                  k="started"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  numeric
                  table="funnel"
                />
                <SortTh
                  label={labels.fCompleted}
                  k="completed"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  numeric
                  table="funnel"
                />
                <SortTh
                  label={labels.fInterested}
                  k="interested"
                  sort={funnelSort}
                  onSort={setFunnelSort}
                  numeric
                  table="funnel"
                />
                <th style={{ width: "30%" }} data-testid="funnel-bar-label">
                  <span
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <LegendDot color="var(--border)" />
                    {labels.fOpened}
                    <LegendDot color="var(--gw-harvest-gold, #BCAA6E)" />
                    {labels.fStarted}
                    <LegendDot color="var(--ok)" />
                    {labels.fCompleted}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {funnelRows.map((r) => {
                const f = r.funnel;
                const openedPct = Math.round((f.opened / maxOpened) * 100);
                const startedPct = f.opened
                  ? Math.round((f.started / f.opened) * 100)
                  : 0;
                const completedPct = f.opened
                  ? Math.round((f.completed / f.opened) * 100)
                  : 0;
                return (
                  <tr key={r.id}>
                    <td className="t-body-m">{r.name}</td>
                    <td className="num">{f.issued}</td>
                    <td className="num">{f.opened}</td>
                    <td className="num">{f.started}</td>
                    <td className="num">{f.completed}</td>
                    <td className="num">{f.interested}</td>
                    <td>
                      {/* Opened (muted) → started (gold) → completed (green),
                          all scaled to the busiest row so rows compare. */}
                      <div
                        style={{
                          width: `${openedPct}%`,
                          minWidth: f.opened > 0 ? 24 : 0,
                          height: 10,
                          borderRadius: 5,
                          background: "var(--border)",
                          position: "relative",
                          overflow: "hidden",
                        }}
                        role="img"
                        aria-label={`${f.opened} ${labels.fOpened}, ${f.started} ${labels.fStarted}, ${f.completed} ${labels.fCompleted}`}
                      >
                        <div
                          style={{
                            position: "absolute",
                            insetBlock: 0,
                            left: 0,
                            width: `${startedPct}%`,
                            background: "var(--gw-harvest-gold, #BCAA6E)",
                          }}
                        />
                        <div
                          style={{
                            position: "absolute",
                            insetBlock: 0,
                            left: 0,
                            width: `${completedPct}%`,
                            background: "var(--ok)",
                          }}
                        />
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
