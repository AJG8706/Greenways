import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { createClient } from "@/lib/supabase/server";
import { i18nText } from "@/lib/i18n/text";
import { aggregateWalks, isDemoDevice } from "@/lib/analytics/walk-aggregate";
import { tallyFeedback } from "@/lib/analytics/feedback";
import { buildFunnel } from "@/lib/analytics/funnel";
import { aggregateHeatCells } from "@/lib/analytics/heatmap";
import { centroid, makeProjection } from "@/lib/geo/project";
import { WalkHeatmap } from "@/components/admin/walk-heatmap";
import {
  AnalyticsRollup,
  type RollupRow,
} from "@/components/admin/analytics-rollup";
import { fmtSeconds } from "@/lib/analytics/format";
import { LeadsTable } from "@/components/admin/leads-table";

/**
 * Walk analytics (plan §3 Phase 5): opened, corners found, hesitation
 * (time-to-corner), boundary exits, compass failures — from walk_sessions +
 * walk_events via the shared aggregator (also serves /api/v1 analytics).
 * Demo sessions are excluded from buyer numbers and shown as their own count.
 */

/** Per-lot rollup for a master: same aggregator, one row per lot + totals. */
async function MasterRollup({
  lots,
}: {
  lots: {
    id: string;
    slug: string;
    name: unknown;
    archived_at: string | null;
  }[];
}) {
  const supabase = await createClient();
  const t = await getTranslations("admin.analytics");
  const lotIds = lots.map((l) => l.id);

  const { data: links } = await supabase
    .from("walk_links")
    .select("id, kind, property_id, revoked_at")
    .in("property_id", lotIds);
  // Errors (walk_leads not migrated) leave this null — funnel shows 0 interested.
  const { data: lotLeads } = await supabase
    .from("walk_leads")
    .select("id, property_id")
    .in("property_id", lotIds);
  const linkIds = (links ?? []).map((l) => l.id);
  const { data: sessions } = linkIds.length
    ? await supabase
        .from("walk_sessions")
        .select("id, link_id, locale, started_at, ended_at, device")
        .in("link_id", linkIds)
        .order("started_at", { ascending: false })
        .limit(2000)
    : { data: [] as never[] };
  const sessionIds = (sessions ?? []).map((s) => s.id);
  const { data: events } = sessionIds.length
    ? await supabase
        .from("walk_events")
        .select("session_id, name, data")
        .in("session_id", sessionIds)
        .limit(20000)
    : { data: [] as never[] };

  const linkToLot = new Map((links ?? []).map((l) => [l.id, l.property_id]));
  const sessionToLot = new Map(
    (sessions ?? []).map((s) => [
      s.id,
      s.link_id ? linkToLot.get(s.link_id) : undefined,
    ]),
  );

  const rows: RollupRow[] = lots.map((lot) => {
    const lotProspects = new Set(
      (links ?? [])
        .filter((l) => l.property_id === lot.id && l.kind === "prospect")
        .map((l) => l.id),
    );
    const lotSessions = (sessions ?? []).filter(
      (s) => s.link_id && linkToLot.get(s.link_id) === lot.id,
    );
    const lotEvents = (events ?? []).filter(
      (e) => e.session_id && sessionToLot.get(e.session_id) === lot.id,
    );
    return {
      id: lot.id,
      name: i18nText(lot.name as never).en || lot.slug,
      href: `/admin/properties/${lot.id}/analytics`,
      archived: Boolean(lot.archived_at),
      agg: aggregateWalks(lotSessions, lotEvents, lotProspects),
      funnel: buildFunnel({
        sessions: lotSessions,
        events: lotEvents,
        issuedLinks: (links ?? []).filter(
          (l) =>
            l.property_id === lot.id && l.kind === "prospect" && !l.revoked_at,
        ).length,
        leads: (lotLeads ?? []).filter((l) => l.property_id === lot.id).length,
      }),
    };
  });

  return (
    <div className="stack" style={{ gap: "var(--gw-s-5)" }}>
      <h2>{t("title")}</h2>
      <p className="t-small muted">{t("perLotHint")}</p>
      <AnalyticsRollup
        rows={rows}
        nameCol={t("lotCol")}
        labels={{
          sessions: t("sessions"),
          completion: t("completion"),
          median: t("median"),
          colEn: t("colEn"),
          colEs: t("colEs"),
          prospect: t("prospect"),
          totalRow: t("totalRow"),
          funnel: t("funnel"),
          funnelHint: t("funnelHint"),
          fIssued: t("fIssued"),
          fOpened: t("fOpened"),
          fStarted: t("fStarted"),
          fCompleted: t("fCompleted"),
          fInterested: t("fInterested"),
          includeArchived: t("includeArchived"),
        }}
      />
    </div>
  );
}

