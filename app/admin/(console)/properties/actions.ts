"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { i18nText } from "@/lib/i18n/text";
import { kmlTextFromUpload, parseKml, parseKmlMulti } from "@/lib/kml";
import { splitSubdivision, type SubdivisionLot } from "@/lib/geo/subdivision";
import {
  areaAcres,
  defaultEntrance,
  normalizeRing,
  orderCornersFromEntrance,
} from "@/lib/geo/corners";
import {
  TEST_LOT_GEOMETRY_SOURCE,
  TEST_LOT_RADIUS_FT,
  testLotEntrance,
  testLotRing,
} from "@/lib/geo/test-lot";
import type { LatLng } from "@/lib/geo/types";
import type { Database, Json } from "@/lib/supabase/database.types";

export type ActionResult = { ok: boolean; message?: string };

function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
}

export async function createProperty(
  _prev: ActionResult,
  formData: FormData,
): Promise<ActionResult> {
  const nameEn = String(formData.get("name") ?? "").trim();
  const address = String(formData.get("address") ?? "").trim();
  const county = String(formData.get("county") ?? "").trim();
  // A test lot takes a generated square instead of a CAD-verified KML, and the
  // DB trigger keeps it from ever being published.
  const testLot = formData.get("test_lot") === "on";
  if (!nameEn) return { ok: false, message: "Name is required" };

  // Assemble flow: an attached KML seeds the geometry in the same step.
  // Parse before inserting anything so a bad file never leaves a bare row.
  // A multi-polygon (master tract) KML creates the master AND its lots.
  const kmlFile = formData.get("kml");
  let parsedKml: ReturnType<typeof parseKml> | null = null;
  let subdivisionLots: SubdivisionLot[] | null = null;
  let kmlName = "";
  if (kmlFile instanceof File && kmlFile.size > 0) {
    if (testLot) {
      return { ok: false, message: "A test lot takes a generated square, not a KML" };
    }
    if (kmlFile.size > 8 * 1024 * 1024) return { ok: false, message: "KML/KMZ too large (max 8 MB)" };
    try {
      const xml = kmlTextFromUpload(new Uint8Array(await kmlFile.arrayBuffer()), kmlFile.name);
      const multi = parseKmlMulti(xml);
      kmlName = kmlFile.name;
      if (multi.polygons.length > 1) {
        subdivisionLots = splitSubdivision(multi.polygons);
      } else {
        parsedKml = parseKml(xml);
      }
    } catch (e) {
      return { ok: false, message: e instanceof Error ? e.message : "Could not parse KML" };
    }
  }

  const supabase = await createClient();
  const slug = slugify(nameEn);
  if (!slug) return { ok: false, message: "Name must contain letters or numbers" };

  const { data, error } = await supabase
    .from("properties")
    .insert({
      slug,
      name: { en: nameEn, es: "" },
      address: address || null,
      county: county || null,
      test_lot: testLot,
    })
    .select("id")
    .single();

  if (error) {
    return {
      ok: false,
      message: error.code === "23505" ? "A property with that name already exists" : error.message,
    };
  }

  if (parsedKml) {
    const applied = await applyParsedKml(supabase, data.id, parsedKml, kmlName);
    if (!applied.ok) {
      // The property exists; geometry can be retried from the Corners tab.
      return { ok: false, message: `Property created, but KML import failed: ${applied.message}` };
    }
  }

  if (subdivisionLots) {
    const created = await createLotsUnderMaster(
      supabase,
      { id: data.id, slug, nameEn, address: address || null, county: county || null },
      subdivisionLots,
      kmlFile instanceof File ? kmlFile : null,
      kmlName,
    );
    if (!created.ok) {
      return { ok: false, message: `Master created, but lot split failed: ${created.message}` };
    }
  }
  redirect(`/admin/properties/${data.id}`);
}

/**
 * Master-tract KML on an existing property: split the file into lots as
 * children of the master. The master keeps no geometry of its own — it is
 * the folder; each lot walks through the assembly pipeline individually.
 */
