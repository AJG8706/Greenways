import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { i18nText } from "@/lib/i18n/text";
import { aggregateWalks } from "@/lib/analytics/walk-aggregate";
import { buildFunnel } from "@/lib/analytics/funnel";
import { fmtSeconds } from "@/lib/analytics/format";
import {
  AnalyticsRollup,
  type RollupRow,
} from "@/components/admin/analytics-rollup";
import { AnalyticsFilters } from "@/components/admin/analytics-filters";

/**
 * Portfolio analytics: every property's walk numbers in one place — the
 * master report Alton reads without opening lots one by one. Same
 * aggregators as the per-property tab, so the numbers always match.
 * pos_sample events (the GPS breadcrumbs, by far the bulkiest rows) are
 * excluded here: the heatmap lives on the per-property tab.
 *
 * Filters live in the URL (?range=30&property=…&kind=prospect&lang=es), so
 * a filtered report is shareable. Every tile, table and the leads list
 * answer the same filtered question; a master in the property filter means
 * all of its lots.
 */
// A report must never serve from a cached render.
export const dynamic = "force-dynamic";

export default async function PortfolioAnalyticsPage({
  searchParams,
}: {
  searchParams: Promise<{
    range?: string;
    property?: string;
    kind?: string;
    lang?: string;
  }>;
}) {
  const supabase = await createClient();
  const t = await getTranslations("admin.analytics");

  const sp = await searchParams;
  const rangeDays = ["7", "30", "90"].includes(sp.range ?? "")
    ? Number(sp.range)
    : null;
  const sinceIso = rangeDays
    ? new Date(Date.now() - rangeDays * 86_400_000).toISOString()
    : null;
  const kind = sp.kind === "prospect" || sp.kind === "public" ? sp.kind : null;
  const lang = sp.lang === "en" || sp.lang === "es" ? sp.lang : null;

  const [propsRes, linksRes, leadsRes] = await Promise.all([
    supabase.from("properties").select("id, slug, name, parent_id"),
    supabase.from("walk_links").select("id, kind, property_id, revoked_at"),
    supabase
      .from("walk_leads")
      .select(
        "id, property_id, session_id, name, phone, locale, source, created_at",
      )
      .order("created_at", { ascending: false })
      .limit(1000),
  ]);
  // A silently-failed query renders a convincing but wrong report (an empty
  // property list reads as "no activity"), so fail loud instead: the admin
  // error boundary shows the message and Sentry records it.
  if (propsRes.error) {
    throw new Error(`properties query failed: ${propsRes.error.message}`);
  }
  if (linksRes.error) {
    throw new Error(`walk_links query failed: ${linksRes.error.message}`);
  }
  const properties = propsRes.data;
  const allLinks = linksRes.data;
  // walk_leads may not be migrated yet — the leads card just hides.
  const allLeads = leadsRes.data;

  // Property filter: a master stands for all of its lots.
  const childrenOf = new Map<string, string[]>();
  for (const p of properties ?? []) {
    if (p.parent_id) {
      childrenOf.set(p.parent_id, [
        ...(childrenOf.get(p.parent_id) ?? []),
        p.id,
      ]);
    }
  }
  const pickedProperty = (properties ?? []).find((p) => p.id === sp.property);
  const scope: Set<string> | null = pickedProperty
    ? new Set(childrenOf.get(pickedProperty.id) ?? [pickedProperty.id])
    : null;

  const links = (allLinks ?? []).filter(
    (l) => (!scope || scope.has(l.property_id)) && (!kind || l.kind === kind),
  );

  const linkIds = links.map((l) => l.id);
  let sessionQuery = linkIds.length
    ? supabase
        .from("walk_sessions")
        .select("id, link_id, locale, started_at, ended_at, device")
        .in("link_id", linkIds)
        .order("started_at", { ascending: false })
        .limit(5000)
    : null;
  if (sessionQuery && sinceIso)
    sessionQuery = sessionQuery.gte("started_at", sinceIso);
  if (sessionQuery && lang) sessionQuery = sessionQuery.eq("locale", lang);
  const { data: sessions } = sessionQuery
    ? await sessionQuery
    : { data: [] as never[] };
  const sessionIds = (sessions ?? []).map((s) => s.id);
  const { data: events } = sessionIds.length
    ? await supabase
        .from("walk_events")
        .select("session_id, name, data")
        .in("session_id", sessionIds)
        .neq("name", "pos_sample")
        .limit(50000)
    : { data: [] as never[] };

  // Leads honor the same filters. A walk-type filter keeps only leads whose
  // session came through that kind of link — a lead with no session can't
  // be attributed to a kind, so it drops out of a filtered view.
  const sessionIdSet = new Set(sessionIds);
  const leads = (allLeads ?? []).filter(
    (l) =>
      (!scope || (l.property_id && scope.has(l.property_id))) &&
      (!sinceIso || Date.parse(l.created_at) >= Date.parse(sinceIso)) &&
      (!lang || l.locale === lang) &&
      (!kind || (l.session_id && sessionIdSet.has(l.session_id))),
  );

  const linkToProp = new Map((links ?? []).map((l) => [l.id, l.property_id]));
  const sessionToProp = new Map(
    (sessions ?? []).map((s) => [
      s.id,
      s.link_id ? linkToProp.get(s.link_id) : undefined,
    ]),
  );
  const nameOf = new Map(
    (properties ?? []).map((p) => [
      p.id,
      i18nText(p.name as never).en || p.slug,
    ]),
  );

  // One row per walkable property (masters carry no walks of their own —
  // their lots do), kept when it has any walk activity at all.
  const rows: RollupRow[] = (properties ?? [])
    .filter((p) => !childrenOf.has(p.id) && (!scope || scope.has(p.id)))
    .map((p) => {
      const propProspects = new Set(
        (links ?? [])
          .filter((l) => l.property_id === p.id && l.kind === "prospect")
          .map((l) => l.id),
      );
      const propSessions = (sessions ?? []).filter(
        (s) => s.link_id && linkToProp.get(s.link_id) === p.id,
      );
      const propEvents = (events ?? []).filter(
        (e) => e.session_id && sessionToProp.get(e.session_id) === p.id,
      );
      return {
        id: p.id,
        name: nameOf.get(p.id) ?? p.slug,
        href: `/admin/properties/${p.id}/analytics`,
        agg: aggregateWalks(propSessions, propEvents, propProspects),
        funnel: buildFunnel({
          sessions: propSessions,
          events: propEvents,
          issuedLinks: (links ?? []).filter(
            (l) =>
              l.property_id === p.id && l.kind === "prospect" && !l.revoked_at,
          ).length,
          leads: (leads ?? []).filter((l) => l.property_id === p.id).length,
        }),
      };
    })
    .filter(
      (r) =>
        r.funnel.issued > 0 ||
        r.funnel.opened > 0 ||
        r.funnel.interested > 0 ||
        r.agg.demoWalks > 0,
    )
    .sort(
      (a, b) =>
        b.funnel.opened - a.funnel.opened || a.name.localeCompare(b.name),
    );

  // Portfolio totals from the same aggregator over everything at once.
  const allProspects = new Set(
    (links ?? []).filter((l) => l.kind === "prospect").map((l) => l.id),
  );
  const agg = aggregateWalks(sessions ?? [], events ?? [], allProspects);

  const propertyOptions = [
    ...(properties ?? [])
      .filter((p) => childrenOf.has(p.id))
      .map((p) => ({
        value: p.id,
        label: `${nameOf.get(p.id) ?? p.slug} — ${t("allLots")}`,
      })),
    ...(properties ?? [])
      .filter((p) => !childrenOf.has(p.id))
      .map((p) => ({ value: p.id, label: nameOf.get(p.id) ?? p.slug })),
  ].sort((a, b) => a.label.localeCompare(b.label));

  const tiles: { label: string; value: string; testId?: string }[] = [
    {
      label: t("activeProps"),
      value: String(rows.length),
      testId: "stat-active-props",
    },
    {
      label: t("sessions"),
      value: String(agg.buyerWalks),
      testId: "stat-sessions",
    },
    {
      label: t("completion"),
      value: agg.buyerWalks ? `${agg.completed} (${agg.completionPct}%)` : "0",
    },
    { label: t("median"), value: fmtSeconds(agg.medianCornerSeconds) },
    {
      label: t("languages"),
      value: `EN ${agg.languages.en} · ES ${agg.languages.es}`,
    },
    { label: t("prospect"), value: String(agg.prospectWalks) },
    { label: t("tileLeads"), value: String((leads ?? []).length) },
    { label: t("demoWalks"), value: String(agg.demoWalks) },
  ];

  return (
    <div
      className="stack"
      style={{ gap: "var(--gw-s-5)" }}
      data-testid="portfolio-analytics"
    >
      <h2>{t("masterTitle")}</h2>
      <p className="t-small muted">{t("masterHint")}</p>

      <AnalyticsFilters
        properties={propertyOptions}
        labels={{
          range: t("fltRange"),
          rangeAll: t("fltRangeAll"),
          range7: t("fltRange7"),
          range30: t("fltRange30"),
          range90: t("fltRange90"),
          property: t("propertyCol"),
          allProperties: t("fltAllProperties"),
          kind: t("fltKind"),
          kindAll: t("fltKindAll"),
          kindProspect: t("prospectTag"),
          kindPublic: t("publicTag"),
          lang: t("languages"),
          langAll: t("fltLangAll"),
        }}
      />

      <div
        data-testid="analytics-tiles"
        style={{
          display: "grid",
          gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))",
          gap: "var(--gw-s-3)",
        }}
      >
        {tiles.map((tile) => (
          <div key={tile.label} className="card" data-testid={tile.testId}>
            <p className="t-label">{tile.label}</p>
            <p className="num" style={{ font: "var(--gw-t-h1)" }}>
              {tile.value}
            </p>
          </div>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="card">
          <p className="muted" data-testid="analytics-empty">
            {t("empty")}
          </p>
        </div>
      ) : (
        <>
          <AnalyticsRollup rows={rows} nameCol={t("propertyCol")} />
          <p className="t-small muted">{t("noActivity")}</p>
        </>
      )}

      {(leads ?? []).length > 0 ? (
        <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
          <h3>{t("leads")}</h3>
          <p className="t-small muted">{t("leadsHint")}</p>
          <div className="table-wrap">
            <table data-testid="portfolio-leads">
              <thead>
                <tr>
                  <th>{t("leadDate")}</th>
                  <th>{t("leadName")}</th>
                  <th className="num">{t("leadPhone")}</th>
                  <th>{t("propertyCol")}</th>
                  <th>{t("leadLang")}</th>
                  <th>{t("leadSource")}</th>
                </tr>
              </thead>
              <tbody>
                {(leads ?? []).slice(0, 20).map((l) => (
                  <tr key={l.id}>
                    <td className="t-small muted">
                      {new Date(l.created_at).toLocaleString("en-US", {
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
                    <td className="t-small">
                      {l.property_id ? (
                        <a
                          href={`/admin/properties/${l.property_id}/analytics`}
                        >
                          {nameOf.get(l.property_id) ?? "—"}
                        </a>
                      ) : (
                        "—"
                      )}
                    </td>
                    <td className="t-small">{l.locale.toUpperCase()}</td>
                    <td className="t-small muted">
                      {l.source === "swipe" ? "Swipe" : "Form"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}
    </div>
  );
}