export default async function AnalyticsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const supabase = await createClient();

  const { data: property } = await supabase
    .from("properties")
    .select("id")
    .eq("id", id)
    .maybeSingle();
  if (!property) notFound();

  // Master tract: roll the same aggregation up per lot — one table answers
  // which lots get walked, finished, and in which language.
  const { data: masterLots } = await supabase
    .from("properties")
    .select("id, slug, name, archived_at")
    .eq("parent_id", id)
    .order("sort_order")
    .order("created_at");
  if ((masterLots ?? []).length > 0) {
    return <MasterRollup lots={masterLots!} />;
  }

  // Errors (table not migrated yet) leave leads null — the card hides.
  const { data: leads } = await supabase
    .from("walk_leads")
    .select("id, session_id, name, phone, locale, source, created_at")
    .eq("property_id", id)
    .order("created_at", { ascending: false })
    .limit(50);

  const { data: propertyCorners } = await supabase
    .from("corners")
    .select("n, lat, lng")
    .eq("property_id", id)
    .order("n");

  const { data: links } = await supabase
    .from("walk_links")
    .select("id, kind, contact_name, contact_phone")
    .eq("property_id", id);
  const linkIds = (links ?? []).map((l) => l.id);
  const prospectLinkIds = new Set(
    (links ?? []).filter((l) => l.kind === "prospect").map((l) => l.id),
  );

  const { data: sessions } = linkIds.length
    ? await supabase
        .from("walk_sessions")
        .select("id, link_id, locale, started_at, ended_at, device")
        .in("link_id", linkIds)
        .order("started_at", { ascending: false })
        .limit(500)
    : { data: [] as never[] };

  const sessionIds = (sessions ?? []).map((s) => s.id);
  const { data: events } = sessionIds.length
    ? await supabase
        .from("walk_events")
        .select("session_id, name, data")
        .in("session_id", sessionIds)
        .limit(10000)
    : { data: [] as never[] };

  const t = await getTranslations("admin.analytics");
  const tCommon = await getTranslations("common");

  const agg = aggregateWalks(sessions ?? [], events ?? [], prospectLinkIds);
  const bySession = agg.perSession;

  const demoSessionIds = new Set(
    (sessions ?? []).filter((s) => isDemoDevice(s.device)).map((s) => s.id),
  );
  const feedback = tallyFeedback(events ?? [], demoSessionIds);
  const KNOWN_REASONS = new Set([
    "tooSmall",
    "price",
    "access",
    "location",
    "other",
  ]);
  const tFb = await getTranslations("feedback");

  // Heatmap: pos_sample events from buyer sessions, binned over the lot
  // ring in local tangent feet (HUD spec §2). Demo walks excluded.
  const ringLatLng = (propertyCorners ?? []).map((c) => ({
    lat: c.lat,
    lng: c.lng,
  }));
  let heatmap: ReturnType<typeof aggregateHeatCells> | null = null;
  let heatRing: { x: number; y: number }[] = [];
  let heatCorners: { n: number; x: number; y: number }[] = [];
  if (ringLatLng.length >= 3) {
    const proj = makeProjection(centroid(ringLatLng));
    heatRing = ringLatLng.map((p) => proj.toLocal(p));
    heatCorners = (propertyCorners ?? []).map((c) => ({
      n: c.n,
      ...proj.toLocal({ lat: c.lat, lng: c.lng }),
    }));
    const samples = (events ?? [])
      .filter(
        (e) =>
          e.name === "pos_sample" &&
          e.session_id &&
          !demoSessionIds.has(e.session_id),
      )
      .map((e) => {
        const d = (e.data ?? {}) as { lat?: unknown; lng?: unknown };
        return typeof d.lat === "number" && typeof d.lng === "number"
          ? proj.toLocal({ lat: d.lat, lng: d.lng })
          : null;
      })
      .filter((p): p is { x: number; y: number } => p !== null);
    if (samples.length > 0) heatmap = aggregateHeatCells(samples, heatRing);
  }

  // The Visitor log: a session reads as a person wherever we know one —
  // the prospect link's booked contact, or the lead they left themselves.
  // Greenways-side audit of who saw the property; no GHL required.
  const linkById = new Map((links ?? []).map((l) => [l.id, l]));
  const leadBySession = new Map(
    (leads ?? [])
      .filter((l) => l.session_id)
      .map((l) => [l.session_id as string, l]),
  );
  const visitorFor = (s: { id: string; link_id: string | null }) => {
    const lead = leadBySession.get(s.id);
    const link = s.link_id ? linkById.get(s.link_id) : undefined;
    return {
      name: lead?.name || link?.contact_name || null,
      phone: lead?.phone || link?.contact_phone || null,
      interested: Boolean(lead),
    };
  };

  const tiles: { label: string; value: string; testId?: string }[] = [
    {
      label: t("sessions"),
      value: String(agg.buyerWalks),
      testId: "stat-sessions",
    },
    {
      label: t("completion"),
      value: agg.buyerWalks ? `${agg.completed} (${agg.completionPct}%)` : "0",
      testId: "stat-completed",
    },
    { label: t("median"), value: fmtSeconds(agg.medianCornerSeconds) },
    { label: t("boundary"), value: String(agg.boundaryExits) },
    { label: t("compass"), value: String(agg.compassProblems) },
    {
      label: t("languages"),
      value: `EN ${agg.languages.en} · ES ${agg.languages.es}`,
    },
    { label: t("prospect"), value: String(agg.prospectWalks) },
    { label: t("demoWalks"), value: String(agg.demoWalks) },
  ];

  return (
    <div className="stack" style={{ gap: "var(--gw-s-5)" }}>
      <h2>{t("title")}</h2>

      {(leads ?? []).length > 0 ? (
        <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
          <h3>{t("leads")}</h3>
          <p className="t-small muted">{t("leadsHint")}</p>
          <LeadsTable
            testId="walk-leads"
            showProperty={false}
            labels={{
              date: t("leadDate"),
              name: t("leadName"),
              phone: t("leadPhone"),
              property: t("propertyCol"),
              lang: t("leadLang"),
              source: t("leadSource"),
              includeArchived: t("includeArchived"),
            }}
            rows={leads!.map((l) => ({
              id: l.id,
              createdAt: l.created_at,
              name: l.name,
              phone: l.phone,
              propertyName: null,
              propertyHref: null,
              archived: false,
              locale: l.locale,
              source: l.source,
            }))}
          />
        </section>
      ) : null}

      {(sessions ?? []).length === 0 ? (
        <div className="card">
          <p className="muted" data-testid="analytics-empty">
            {t("empty")}
          </p>
        </div>
      ) : (
        <>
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

          {feedback.bySession.size > 0 ? (
            <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
              <h3>{t("feedback")}</h3>
              <p className="t-small muted">{t("feedbackHint")}</p>
              <div
                className="row"
                style={{ gap: 16, flexWrap: "wrap" }}
                data-testid="feedback-tally"
              >
                <span className="pill pill-live">
                  {t("fbLoved")} {feedback.loved}
                </span>
                <span className="pill pill-working">
                  {t("fbThinking")} {feedback.thinking}
                </span>
                <span className="pill pill-draft">
                  {t("fbNotForMe")} {feedback.notForMe}
                </span>
              </div>
              {Object.keys(feedback.reasons).length > 0 ? (
                <p className="t-small muted" data-testid="feedback-reasons">
                  {Object.entries(feedback.reasons)
                    .sort((a, b) => b[1] - a[1])
                    .map(
                      ([r, n]) =>
                        `${KNOWN_REASONS.has(r) ? tFb(`reasons.${r}`) : r} ×${n}`,
                    )
                    .join(" · ")}
                </p>
              ) : null}
            </section>
          ) : null}

          {heatmap && heatmap.cells.length > 0 ? (
            <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
              <h3>{t("heatmap")}</h3>
              <p className="t-small muted">{t("heatmapHint")}</p>
              <WalkHeatmap
                ring={heatRing}
                corners={heatCorners}
                heat={heatmap}
              />
            </section>
          ) : ringLatLng.length >= 3 ? (
            // Walks exist but left no position samples (walks predating the
            // Nov 17 sampling release, or no GPS fix). Say so instead of
            // silently hiding the section — "why no heatmap?" answers itself.
            <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
              <h3>{t("heatmap")}</h3>
              <p className="t-small muted" data-testid="heatmap-empty">
                {t("heatmapEmpty")}
              </p>
            </section>
          ) : null}

          {agg.perCorner.length > 0 ? (
            <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
              <h3>{t("byCorner")}</h3>
              <div className="table-wrap">
                <table data-testid="corner-times">
                  <tbody>
                    {agg.perCorner.map((c) => (
                      <tr key={c.n}>
                        <td>{tCommon("corner", { n: c.n })}</td>
                        <td className="num">{c.count}×</td>
                        <td className="num">{fmtSeconds(c.medianSeconds)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          ) : null}

          <section className="card stack" style={{ gap: "var(--gw-s-2)" }}>
            <h3>{t("recent")}</h3>
            <div className="table-wrap">
              <table data-testid="recent-walks">
                <tbody>
                  {(sessions ?? []).slice(0, 20).map((s) => {
                    const agg = bySession.get(s.id);
                    const visitor = visitorFor(s);
                    return (
                      <tr key={s.id}>
                        <td className="t-small muted">
                          {new Date(s.started_at).toLocaleString("en-US", {
                            month: "short",
                            day: "numeric",
                            hour: "numeric",
                            minute: "2-digit",
                          })}
                        </td>
                        <td>
                          <span className="t-small">{visitor.name ?? "—"}</span>
                          {visitor.phone ? (
                            <span className="t-small muted">
                              {" "}
                              · {visitor.phone}
                            </span>
                          ) : null}
                        </td>
                        <td className="t-small">
                          {(s.locale ?? "en").toUpperCase()}
                        </td>
                        <td className="t-small">
                          {isDemoDevice(s.device)
                            ? t("demoTag")
                            : s.link_id && prospectLinkIds.has(s.link_id)
                              ? t("prospectTag")
                              : t("publicTag")}
                        </td>
                        <td className="t-small num">
                          {agg ? `${agg.found} ${t("cornersShort")}` : "—"}
                        </td>
                        <td>
                          {agg?.completed ? (
                            <span className="pill pill-live">
                              {t("completedTag")}
                            </span>
                          ) : null}
                          {visitor.interested ? (
                            <span className="pill pill-working">
                              {t("interestedTag")}
                            </span>
                          ) : null}
                          {(() => {
                            const fb = feedback.bySession.get(s.id);
                            if (!fb) return null;
                            const label =
                              fb.verdict === "loved"
                                ? t("fbLoved")
                                : fb.verdict === "thinking"
                                  ? t("fbThinking")
                                  : t("fbNotForMe");
                            return (
                              <span className="pill pill-draft">
                                {label}
                                {fb.reason && KNOWN_REASONS.has(fb.reason)
                                  ? ` · ${tFb(`reasons.${fb.reason}`)}`
                                  : ""}
                              </span>
                            );
                          })()}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
