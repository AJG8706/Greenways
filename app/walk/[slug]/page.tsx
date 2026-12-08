import { notFound } from "next/navigation";
import { getLocale } from "next-intl/server";
import { createAdminClient } from "@/lib/supabase/admin";
import { i18nText } from "@/lib/i18n/text";
import type { WalkConfig } from "@/lib/walk/types";
import { SCENARIOS } from "@/lib/hud/walker";
import { WalkApp } from "@/components/walk/walk-app";
import { LotPicker, type PickerLot } from "@/components/walk/lot-picker";
import { isTeamViewer } from "@/lib/auth/team";
import { DEFAULT_STAKE_PHOTO_PATH } from "@/lib/photos";

export const dynamic = "force-dynamic";

/**
 * Buyer walk. Buyers are anonymous (no account, ever) so data loads through
 * the service role here on the server; RLS stays closed to anonymous clients.
 * Public/prospect link tokens gate access in Phase 5 — until then any slug
 * with locked corners serves, which covers the Gate 3 field test.
 */
export default async function WalkPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ demo?: string; t?: string }>;
}) {
  const { slug } = await params;
  const { demo, t } = await searchParams;
  const supabase = createAdminClient();

  const propertyRes = await supabase
    .from("properties")
    .select(
      "id, slug, name, acres, entrance_lat, entrance_lng, demo_mode, test_lot, status, parent_id, archived_at",
    )
    .eq("slug", slug)
    .maybeSingle();
  // Deploy-before-db-push gap: archived_at missing must never 404 live walks.
  let property = propertyRes.data;
  if (!property && propertyRes.error && /archived_at/.test(propertyRes.error.message)) {
    const legacy = await supabase
      .from("properties")
      .select(
        "id, slug, name, acres, entrance_lat, entrance_lng, demo_mode, test_lot, status, parent_id",
      )
      .eq("slug", slug)
      .maybeSingle();
    property = legacy.data ? { ...legacy.data, archived_at: null } : null;
  }
  if (!property) notFound();
  // Archived (sold) properties no longer serve a walk — tokenized links too.
  if (property.archived_at) notFound();

  // Master tract: the QR at the gate opens a lot picker instead of a walk.
  // Buyers only ever see lots that are individually walkable — published
  // (or team-reachable demo/test), CAD-locked corners, entrance set.
  const { data: childRows } = await supabase
    .from("properties")
    .select(
      "slug, name, acres, status, sale_status, demo_mode, test_lot, entrance_lat, archived_at, corners(locked)",
    )
    .eq("parent_id", property.id)
    .order("sort_order")
    .order("created_at");
  // Archived lots leave the picker and its "X of Y" counts entirely —
  // filtered in JS so a pre-migration DB (null childRows) degrades the
  // same way the admin pages do.
  const children = (childRows ?? []).filter((lot) => !lot.archived_at);
  if (children && children.length > 0) {
    // Unpublished lots stay invisible to the public even in demo/test mode:
    // drafts are reachable only by a signed-in team member. The picker page
    // itself follows the same rule — a subdivision nobody has published yet
    // (name, lot count, availability) is not public information.
    const team = await isTeamViewer();
    const masterVisible =
      property.status === "published" ||
      children.some((lot) => lot.status === "published") ||
      team;
    if (!masterVisible) notFound();
    // Every platted lot is listed so the picker matches the "X of Y lots"
    // line and the sign at the gate. Lots that aren't individually walkable
    // yet (unpublished for this viewer, corners not locked, no entrance)
    // render as non-clickable "coming soon" tiles; team members can walk
    // their drafts as soon as the geometry is ready.
    const lots: PickerLot[] = children.map((lot) => {
      const lotCorners = lot.corners ?? [];
      const geomReady =
        lotCorners.length >= 3 &&
        lotCorners.every((c) => c.locked) &&
        lot.entrance_lat !== null;
      const visible = lot.status === "published" || team;
      return {
        slug: lot.slug,
        name: i18nText(lot.name),
        acres: lot.acres === null ? null : Number(lot.acres),
        saleStatus: lot.sale_status,
        walkable: geomReady && visible,
      };
    });
    return (
      <LotPicker
        masterName={i18nText(property.name)}
        locale={await getLocale()}
        lots={lots}
        totalLots={children.length}
        availableLots={children.filter((l) => l.sale_status === "available").length}
      />
    );
  }

  if (property.entrance_lat === null || property.entrance_lng === null) {
    notFound();
  }

  const { data: corners } = await supabase
    .from("corners")
    .select("id, n, lat, lng, name, stake, stake_photo, locked")
    .eq("property_id", property.id)
    .order("n");
  // Corners reach buyers only once CAD-verified and locked (guardrail #2).
  if (!corners || corners.length < 3 || corners.some((c) => !c.locked)) notFound();

  // Phase 5 gate: a listing serves buyers only once published. Demo-mode
  // properties and generated test lots stay reachable — but only for a
  // signed-in team member; a leaked draft link resolves to nothing.
  if (property.status !== "published") {
    const teamPreview = (property.demo_mode || property.test_lot) && (await isTeamViewer());
    if (!teamPreview) notFound();
  }

  // Prospect token: attribution only (publish status is the gate). Invalid,
  // revoked or expired tokens degrade to the public link silently.
  let linkToken: string | null = null;
  if (t) {
    const { data: link } = await supabase
      .from("walk_links")
      .select("token, revoked_at, expires_at")
      .eq("property_id", property.id)
      .eq("token", t)
      // Only real prospect tokens attribute: the deterministic public token
      // must never gain meaning by being pasted into ?t=.
      .eq("kind", "prospect")
      .maybeSingle();
    if (
      link &&
      !link.revoked_at &&
      (!link.expires_at || new Date(link.expires_at).getTime() > Date.now())
    ) {
      linkToken = link.token;
    }
  }

  // Approved walkthrough clips only (guardrail #3) — newest per slot.
  const { data: approvedMedia } = await supabase
    .from("media_assets")
    .select("slot, storage_path, created_at")
    .eq("property_id", property.id)
    .eq("type", "video")
    .eq("status", "approved")
    .order("created_at", { ascending: false });
  const clipPathBySlot = new Map<string, string>();
  for (const a of approvedMedia ?? []) {
    if (!clipPathBySlot.has(a.slot)) clipPathBySlot.set(a.slot, a.storage_path);
  }

  const stakeUrls = new Map<string, string>();
  const paths = [
    // The shared example-pin stand-in renders from the app's own static
    // asset (with its "example photo" caption), so it never needs signing.
    ...corners.flatMap((c) =>
      c.stake_photo && c.stake_photo !== DEFAULT_STAKE_PHOTO_PATH ? [c.stake_photo] : [],
    ),
    ...clipPathBySlot.values(),
  ];
  if (paths.length > 0) {
    const { data: signed } = await supabase.storage
      .from("property-photos")
      .createSignedUrls(paths, 60 * 60 * 6);
    for (const s of signed ?? []) {
      if (s.signedUrl && s.path) stakeUrls.set(s.path, s.signedUrl);
    }
  }

  const clipUrl = (slot: string): string | null => {
    const p = clipPathBySlot.get(slot);
    return p ? (stakeUrls.get(p) ?? null) : null;
  };
  const cornerClips: Record<number, string> = {};
  for (const c of corners) {
    const url = clipUrl(`corner_${c.n}_approach`);
    if (url) cornerClips[c.n] = url;
  }

  // Demo is opt-in per property. Without demo_mode the walk runs live device
  // GPS and nothing else, so a stray `?demo=` on a real listing's link can
  // never swap a buyer's position for a simulation.
  const demoScenario =
    property.demo_mode && demo && demo in SCENARIOS
      ? { key: demo, ...SCENARIOS[demo]! }
      : null;

  // Lot of a master tract: the welcome screen links back to the lot picker.
  let master: { slug: string } | null = null;
  if (property.parent_id) {
    const { data: parent } = await supabase
      .from("properties")
      .select("slug")
      .eq("id", property.parent_id)
      .maybeSingle();
    if (parent) master = { slug: parent.slug };
  }

  const config: WalkConfig = {
    slug: property.slug,
    name: i18nText(property.name),
    acres: property.acres === null ? null : Number(property.acres),
    corners: corners.map((c) => ({
      id: c.id,
      n: c.n,
      lat: c.lat,
      lng: c.lng,
      name: i18nText(c.name),
      stake: i18nText(c.stake),
      stakePhotoUrl:
        c.stake_photo && c.stake_photo !== DEFAULT_STAKE_PHOTO_PATH
          ? (stakeUrls.get(c.stake_photo) ?? null)
          : null,
    })),
    entrance: { lat: property.entrance_lat, lng: property.entrance_lng },
    declinationDeg: 1.5, // Beaumont ≈ +1.5°E (2026); per-property model in Phase 6
    demo: demoScenario,
    master,
    linkToken,
    // Browser Maps keys are public by nature — only ship the one named as
    // such, so a server-named key can never leak into the client bundle.
    // Restrict it by HTTP referrer + Maps JavaScript API in Google Cloud.
    googleKey: process.env.NEXT_PUBLIC_GOOGLE_MAPS_KEY ?? null,
    mapboxToken: process.env.NEXT_PUBLIC_MAPBOX_TOKEN ?? null,
    media: {
      intro: clipUrl("intro"),
      entrance: clipUrl("entrance"),
      homesite: clipUrl("homesite"),
      corners: cornerClips,
    },
  };

  return <WalkApp config={config} />;
}