export async function importSubdivisionKml(
  masterId: string,
  formData: FormData,
): Promise<ActionResult> {
  const file = formData.get("kml");
  if (!(file instanceof File) || file.size === 0)
    return { ok: false, message: "Choose a .kml or .kmz file" };
  if (file.size > 8 * 1024 * 1024) return { ok: false, message: "KML/KMZ too large (max 8 MB)" };

  let lots: SubdivisionLot[];
  try {
    const multi = parseKmlMulti(
      kmlTextFromUpload(new Uint8Array(await file.arrayBuffer()), file.name),
    );
    if (multi.polygons.length < 2) {
      return {
        ok: false,
        message: "This KML has a single boundary — import it on the Corners tab instead.",
      };
    }
    lots = splitSubdivision(multi.polygons);
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not parse KML" };
  }

  const supabase = await createClient();
  const { data: master, error: masterError } = await supabase
    .from("properties")
    .select("id, slug, name, address, county, parent_id")
    .eq("id", masterId)
    .maybeSingle();
  if (masterError) {
    return {
      ok: false,
      message: /parent_id/.test(masterError.message)
        ? "The property-hierarchy migration (20260924100000) has not reached the database yet — run the DB push workflow, then retry."
        : masterError.message,
    };
  }
  if (!master) return { ok: false, message: "Property not found" };
  if (master.parent_id) {
    return { ok: false, message: "This property is a lot — masters hold the subdivision KML." };
  }
  const { count: existing } = await supabase
    .from("properties")
    .select("id", { count: "exact", head: true })
    .eq("parent_id", masterId);
  if ((existing ?? 0) > 0) {
    return {
      ok: false,
      message: "This master already has lots. Delete them first to re-import the subdivision.",
    };
  }

  const nameEn =
    typeof master.name === "object" && master.name !== null
      ? String((master.name as Record<string, unknown>).en ?? master.slug)
      : master.slug;
  const result = await createLotsUnderMaster(
    supabase,
    { id: master.id, slug: master.slug, nameEn, address: master.address, county: master.county },
    lots,
    file,
    file.name,
  );
  if (result.ok) revalidatePath(`/admin/properties/${masterId}`);
  return result;
}

/** Create child lot properties (+ geometry) and file the master KML in Documents. */
async function createLotsUnderMaster(
  supabase: Awaited<ReturnType<typeof createClient>>,
  master: { id: string; slug: string; nameEn: string; address: string | null; county: string | null },
  lots: SubdivisionLot[],
  file: File | null,
  fileName: string,
): Promise<ActionResult> {
  for (const lot of lots) {
    const lotLabel = lot.name?.trim() || `Lot ${lot.n}`;
    const { data: child, error } = await supabase
      .from("properties")
      .insert({
        slug: `${master.slug}-lot-${lot.n}`,
        name: { en: `${master.nameEn} — ${lotLabel}`, es: "" },
        address: master.address,
        county: master.county,
        parent_id: master.id,
        // Plat order; the Lots table can reorder or re-sort by name later.
        sort_order: lot.n,
      })
      .select("id")
      .single();
    if (error) {
      if (/parent_id/.test(error.message)) {
        return {
          ok: false,
          message:
            "The property-hierarchy migration (20260924100000) has not reached the database yet — run the DB push workflow, then retry.",
        };
      }
      return {
        ok: false,
        message:
          error.code === "23505"
            ? `Lot ${lot.n}: slug ${master.slug}-lot-${lot.n} already exists`
            : `Lot ${lot.n}: ${error.message}`,
      };
    }
    const applied = await applyParsedKml(
      supabase,
      child.id,
      { name: `lot ${lot.n}`, description: null, ring: lot.ring, point: null },
      fileName,
    );
    if (!applied.ok) return { ok: false, message: `Lot ${lot.n}: ${applied.message}` };
  }

  // Master totals + audit; the source file lands in the master's Documents.
  const totalAcres = Math.round(lots.reduce((s, l) => s + l.acres, 0) * 100) / 100;
  // A manually typed master acreage (platted figure) survives the re-import.
  await supabase
    .from("properties")
    .update({ acres: totalAcres })
    .eq("id", master.id)
    .eq("acres_manual", false);
  if (file) {
    const safeName = fileName.replace(/[^a-zA-Z0-9._-]/g, "_");
    const { error: upError } = await supabase.storage
      .from("property-photos")
      .upload(`${master.id}/documents/${safeName}`, await file.arrayBuffer(), {
        upsert: true,
        contentType: "application/vnd.google-earth.kml+xml",
      });
    if (!upError) {
      await supabase.rpc("write_audit", {
        p_action: "document_uploaded",
        p_property_id: master.id,
        p_detail: { path: `${master.id}/documents/${safeName}` },
      });
    }
  }
  await supabase.rpc("write_audit", {
    p_action: "subdivision_imported",
    p_property_id: master.id,
    p_detail: {
      file: fileName,
      lots: lots.length,
      acres: totalAcres,
      pruned: lots.reduce((s, l) => s + l.prunedVertices, 0),
    },
  });
  revalidatePath("/admin/properties");
  return { ok: true };
}

