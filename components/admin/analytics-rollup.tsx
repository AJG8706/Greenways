import { getTranslations } from "next-intl/server";
import type { FunnelCounts } from "@/lib/analytics/funnel";
import type { WalkAggregate } from "@/lib/analytics/walk-aggregate";
import { fmtSeconds } from "@/lib/analytics/format";

/**
 * Rollup + funnel tables shared by the master-tract Analytics tab (one row
 * per lot) and the portfolio Analytics page (one row per property). One
 * component so the two views never drift.
 */

export type RollupRow = {
  id: string;
  name: string;
  href: string;
  agg: WalkAggregate;
  funnel: FunnelCounts;
};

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

export async function AnalyticsRollup({
  rows,
  nameCol,
}: {
  rows: RollupRow[];
  /** First-column header: "Lot" on a master tract, "Property" portfolio-wide. */
  nameCol: string;
}) {
  const t = await getTranslations("admin.analytics");
  const maxOpened = Math.max(1, ...rows.map((r) => r.funnel.opened));
  const totals = rows.reduce(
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
      <div className="table-wrap">
        <table data-testid="master-analytics">
          <thead>
            <tr>
              <th>{nameCol}</th>
              <th>{t("sessions")}</th>
              <th>{t("completion")}</th>
              <th>{t("median")}</th>
              <th className="num">{t("colEn")}</th>
              <th className="num">{t("colEs")}</th>
              <th>{t("prospect")}</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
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
                <td className="num">{fmtSeconds(r.agg.medianCornerSeconds)}</td>
                <td className="num">{r.agg.languages.en}</td>
                <td className="num">{r.agg.languages.es}</td>
                <td className="num">{r.agg.prospectWalks}</td>
              </tr>
            ))}
            <tr>
              <td className="t-body-m">{t("totalRow")}</td>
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

      <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
        <h3>{t("funnel")}</h3>
        <p className="t-small muted">{t("funnelHint")}</p>
        <div className="table-wrap">
          <table data-testid="funnel-table">
            <thead>
              <tr>
                <th>{nameCol}</th>
                <th className="num">{t("fIssued")}</th>
                <th className="num">{t("fOpened")}</th>
                <th className="num">{t("fStarted")}</th>
                <th className="num">{t("fCompleted")}</th>
                <th className="num">{t("fInterested")}</th>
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
                    {t("fOpened")}
                    <LegendDot color="var(--gw-harvest-gold, #BCAA6E)" />
                    {t("fStarted")}
                    <LegendDot color="var(--ok)" />
                    {t("fCompleted")}
                  </span>
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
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
                        aria-label={`${f.opened} ${t("fOpened")}, ${f.started} ${t("fStarted")}, ${f.completed} ${t("fCompleted")}`}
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