/** Apply parsed KML geometry to a property (shared by create + Corners tab). */
/**
 * Default bilingual corner name (Alton, Nov 2026): every corner is born
 * "Corner N" / "Esquina N" instead of blank, so the Content tab and buyer
 * HUD carry real text from day one. Existing wording always wins.
 */
function defaultCornerName(
  n: number,
  existing?: { en?: unknown; es?: unknown } | null,
): { en: string; es: string } {
  const en = typeof existing?.en === "string" ? existing.en.trim() : "";
  const es = typeof existing?.es === "string" ? existing.es.trim() : "";
  return { en: en || `Corner ${n}`, es: es || `Esquina ${n}` };
}

async function applyParsedKml(
  supabase: Awaited<ReturnType<typeof createClient>>,
  propertyId: string,
  parsed: ReturnType<typeof parseKml>,
  fileName: string,
): Promise<ActionResult> {
  const ring = normalizeRing(parsed.ring);
  const entrance = defaultEntrance(ring);
  const ordered = orderCornersFromEntrance(ring, entrance);
  const acres = Math.round(areaAcres(ring) * 100) / 100;

  const boundary: Json = {
    type: "Polygon",
    coordinates: [
      [...ordered, ordered[0]!].map((p) => [p.lng, p.lat] as unknown as Json),
    ],
  } as unknown as Json;

  // The geometry calculation is the DEFAULT acreage; once the team has typed
  // the platted figure (acres_manual), a re-import never overwrites it.
  const { data: existing } = await supabase
    .from("properties")
    .select("acres_manual")
    .eq("id", propertyId)
    .maybeSingle();
  const keepManualAcres = existing?.acres_manual === true;

  const { error: propError } = await supabase
    .from("properties")
    .update({
      boundary,
      ...(keepManualAcres ? {} : { acres }),
      entrance_lat: entrance.lat,
      entrance_lng: entrance.lng,
      geometry_source: `${fileName} · ${parsed.name ?? "KML polygon"}`,
    })
    .eq("id", propertyId);
  if (propError) return { ok: false, message: propError.message };

  const { error: delError } = await supabase
    .from("corners")
    .delete()
    .eq("property_id", propertyId);
  if (delError) return { ok: false, message: delError.message };

  const { error: insError } = await supabase.from("corners").insert(
    ordered.map((p, i) => ({
      property_id: propertyId,
      n: i + 1,
      lat: p.lat,
      lng: p.lng,
      name: defaultCornerName(i + 1),
    })),
  );
  if (insError) return { ok: false, message: insError.message };

  await supabase.rpc("write_audit", {
    p_action: "kml_imported",
    p_property_id: propertyId,
    p_detail: { file: fileName, corners: ordered.length },
  });
  return { ok: true };
}

/**
 * KML import (guardrail #2): boundary polygon + corners numbered clockwise
 * from the entrance. Replaces any existing unlocked geometry; refuses to touch
 * locked corners.
 */
export async function importKml(
  propertyId: string,
  formData: FormData,
): Promise<ActionResult> {
  const file = formData.get("kml");
  if (!(file instanceof File) || file.size === 0) {
    return { ok: false, message: "Choose a .kml or .kmz file" };
  }
  if (file.size > 8 * 1024 * 1024) {
    return { ok: false, message: "KML/KMZ too large (max 8 MB)" };
  }

  let parsed;
  try {
    parsed = parseKml(kmlTextFromUpload(new Uint8Array(await file.arrayBuffer()), file.name));
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : "Could not parse KML" };
  }

  const supabase = await createClient();

  const { data: existing, error: existingError } = await supabase
    .from("corners")
    .select("id, locked")
    .eq("property_id", propertyId);
  if (existingError) return { ok: false, message: existingError.message };
  if (existing.some((c) => c.locked)) {
    return {
      ok: false,
      message: "Corners are locked. Unlock (admin) before re-importing geometry.",
    };
  }

  const applied = await applyParsedKml(supabase, propertyId, parsed, file.name);
  if (!applied.ok) return applied;

  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/** Move the entrance to a clicked point; corner numbering re-derives. */
export async function moveEntrance(
  propertyId: string,
  entrance: LatLng,
): Promise<ActionResult> {
  const supabase = await createClient();

  const { data: corners, error } = await supabase
    .from("corners")
    .select("id, n, lat, lng, name, stake, approach_photo, stake_photo, locked")
    .eq("property_id", propertyId)
    .order("n");
  if (error) return { ok: false, message: error.message };
  if (corners.length < 3) return { ok: false, message: "Import a KML first" };
  if (corners.some((c) => c.locked)) {
    return { ok: false, message: "Corners are locked. Unlock (admin) before renumbering." };
  }

  const ring = corners.map((c) => ({ lat: c.lat, lng: c.lng }));
  const ordered = orderCornersFromEntrance(ring, entrance);

  // Renumber: map each existing corner row to its new position so names,
  // stake text and photos travel with the physical corner.
  const byKey = new Map(corners.map((c) => [`${c.lat},${c.lng}`, c]));
  const { error: delError } = await supabase
    .from("corners")
    .delete()
    .eq("property_id", propertyId);
  if (delError) return { ok: false, message: delError.message };

  const { error: insError } = await supabase.from("corners").insert(
    ordered.map((p, i) => {
      const old = byKey.get(`${p.lat},${p.lng}`);
      return {
        property_id: propertyId,
        n: i + 1,
        lat: p.lat,
        lng: p.lng,
        // A renumbered corner keeps its wording; blanks get the new default
        // for the NEW position.
        name: defaultCornerName(i + 1, old?.name as { en?: string; es?: string } | null),
        stake: old?.stake ?? { en: "", es: "" },
        approach_photo: old?.approach_photo ?? null,
        stake_photo: old?.stake_photo ?? null,
      };
    }),
  );
  if (insError) return { ok: false, message: insError.message };

  const { error: entError } = await supabase
    .from("properties")
    .update({ entrance_lat: entrance.lat, entrance_lng: entrance.lng })
    .eq("id", propertyId);
  if (entError) return { ok: false, message: entError.message };

  await supabase.rpc("write_audit", {
    p_action: "entrance_moved",
    p_property_id: propertyId,
    p_detail: { lat: entrance.lat, lng: entrance.lng },
  });

  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/** Lock all corners (CAD-verified). */
export async function lockCorners(propertyId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("corners")
    .update({ locked: true })
    .eq("property_id", propertyId)
    .eq("locked", false);
  if (error) return { ok: false, message: error.message };
  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/** Unlock corners for adjustment — any team member; the DB trigger logs it. */
export async function unlockCorners(propertyId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("corners")
    .update({ locked: false })
    .eq("property_id", propertyId)
    .eq("locked", true);
  if (error) {
    return {
      ok: false,
      // Deploy-before-db-push gap: the old trigger still enforces admin-only.
      message: error.message.includes("admin_only")
        ? "The database still enforces admin-only unlock — run the DB push workflow (migration 20261029120000), then retry."
        : error.message,
    };
  }
  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/** Drag-to-adjust a single (unlocked) corner. */
export async function moveCorner(
  cornerId: string,
  propertyId: string,
  lat: number,
  lng: number,
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("corners")
    .update({ lat, lng })
    .eq("id", cornerId);
  if (error) {
    return {
      ok: false,
      message: error.message.includes("corner_locked")
        ? "That corner is locked. Unlock before moving it."
        : error.message,
    };
  }
  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/**
 * Demo mode. Off means the buyer walk runs live device GPS and nothing else —
 * a `?demo=` on the link is ignored. On means the Demo tab's simulated-walk
 * scenarios run, which is how the pilot property has always behaved.
 */
export async function setDemoMode(
  propertyId: string,
  demoMode: boolean,
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("properties")
    .update({ demo_mode: demoMode })
    .eq("id", propertyId);
  if (error) return { ok: false, message: error.message };
  // Audit comes from the DB trigger (guard_property_update), which also
  // covers flips that bypass this action — no second write here.
  revalidatePath("/admin/properties");
  // "layout" so the nested Demo tab re-renders too — the scenario launchers
  // are server-rendered off this flag, and a page-scoped revalidate would
  // leave them stale until a manual reload.
  revalidatePath(`/admin/properties/${propertyId}`, "layout");
  return { ok: true };
}

/**
 * Drop a generated test square on a clicked point — the live-GPS field test
 * target. Refuses on anything but a property already marked `test_lot`, so
 * CAD-verified geometry can never be overwritten by a generated square, and
 * refuses while corners are locked, like every other geometry edit.
 */
export async function placeTestLot(
  propertyId: string,
  center: LatLng,
): Promise<ActionResult> {
  const supabase = await createClient();

  const { data: property, error: propFindError } = await supabase
    .from("properties")
    .select("id, test_lot")
    .eq("id", propertyId)
    .maybeSingle();
  if (propFindError) return { ok: false, message: propFindError.message };
  if (!property) return { ok: false, message: "Property not found" };
  if (!property.test_lot) {
    return {
      ok: false,
      message:
        "Only a test lot can take a generated square. Real corners come from a CAD-verified KML.",
    };
  }

  const { data: existing, error: existingError } = await supabase
    .from("corners")
    .select("id, locked")
    .eq("property_id", propertyId);
  if (existingError) return { ok: false, message: existingError.message };
  if (existing.some((c) => c.locked)) {
    return {
      ok: false,
      message: "Corners are locked. Unlock before moving the test square.",
    };
  }

  const ring = testLotRing(center, TEST_LOT_RADIUS_FT);
  const entrance = testLotEntrance(ring);
  const acres = Math.round(areaAcres(ring) * 100) / 100;

  const boundary: Json = {
    type: "Polygon",
    coordinates: [
      [...ring, ring[0]!].map((p) => [p.lng, p.lat] as unknown as Json),
    ],
  } as unknown as Json;

  const { error: propError } = await supabase
    .from("properties")
    .update({
      boundary,
      acres,
      entrance_lat: entrance.lat,
      entrance_lng: entrance.lng,
      geometry_source: TEST_LOT_GEOMETRY_SOURCE,
    })
    .eq("id", propertyId);
  if (propError) return { ok: false, message: propError.message };

  const { error: delError } = await supabase
    .from("corners")
    .delete()
    .eq("property_id", propertyId);
  if (delError) return { ok: false, message: delError.message };

  const { error: insError } = await supabase.from("corners").insert(
    ring.map((p, i) => ({
      property_id: propertyId,
      n: i + 1,
      lat: p.lat,
      lng: p.lng,
      name: defaultCornerName(i + 1),
    })),
  );
  if (insError) return { ok: false, message: insError.message };

  await supabase.rpc("write_audit", {
    p_action: "test_lot_placed",
    p_property_id: propertyId,
    p_detail: { lat: center.lat, lng: center.lng, radiusFt: TEST_LOT_RADIUS_FT },
  });

  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/**
 * Bulk edit shared attributes across every lot of a master. Empty fields
 * are left unchanged; only the lots are touched, never the master row.
 * Each attribute stays individually editable on the lot afterwards.
 */
export async function updateAllLots(
  masterId: string,
  formData: FormData,
): Promise<ActionResult> {
  const address = String(formData.get("address") ?? "").trim();
  const county = String(formData.get("county") ?? "").trim();
  const sale = String(formData.get("sale_status") ?? "");
  const demo = String(formData.get("demo_mode") ?? "");

  const patch: Database["public"]["Tables"]["properties"]["Update"] = {};
  if (address) patch.address = address;
  if (county) patch.county = county;
  if (sale === "available" || sale === "under_contract" || sale === "sold") {
    patch.sale_status = sale;
  }
  if (demo === "on") patch.demo_mode = true;
  if (demo === "off") patch.demo_mode = false;
  if (Object.keys(patch).length === 0) {
    return { ok: false, message: "Nothing to apply — set at least one field." };
  }

  const supabase = await createClient();
  const { data: lots, error } = await supabase
    .from("properties")
    .update(patch)
    .eq("parent_id", masterId)
    .select("id");
  if (error) return { ok: false, message: error.message };
  if (!lots || lots.length === 0) return { ok: false, message: "This property has no lots." };

  await supabase.rpc("write_audit", {
    p_action: "lots_bulk_updated",
    p_property_id: masterId,
    p_detail: { fields: Object.keys(patch), lots: lots.length },
  });
  revalidatePath("/admin/properties");
  revalidatePath(`/admin/properties/${masterId}`);
  // Each lot's own pages pick up the new flags on navigation.
  for (const lot of lots) revalidatePath(`/admin/properties/${lot.id}`);
  return { ok: true, message: `Applied to ${lots.length} lots.` };
}

/** Notate the lot's sale state: available | under_contract | sold. */
export async function setSaleStatus(
  propertyId: string,
  saleStatus: "available" | "under_contract" | "sold",
): Promise<ActionResult> {
  const supabase = await createClient();
  const { error } = await supabase
    .from("properties")
    .update({ sale_status: saleStatus })
    .eq("id", propertyId);
  if (error) return { ok: false, message: error.message };
  await supabase.rpc("write_audit", {
    p_action: "sale_status_changed",
    p_property_id: propertyId,
    p_detail: { to: saleStatus },
  });
  revalidatePath("/admin/properties");
  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/**
 * Delete a property outright (admin only — RLS enforces it; for editors the
 * delete matches zero rows). Cascades take the corners, media rows, links and
 * demo scenarios; uploaded photos are removed from Storage via service role.
 */
export async function deleteProperty(propertyId: string): Promise<ActionResult> {
  const supabase = await createClient();

  const { data: property, error: findError } = await supabase
    .from("properties")
    .select("id, slug")
    .eq("id", propertyId)
    .maybeSingle();
  if (findError) return { ok: false, message: findError.message };
  if (!property) return { ok: false, message: "Property not found" };

  // A master takes its lots with it — deleting the folder deletes the
  // contents. The DB's on-delete-set-null stays as the backstop only.
  const { data: lots } = await supabase
    .from("properties")
    .select("id, slug")
    .eq("parent_id", propertyId);
  if (lots && lots.length > 0) {
    const { count: lotCount, error: lotError } = await supabase
      .from("properties")
      .delete({ count: "exact" })
      .eq("parent_id", propertyId);
    if (lotError) return { ok: false, message: lotError.message };
    if (!lotCount) {
      return { ok: false, message: "Only an admin can delete a property" };
    }
  }

  const { count, error } = await supabase
    .from("properties")
    .delete({ count: "exact" })
    .eq("id", propertyId);
  if (error) return { ok: false, message: error.message };
  if (!count) {
    return { ok: false, message: "Only an admin can delete a property" };
  }

  // Best-effort storage cleanup; rows are already gone.
  try {
    const { createAdminClient } = await import("@/lib/supabase/admin");
    const admin = createAdminClient();
    const paths: string[] = [];
    for (const id of [propertyId, ...(lots ?? []).map((l) => l.id)]) {
      for (const folder of [`${id}/corners`, `${id}/property`, `${id}/documents`, `${id}/uploads`]) {
        const { data: files } = await admin.storage.from("property-photos").list(folder);
        for (const f of files ?? []) paths.push(`${folder}/${f.name}`);
      }
    }
    if (paths.length > 0) {
      await admin.storage.from("property-photos").remove(paths);
    }
  } catch {
    // photos become orphans at worst; nothing user-facing breaks
  }

  await supabase.rpc("write_audit", {
    p_action: "property_deleted",
    p_property_id: propertyId,
    p_detail: {
      slug: property.slug,
      lots: (lots ?? []).length > 0 ? (lots ?? []).map((l) => l.slug) : undefined,
    },
  });

  revalidatePath("/admin/properties");
  redirect("/admin/properties");
}

/**
 * Duplicate a property (typically a lot of a master): same geometry and
 * content as a fresh DRAFT sibling. Corners copy UNLOCKED — "locked" means
 * CAD-verified through the audited lock step, which a copy has not been —
 * and nothing property-scoped that can't be true of two listings at once
 * comes along: no photos, media, links, Monday pin, publish state.
 */
export async function duplicateProperty(
  propertyId: string,
): Promise<ActionResult & { newId?: string }> {
  const supabase = await createClient();

  const { data: src } = await supabase
    .from("properties")
    .select(
      "slug, name, address, county, parent_id, acres, entrance_lat, entrance_lng, boundary, geometry_source, media_brief, test_lot",
    )
    .eq("id", propertyId)
    .maybeSingle();
  if (!src) return { ok: false, message: "Property not found" };

  // First free slug: <src>-copy, then -copy-2, -copy-3…
  let slug = `${src.slug}-copy`;
  for (let i = 2; i <= 50; i++) {
    const { data: taken } = await supabase
      .from("properties")
      .select("id")
      .eq("slug", slug)
      .maybeSingle();
    if (!taken) break;
    slug = `${src.slug}-copy-${i}`;
  }

  // A copy sorts to the end of its master's lot list.
  let sortOrder = 0;
  if (src.parent_id) {
    const { data: siblings } = await supabase
      .from("properties")
      .select("sort_order")
      .eq("parent_id", src.parent_id)
      .order("sort_order", { ascending: false })
      .limit(1);
    sortOrder = (siblings?.[0]?.sort_order ?? 0) + 1;
  }

  const srcName = i18nText(src.name);
  const { data: created, error } = await supabase
    .from("properties")
    .insert({
      slug,
      name: {
        en: srcName.en ? `${srcName.en} (copy)` : slug,
        es: srcName.es ? `${srcName.es} (copia)` : "",
      },
      address: src.address,
      county: src.county,
      parent_id: src.parent_id,
      acres: src.acres,
      entrance_lat: src.entrance_lat,
      entrance_lng: src.entrance_lng,
      boundary: src.boundary,
      geometry_source: src.geometry_source,
      media_brief: src.media_brief,
      test_lot: src.test_lot,
      sort_order: sortOrder,
      // Fresh start by design: draft, unreviewed Spanish, available, no demo.
    })
    .select("id")
    .single();
  if (error || !created) return { ok: false, message: error?.message ?? "Duplicate failed" };

  const { data: corners } = await supabase
    .from("corners")
    .select("n, lat, lng, name, stake")
    .eq("property_id", propertyId)
    .order("n");
  if (corners && corners.length > 0) {
    const { error: cornersError } = await supabase.from("corners").insert(
      corners.map((c) => ({
        property_id: created.id,
        n: c.n,
        lat: c.lat,
        lng: c.lng,
        name: defaultCornerName(c.n, c.name as { en?: string; es?: string } | null),
        stake: c.stake as never,
        locked: false,
      })),
    );
    if (cornersError) {
      return { ok: false, message: `Duplicated, but corners failed: ${cornersError.message}` };
    }
  }

  await supabase.rpc("write_audit", {
    p_action: "property_duplicated",
    p_property_id: created.id,
    p_detail: { from: src.slug, slug },
  });

  if (src.parent_id) revalidatePath(`/admin/properties/${src.parent_id}`);
  revalidatePath("/admin/properties");
  return { ok: true, newId: created.id };
}

/**
 * Override a property's acreage. Imported geometry only approximates the
 * surveyed plat (drawn rings, right-of-way, projection) — the plat number
 * is the one buyers and contracts see, so it wins when the team enters it.
 */
export async function updateAcres(propertyId: string, acres: number): Promise<ActionResult> {
  if (!Number.isFinite(acres) || acres <= 0 || acres > 100000) {
    return { ok: false, message: "Enter the acreage as a number above zero" };
  }
  const rounded = Math.round(acres * 100) / 100;
  const supabase = await createClient();
  const { data: before } = await supabase
    .from("properties")
    .select("acres, parent_id")
    .eq("id", propertyId)
    .maybeSingle();
  if (!before) return { ok: false, message: "Property not found" };

  // acres_manual makes the typed figure sticky: the survey-geometry
  // calculation stays the default, but re-imports stop overwriting it.
  const { error } = await supabase
    .from("properties")
    .update({ acres: rounded, acres_manual: true })
    .eq("id", propertyId);
  if (error) return { ok: false, message: error.message };

  await supabase.rpc("write_audit", {
    p_action: "acres_changed",
    p_property_id: propertyId,
    p_detail: { from: before.acres === null ? null : Number(before.acres), to: rounded },
  });

  if (before.parent_id) revalidatePath(`/admin/properties/${before.parent_id}`);
  revalidatePath(`/admin/properties/${propertyId}`);
  return { ok: true };
}

/**
 * Archive / unarchive a sold property: out of the daily list and off the
 * buyer side, with every stat and lead kept viewable. Reversible, so it's
 * a team action (unlike delete); audited. A master takes its lots along
 * both ways.
 */
export async function setArchived(
  propertyId: string,
  archived: boolean,
): Promise<ActionResult> {
  const supabase = await createClient();
  const archivedAt = archived ? new Date().toISOString() : null;

  const { error } = await supabase
    .from("properties")
    .update({ archived_at: archivedAt })
    .eq("id", propertyId);
  if (error) {
    return {
      ok: false,
      // Deploy-before-db-push gap: the column isn't on the hosted DB yet.
      message: /archived_at/.test(error.message)
        ? "The archive migration (20261103150000) has not reached the database yet — run the DB push workflow, then retry."
        : error.message,
    };
  }
  const { error: childError } = await supabase
    .from("properties")
    .update({ archived_at: archivedAt })
    .eq("parent_id", propertyId);
  if (childError) return { ok: false, message: childError.message };

  await supabase.rpc("write_audit", {
    p_action: archived ? "property_archived" : "property_unarchived",
    p_property_id: propertyId,
  });

  revalidatePath("/admin/properties");
  revalidatePath(`/admin/properties/${propertyId}`, "layout");
  return { ok: true };
}

/** A master's lots in display order, resequenced 1..n. */
async function lotSequence(
  supabase: Awaited<ReturnType<typeof createClient>>,
  masterId: string,
) {
  const { data: lots } = await supabase
    .from("properties")
    .select("id, name, slug, sort_order, created_at")
    .eq("parent_id", masterId)
    .order("sort_order")
    .order("created_at");
  return lots ?? null;
}

async function writeLotOrder(
  supabase: Awaited<ReturnType<typeof createClient>>,
  masterId: string,
  orderedIds: string[],
): Promise<ActionResult> {
  for (let i = 0; i < orderedIds.length; i++) {
    const { error } = await supabase
      .from("properties")
      .update({ sort_order: i + 1 })
      .eq("id", orderedIds[i]!);
    if (error) return { ok: false, message: error.message };
  }
  revalidatePath(`/admin/properties/${masterId}`);
  return { ok: true };
}

/** Move a lot one step up or down in its master's display order. */
export async function moveLot(
  masterId: string,
  lotId: string,
  direction: "up" | "down",
): Promise<ActionResult> {
  const supabase = await createClient();
  const lots = await lotSequence(supabase, masterId);
  if (!lots || lots.length === 0) return { ok: false, message: "No lots found" };

  const ids = lots.map((l) => l.id);
  const index = ids.indexOf(lotId);
  if (index === -1) return { ok: false, message: "Lot not found under this master" };
  const target = direction === "up" ? index - 1 : index + 1;
  if (target < 0 || target >= ids.length) return { ok: true }; // already at the edge

  [ids[index], ids[target]] = [ids[target]!, ids[index]!];
  return writeLotOrder(supabase, masterId, ids);
}

/**
 * Re-sort a master's lots by name (natural order, so "Lot 2" sorts before
 * "Lot 10") — the one-click fix when imported numbering ran the wrong way
 * and the lots were renamed afterwards.
 */
export async function sortLotsByName(masterId: string): Promise<ActionResult> {
  const supabase = await createClient();
  const lots = await lotSequence(supabase, masterId);
  if (!lots || lots.length === 0) return { ok: false, message: "No lots found" };

  const sorted = [...lots].sort((a, b) =>
    (i18nText(a.name).en || a.slug).localeCompare(i18nText(b.name).en || b.slug, "en", {
      numeric: true,
      sensitivity: "base",
    }),
  );
  const result = await writeLotOrder(supabase, masterId, sorted.map((l) => l.id));
  if (result.ok) {
    await supabase.rpc("write_audit", {
      p_action: "lots_resorted",
      p_property_id: masterId,
      p_detail: { by: "name", lots: sorted.length },
    });
  }
  return result;
}
