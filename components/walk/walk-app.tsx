"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import dynamic from "next/dynamic";
import Image from "next/image";
import { ArrowLeft, HelpCircle, Map as MapIcon, Compass } from "lucide-react";
import { Button } from "@/components/ui/button";
import { LanguageToggle } from "@/components/walk/language-toggle";
import { bearingDeg } from "@/lib/geo/bearing";
import { signedDistanceToPolygon } from "@/lib/geo/polygon";
import { centroid, distanceFt, makeProjection } from "@/lib/geo/project";
import type { PointFt } from "@/lib/geo/types";
import {
  createArrival,
  stepArrival,
  type ArrivalState,
} from "@/lib/hud/arrival";
import {
  createBoundary,
  stepBoundary,
  type BoundaryState,
} from "@/lib/hud/boundary";
import {
  createPositionFilter,
  stepPositionFilter,
  type PositionFilterState,
} from "@/lib/hud/filters";
import { formatFeet, shouldUpdateDistance } from "@/lib/hud/format";
import { continuousRotation, normalize, stepHeading } from "@/lib/hud/heading";
import {
  playArrivalTone,
  playRetargetTone,
  unlockAudio,
  vibrateArrival,
} from "@/lib/walk/audio";
import { createWalkLogger, type WalkLogger } from "@/lib/walk/events";
import {
  createDemoSource,
  createSensorSource,
  type WalkSource,
} from "@/lib/walk/source";
import { hasPreviewMedia, type WalkConfig } from "@/lib/walk/types";
import {
  ArrowRing,
  CornerStrip,
  DistanceReadout,
  StatusLine,
} from "./hud-parts";
import {
  ArrivalCard,
  BoundaryBanner,
  HelpSheet,
  PickerSheet,
  TermsSheet,
} from "./sheets";
import { ExitFeedback } from "./exit-feedback";
import { ShareWalk } from "./share-walk";

// Heavy or later-screen components load on demand so the welcome screen ships
// (and executes) less JS on a phone — the Lighthouse gate watches this.
const IntroOverlay = dynamic(
  () => import("./media").then((m) => m.IntroOverlay),
  { ssr: false },
);
const PreviewSheet = dynamic(
  () => import("./media").then((m) => m.PreviewSheet),
  { ssr: false },
);
const GoogleMiniMap = dynamic(
  () => import("./google-mini-map").then((m) => m.GoogleMiniMap),
  { ssr: false },
);
const MiniMap = dynamic(() => import("./mini-map").then((m) => m.MiniMap), {
  ssr: false,
});
const InterestCard = dynamic(
  () => import("./interest-card").then((m) => m.InterestCard),
  { ssr: false },
);
const SwipeInterest = dynamic(
  () => import("./swipe-interest").then((m) => m.SwipeInterest),
  { ssr: false },
);
const DemoTray = dynamic(() => import("./demo-tray").then((m) => m.DemoTray), {
  ssr: false,
});
const TutorialOverlay = dynamic(
  () => import("./tutorial-overlay").then((m) => m.TutorialOverlay),
  { ssr: false },
);

type Screen =
  | "welcome"
  | "tutorial"
  | "intro"
  | "permission"
  | "denied"
  | "settings"
  | "hud"
  | "done";

const TUTORIAL_SEEN_KEY = "gw-tutorial-seen";

type Machine = {
  posFilter: PositionFilterState;
  fixLocal: PointFt | null;
  rawLocal: PointFt | null;
  headingDeg: number | null;
  rotation: number;
  arrivals: Map<string, ArrivalState>;
  boundary: BoundaryState;
  lastFixAtMs: number | null;
  lastHeadingAtMs: number | null;
  weakSinceMs: number | null;
  weak: boolean;
  lost: boolean;
  courseMode: boolean;
  compassUnreliable: boolean;
  lastDistDisplayMs: number | null;
  startedAtMs: number | null;
  cornerStartedAtMs: number | null;
  /** Heatmap sampling throttle (≤1 per 30 s, ≤200 per session). */
  lastPosSampleMs?: number;
  posSamples?: number;
};

export function WalkApp({ config }: { config: WalkConfig }) {
  const t = useTranslations();
  const locale = useLocale();

  const geo = useMemo(() => {
    const ring = config.corners.map((c) => ({ lat: c.lat, lng: c.lng }));
    const proj = makeProjection(centroid(ring));
    const cornerLocal = new Map(
      config.corners.map((c) => [
        c.id,
        proj.toLocal({ lat: c.lat, lng: c.lng }),
      ]),
    );
    return {
      proj,
      cornerLocal,
      ringLocal: config.corners.map((c) => cornerLocal.get(c.id)!),
      entranceLocal: proj.toLocal(config.entrance),
    };
  }, [config]);

  const machine = useRef<Machine>({
    posFilter: createPositionFilter(),
    fixLocal: null,
    rawLocal: null,
    headingDeg: null,
    rotation: 0,
    arrivals: new Map(),
    boundary: createBoundary(),
    lastFixAtMs: null,
    lastHeadingAtMs: null,
    weakSinceMs: null,
    weak: false,
    lost: false,
    courseMode: false,
    compassUnreliable: false,
    lastDistDisplayMs: null,
    startedAtMs: null,
    cornerStartedAtMs: null,
  });

  const [screen, setScreen] = useState<Screen>("welcome");
  const [view, setView] = useState<"compass" | "map">("compass");
  const [trackedId, setTrackedId] = useState<string | null>(null);
  const [foundIds, setFoundIds] = useState<ReadonlySet<string>>(new Set());
  const [foundSeconds, setFoundSeconds] = useState<ReadonlyMap<number, number>>(
    new Map(),
  );
  const [distances, setDistances] = useState<ReadonlyMap<string, number>>(
    new Map(),
  );
  const [distFeet, setDistFeet] = useState<number | null>(null);
  const [rotation, setRotation] = useState(0);
  // Heading for the mini-map's direction wedge: throttled copy of
  // machine.headingDeg, so 60 Hz compass events don't re-render the map.
  const [headingDegState, setHeadingDegState] = useState<number | null>(null);
  const headingPushRef = useRef<{ t: number; v: number | null }>({
    t: 0,
    v: null,
  });
  const [statusKey, setStatusKey] = useState<string | null>(null);
  const [buyerPoint, setBuyerPoint] = useState<PointFt | null>(null);
  const [arrivalFor, setArrivalFor] = useState<string | null>(null);
  const [boundaryVisible, setBoundaryVisible] = useState(false);
  const boundaryDismissedFor = useRef<string | null>(null);
  const [showPicker, setShowPicker] = useState(false);
  const [showHelp, setShowHelp] = useState(false);
  const [showPreview, setShowPreview] = useState(false);
  const [showTerms, setShowTerms] = useState(false);
  const [totalSeconds, setTotalSeconds] = useState(0);

  const trackedRef = useRef<string | null>(null);
  const foundRef = useRef<Set<string>>(new Set());
  const stopRef = useRef<(() => void) | null>(null);
  const loggerRef = useRef<WalkLogger | null>(null);

  // Telemetry (HUD spec §11) — batched, offline-queued, never blocking.
  useEffect(() => {
    const logger = createWalkLogger({
      slug: config.slug,
      locale,
      demoKey: config.demo?.key ?? null,
      linkToken: config.linkToken,
    });
    loggerRef.current = logger;
    logger.log("walk_opened");
    return () => logger.stop();
  }, [config.slug, config.demo, config.linkToken, locale]);

  const source = useMemo<WalkSource>(() => {
    if (config.demo) {
      return createDemoSource(
        config.demo,
        config.corners.map((c) => ({ lat: c.lat, lng: c.lng })),
        config.entrance,
      );
    }
    return createSensorSource(config.declinationDeg);
  }, [config]);

  const trackedCorner = config.corners.find((c) => c.id === trackedId) ?? null;
  const nearestUnfoundId = useMemo(() => {
    let best: string | null = null;
    let bestDist = Infinity;
    for (const c of config.corners) {
      if (foundIds.has(c.id)) continue;
      const d = distances.get(c.id) ?? Infinity;
      if (d < bestDist) {
        bestDist = d;
        best = c.id;
      }
    }
    return best;
  }, [config.corners, foundIds, distances]);

  const updateStatus = useCallback(() => {
    const m = machine.current;
    const trackedArrived =
      trackedRef.current !== null && foundRef.current.has(trackedRef.current);
    setStatusKey(
      m.lost
        ? "gpsLost"
        : m.weak
          ? "gpsWeak"
          : m.compassUnreliable
            ? "calibrate"
            : m.courseMode && (m.headingDeg === null || m.lost)
              ? "courseMode"
              : trackedArrived
                ? "here"
                : null,
    );
  }, []);

  const pushHeading = useCallback(() => {
    const m = machine.current;
    const last = headingPushRef.current;
    const now = Date.now();
    if (m.headingDeg === null) {
      if (last.v !== null) {
        last.v = null;
        setHeadingDegState(null);
      }
      return;
    }
    if (
      last.v === null ||
      (now - last.t >= 200 && Math.abs(normalize(m.headingDeg - last.v)) >= 2)
    ) {
      last.t = now;
      last.v = m.headingDeg;
      setHeadingDegState(m.headingDeg);
    }
  }, []);

  const updateArrow = useCallback(() => {
    const m = machine.current;
    const target = trackedRef.current
      ? geo.cornerLocal.get(trackedRef.current)
      : null;
    if (!m.fixLocal || !target || m.headingDeg === null) return;
    const bearing = bearingDeg(m.fixLocal, target);
    m.rotation = continuousRotation(
      m.rotation,
      normalize(bearing - m.headingDeg),
    );
    setRotation(m.rotation);
  }, [geo]);

  const track = useCallback(
    (id: string, silent = false) => {
      trackedRef.current = id;
      setTrackedId(id);
      machine.current.cornerStartedAtMs = Date.now();
      boundaryDismissedFor.current = null;
      const corner = config.corners.find((c) => c.id === id);
      if (corner) {
        source.demo?.setTarget({ lat: corner.lat, lng: corner.lng });
        loggerRef.current?.log("corner_tracked", { n: corner.n });
      }
      if (!silent) playRetargetTone();
      updateArrow();
      updateStatus();
    },
    [config, source, updateArrow, updateStatus],
  );

  const onFix = useCallback(
    (f: {
      lat: number;
      lng: number;
      accuracyFt: number;
      timestampMs: number;
      courseDeg: number | null;
      speedFtS: number | null;
    }) => {
      const m = machine.current;
      const now = f.timestampMs;
      const rawLocal = geo.proj.toLocal({ lat: f.lat, lng: f.lng });
      m.rawLocal = rawLocal;
      m.lastFixAtMs = Date.now();
      m.lost = false;

      // Weak GPS: accuracy > 40 ft sustained 5 s (§8).
      if (f.accuracyFt > 40) {
        m.weakSinceMs = m.weakSinceMs ?? now;
        const wasWeak = m.weak;
        m.weak = now - m.weakSinceMs >= 5000 || m.weak;
        if (m.weak && !wasWeak) loggerRef.current?.log("gps_weak");
      } else {
        m.weakSinceMs = null;
        m.weak = false;
      }

      const stepped = stepPositionFilter(m.posFilter, {
        point: rawLocal,
        accuracyFt: f.accuracyFt,
        timestampMs: now,
      });
      m.posFilter = stepped.state;
      if (stepped.accepted && m.posFilter.fix) m.fixLocal = m.posFilter.fix;
      if (!m.fixLocal) return;

      if (m.startedAtMs === null) m.startedAtMs = Date.now();

      // Compass stall (FM 1504 field report): orientation events can stop
      // mid-walk — the OS throttles or suspends the sensor — and a frozen
      // heading walks the buyer in circles. After 2.5 s without a compass
      // event, fall back to GPS course until events resume (onHeading
      // clears courseMode on the next real compass event).
      if (
        !m.courseMode &&
        m.lastHeadingAtMs !== null &&
        Date.now() - m.lastHeadingAtMs > 2500
      ) {
        m.courseMode = true;
        loggerRef.current?.log("compass_stale");
      }

      // Course-mode heading from GPS while moving (§8).
      if (m.courseMode && f.courseDeg !== null) {
        m.headingDeg = stepHeading(m.headingDeg, f.courseDeg);
        pushHeading();
      }

      // First good fix: track the nearest unfound corner (§5).
      if (trackedRef.current === null) {
        let best: string | null = null;
        let bestD = Infinity;
        for (const c of config.corners) {
          const d = distanceFt(m.fixLocal, geo.cornerLocal.get(c.id)!);
          if (d < bestD) {
            bestD = d;
            best = c.id;
          }
        }
        if (best) track(best, true);
      }

      // Distances to every corner (picker/strip), displayed number rate-limited.
      const nextDistances = new Map<string, number>();
      for (const c of config.corners) {
        nextDistances.set(
          c.id,
          formatFeet(distanceFt(m.fixLocal, geo.cornerLocal.get(c.id)!)),
        );
      }
      setDistances(nextDistances);
      setBuyerPoint(m.fixLocal);

      // Position sample for the admin heatmap: where walkers actually go.
      // Throttled hard (one per 30 s, 200 per session) and rounded to
      // ~4 ft so the telemetry stays light.
      if (
        now - (m.lastPosSampleMs ?? 0) >= 30_000 &&
        (m.posSamples ?? 0) < 200
      ) {
        m.lastPosSampleMs = now;
        m.posSamples = (m.posSamples ?? 0) + 1;
        const ll = geo.proj.fromLocal(m.fixLocal);
        loggerRef.current?.log("pos_sample", {
          lat: Number(ll.lat.toFixed(5)),
          lng: Number(ll.lng.toFixed(5)),
        });
      }

      const tracked = trackedRef.current;
      if (tracked) {
        const target = geo.cornerLocal.get(tracked)!;
        const filteredDist = distanceFt(m.fixLocal, target);
        const rawDist = distanceFt(rawLocal, target);

        if (shouldUpdateDistance(m.lastDistDisplayMs, Date.now())) {
          m.lastDistDisplayMs = Date.now();
          setDistFeet(formatFeet(filteredDist));
        }

        if (!foundRef.current.has(tracked)) {
          const arrivalState = m.arrivals.get(tracked) ?? createArrival();
          const r = stepArrival(arrivalState, {
            filteredDistFt: filteredDist,
            rawDistFt: rawDist,
            nowMs: now,
          });
          m.arrivals.set(tracked, r.state);
          if (r.justArrived) {
            foundRef.current = new Set(foundRef.current).add(tracked);
            setFoundIds(foundRef.current);
            const corner = config.corners.find((c) => c.id === tracked)!;
            const seconds = m.cornerStartedAtMs
              ? Math.round((Date.now() - m.cornerStartedAtMs) / 1000)
              : 0;
            setFoundSeconds((prev) => new Map(prev).set(corner.n, seconds));
            loggerRef.current?.log("corner_found", {
              n: corner.n,
              seconds,
              accuracyFt: Math.round(f.accuracyFt),
            });
            vibrateArrival();
            playArrivalTone();
            setArrivalFor(tracked);
          }
        }
      }

      // Boundary awareness (§7).
      const signed = signedDistanceToPolygon(m.fixLocal, geo.ringLocal);
      const entranceDist = distanceFt(m.fixLocal, geo.entranceLocal);
      const b = stepBoundary(m.boundary, {
        signedDistFt: signed,
        entranceDistFt: entranceDist,
        nowMs: now,
      });
      m.boundary = b.state;
      if (b.justWarned) loggerRef.current?.log("boundary_exit");
      setBoundaryVisible(
        b.state.warning && boundaryDismissedFor.current !== trackedRef.current,
      );

      updateArrow();
      updateStatus();
    },
    [config, geo, track, pushHeading, updateArrow, updateStatus],
  );

  const onHeading = useCallback(
    (deg: number, accuracyDeg: number | null) => {
      const m = machine.current;
      // Resuming after a stall: the frozen value is seconds old, so snap to
      // the fresh reading instead of easing from a direction that was never
      // where the device points.
      const stale =
        m.lastHeadingAtMs !== null && Date.now() - m.lastHeadingAtMs > 2500;
      m.lastHeadingAtMs = Date.now();
      m.courseMode = false;
      const wasUnreliable = m.compassUnreliable;
      m.compassUnreliable = accuracyDeg !== null && accuracyDeg > 30;
      if (m.compassUnreliable && !wasUnreliable) {
        loggerRef.current?.log("compass_unreliable");
      }
      m.headingDeg = stale
        ? normalize(deg)
        : stepHeading(m.headingDeg, normalize(deg));
      pushHeading();
      updateArrow();
      updateStatus();
    },
    [pushHeading, updateArrow, updateStatus],
  );

  const startSource = useCallback(() => {
    stopRef.current?.();
    stopRef.current = source.start({
      onFix,
      onHeading,
      onPositionError: (code) => {
        loggerRef.current?.log("permission_denied");
        setScreen(code === "denied" ? "denied" : "settings");
      },
      onHeadingUnavailable: () => {
        machine.current.courseMode = true;
        updateStatus();
      },
    });
    setScreen("hud");
  }, [source, onFix, onHeading, updateStatus]);

  // GPS-lost watchdog (§8): no fix for 10 s.
  useEffect(() => {
    if (screen !== "hud") return;
    const id = window.setInterval(() => {
      const m = machine.current;
      if (m.lastFixAtMs !== null && Date.now() - m.lastFixAtMs > 10000) {
        m.lost = true;
        updateStatus();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [screen, updateStatus]);

  // Wake lock while on the HUD; re-acquire on return (§8).
  useEffect(() => {
    if (screen !== "hud") return;
    let lock: WakeLockSentinel | null = null;
    const acquire = () => {
      navigator.wakeLock
        ?.request("screen")
        .then((l) => {
          lock = l;
        })
        .catch(() => undefined);
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") acquire();
    };
    acquire();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      document.removeEventListener("visibilitychange", onVisible);
      void lock?.release().catch(() => undefined);
    };
  }, [screen]);

  useEffect(() => () => stopRef.current?.(), []);

  function afterIntro() {
    if (config.demo) {
      unlockAudio();
      startSource();
    } else {
      setScreen("permission");
    }
  }

  function proceedToIntro() {
    // Intro flyover on first open (skippable; media never blocks the walk).
    if (config.media.intro) {
      if (config.demo) unlockAudio();
      setScreen("intro");
      return;
    }
    afterIntro();
  }

  function begin() {
    // Starting is agreeing — the timestamped event is the receipt (walk terms).
    loggerRef.current?.log("disclaimer_acknowledged");
    // First walk on this device: the how-it-works tutorial (skippable,
    // narrated, EN/ES). The Start tap is the user gesture that lets the
    // narration play.
    let seen = true;
    try {
      seen = localStorage.getItem(TUTORIAL_SEEN_KEY) === "1";
    } catch {
      // storage unavailable — don't loop the tutorial on every open
    }
    if (!seen) {
      loggerRef.current?.log("tutorial_shown");
      if (config.demo) unlockAudio();
      setScreen("tutorial");
      return;
    }
    proceedToIntro();
  }

  function allowSensors() {
    // Order matters (§6): audio unlock + orientation permission inside the tap.
    unlockAudio();
    type RequestableOrientation = typeof DeviceOrientationEvent & {
      requestPermission?: () => Promise<"granted" | "denied">;
    };
    const doe = DeviceOrientationEvent as RequestableOrientation;
    loggerRef.current?.log("permission_granted");
    if (typeof doe.requestPermission === "function") {
      void doe
        .requestPermission()
        .catch(() => undefined)
        .then(() => startSource());
    } else {
      startSource();
    }
  }

  function nextCorner() {
    setArrivalFor(null);
    if (foundRef.current.size >= config.corners.length) {
      const m = machine.current;
      const seconds = m.startedAtMs
        ? Math.round((Date.now() - m.startedAtMs) / 1000)
        : 0;
      setTotalSeconds(seconds);
      loggerRef.current?.log("walk_completed", { seconds });
      setScreen("done");
      return;
    }
    if (nearestUnfoundId) track(nearestUnfoundId);
  }

  function restart() {
    machine.current = {
      ...machine.current,
      posFilter: createPositionFilter(),
      arrivals: new Map(),
      boundary: createBoundary(),
      startedAtMs: null,
      cornerStartedAtMs: null,
    };
    foundRef.current = new Set();
    trackedRef.current = null;
    setFoundIds(new Set());
    setFoundSeconds(new Map());
    setTrackedId(null);
    setArrivalFor(null);
    source.demo?.reset();
    setScreen("hud");
  }

  const propertyName =
    (locale === "es" ? config.name.es : config.name.en) || config.name.en;
  const allFound = foundIds.size >= config.corners.length;

  return (
    <main
      data-surface="walk"
      className="gw relative mx-auto flex min-h-dvh w-full max-w-md flex-col px-4 pb-4"
      style={{
        background: "var(--bg)",
        color: "var(--text)",
        overflowX: "hidden",
      }}
    >
      {/* portrait-only prompt (§9) */}
      <div className="rotate-overlay" aria-hidden>
        <p className="t-display">{t("hud.rotate")}</p>
      </div>
      <style>{`
        .rotate-overlay { display: none; }
        @media (orientation: landscape) and (max-height: 500px) {
          .rotate-overlay { position: fixed; inset: 0; z-index: 60; display: grid; place-items: center; background: var(--gw-pine-3); }
        }
      `}</style>

      {screen === "welcome" ? (
        <section className="flex grow flex-col justify-center gap-5 py-8 text-center">
          <div className="absolute right-4 top-4">
            <LanguageToggle />
          </div>
          <Image
            src="/brand/greenways-logo-stacked-reversed.svg"
            alt="Greenways"
            width={160}
            height={120}
            className="mx-auto"
            priority
          />
          <div>
            <p className="t-label">{t("welcome.eyebrow")}</p>
            <h1 style={{ font: "var(--gw-t-h1)" }}>{propertyName}</h1>
            {config.acres !== null ? (
              <p className="t-small muted">
                {t("common.acres", { n: config.acres })}
              </p>
            ) : null}
          </div>
          <h2 className="t-display" style={{ color: "var(--heading)" }}>
            {t("welcome.title")}
          </h2>
          <p className="muted">{t("welcome.body")}</p>
          <Button
            size="lg"
            className="btn-block"
            onClick={begin}
            data-testid="start-walking"
          >
            {t("welcome.start")}
          </Button>
          {config.master ? (
            <a
              className="t-small underline"
              style={{ color: "var(--link)" }}
              href={`/walk/${config.master.slug}`}
              data-testid="other-lots-link"
            >
              {t("welcome.otherLots")}
            </a>
          ) : null}
          <p className="t-small muted">
            {t.rich("terms.agree", {
              link: (chunks) => (
                <button
                  type="button"
                  className="underline"
                  onClick={() => setShowTerms(true)}
                  data-testid="terms-link"
                >
                  {chunks}
                </button>
              ),
            })}
          </p>
          {hasPreviewMedia(config.media) ? (
            <Button
              variant="secondary"
              size="lg"
              className="btn-block"
              onClick={() => setShowPreview(true)}
              data-testid="preview-walk"
            >
              {t("welcome.preview")}
            </Button>
          ) : null}
          <ShareWalk
            propertyName={propertyName}
            log={(method) => loggerRef.current?.log("walk_shared", { method })}
          />
          <p className="t-small muted">{t("welcome.loadHint")}</p>
        </section>
      ) : null}

      {screen === "tutorial" ? (
        <TutorialOverlay
          locale={locale}
          onFinish={(skipped) => {
            try {
              localStorage.setItem(TUTORIAL_SEEN_KEY, "1");
            } catch {
              // storage unavailable — it will show again next time
            }
            loggerRef.current?.log(
              skipped ? "tutorial_skipped" : "tutorial_completed",
            );
            proceedToIntro();
          }}
        />
      ) : null}

      {screen === "intro" && config.media.intro ? (
        <IntroOverlay
          src={config.media.intro}
          onDone={afterIntro}
          onSkip={() => {
            loggerRef.current?.log("intro_skipped");
            afterIntro();
          }}
        />
      ) : null}

      {screen === "permission" ||
      screen === "denied" ||
      screen === "settings" ? (
        <section className="flex grow flex-col justify-center gap-5 py-8 text-center">
          <h1>{t("permission.title")}</h1>
          <p className="muted">{t("permission.body")}</p>
          <p className="t-small muted">{t("permission.iosNote")}</p>
          {screen === "denied" ? (
            <div className="banner banner-warn" role="alert">
              {t("permission.denied")}
            </div>
          ) : null}
          {screen === "settings" ? (
            <div className="banner banner-error" role="alert">
              {t("permission.openSettings")}
            </div>
          ) : null}
          <Button
            size="lg"
            className="btn-block"
            onClick={allowSensors}
            data-testid="allow-sensors"
          >
            {screen === "permission"
              ? t("permission.cta")
              : t("permission.retry")}
          </Button>
        </section>
      ) : null}

      {screen === "hud" && trackedCorner ? (
        <section className="flex grow flex-col gap-3 py-3">
          <header className="row between">
            {config.master ? (
              // Back-style escape hatch to the subdivision's lot picker.
              <a
                className="hud-chip"
                style={{ textDecoration: "none" }}
                href={`/walk/${config.master.slug}`}
                data-testid="hud-other-lots"
              >
                <ArrowLeft size={16} aria-hidden /> {t("hud.lots")}
              </a>
            ) : (
              <span className="hud-chip" data-testid="found-count">
                {t("hud.foundCount", {
                  found: foundIds.size,
                  total: config.corners.length,
                })}
              </span>
            )}
            <span className="row" style={{ gap: 8 }}>
              {config.master ? (
                <span className="hud-chip" data-testid="found-count">
                  {t("hud.foundCount", {
                    found: foundIds.size,
                    total: config.corners.length,
                  })}
                </span>
              ) : null}
              <button
                type="button"
                className="hud-chip"
                onClick={() => setShowHelp(true)}
                aria-label={t("hud.help")}
              >
                <HelpCircle size={18} />
              </button>
              <LanguageToggle />
            </span>
          </header>

          {boundaryVisible ? (
            <BoundaryBanner
              onDismiss={() => {
                boundaryDismissedFor.current = trackedRef.current;
                setBoundaryVisible(false);
              }}
            />
          ) : null}

          <p className="text-center">
            <span className="t-label">{t("hud.tracking")}</span>
            <br />
            <span className="hud-corner" data-testid="tracked-name">
              {(locale === "es"
                ? trackedCorner.name.es
                : trackedCorner.name.en) ||
                t("common.corner", { n: trackedCorner.n })}
            </span>
          </p>

          {view === "compass" ? (
            <ArrowRing
              rotationDeg={rotation}
              arrived={foundIds.has(trackedCorner.id)}
              dimmed={statusKey === "calibrate"}
            />
          ) : config.googleKey ? (
            <GoogleMiniMap
              apiKey={config.googleKey}
              corners={config.corners}
              buyer={buyerPoint ? geo.proj.fromLocal(buyerPoint) : null}
              headingDeg={headingDegState}
              trackedId={trackedCorner.id}
              foundIds={foundIds}
              distanceFt={distFeet}
              fallback={
                <MiniMap
                  corners={config.corners}
                  buyer={buyerPoint}
                  fromLocal={geo.proj.fromLocal}
                  headingDeg={headingDegState}
                  trackedId={trackedCorner.id}
                  foundIds={foundIds}
                  distanceFt={distFeet}
                  mapboxToken={config.mapboxToken}
                />
              }
            />
          ) : (
            <MiniMap
              corners={config.corners}
              buyer={buyerPoint}
              fromLocal={geo.proj.fromLocal}
              headingDeg={headingDegState}
              mapboxToken={config.mapboxToken}
              trackedId={trackedCorner.id}
              foundIds={foundIds}
              distanceFt={distFeet}
            />
          )}

          {view === "compass" ? (
            <DistanceReadout feet={distFeet} />
          ) : (
            // The lot line connects surveyed corners as straight segments;
            // real boundaries (curved road frontage especially) differ
            // between corners. Say so right where the line is on screen.
            <p
              className="t-small muted mx-auto"
              style={{ textAlign: "center", maxWidth: 340 }}
              data-testid="map-line-note"
            >
              {t("map.lineNote")}
            </p>
          )}
          <StatusLine
            statusKey={
              statusKey === null && foundIds.has(trackedCorner.id)
                ? "here"
                : statusKey
            }
          />

          <CornerStrip
            corners={config.corners}
            trackedId={trackedCorner.id}
            foundIds={foundIds}
            distances={distances}
            onTrack={track}
          />

          <div className="row" style={{ gap: 8 }}>
            <Button
              variant="secondary"
              size="lg"
              className="grow"
              onClick={() => setView(view === "compass" ? "map" : "compass")}
              data-testid="toggle-map"
            >
              {view === "compass" ? (
                <>
                  <MapIcon size={18} /> {t("hud.map")}
                </>
              ) : (
                <>
                  <Compass size={18} /> {t("hud.compass")}
                </>
              )}
            </Button>
            <Button
              variant="secondary"
              size="lg"
              className="grow"
              onClick={() => setShowPicker(true)}
              data-testid="open-picker"
            >
              {t("hud.corners")}
            </Button>
          </div>

          <p className="t-small text-center" style={{ color: "var(--text-2)" }}>
            {t("hud.honesty")}
          </p>

          <SwipeInterest
            slug={config.slug}
            getSessionId={() => loggerRef.current?.sessionId() ?? null}
            prospect={Boolean(config.linkToken)}
          />
        </section>
      ) : null}

      {screen === "done" ? (
        <section className="flex grow flex-col justify-center gap-5 py-8 text-center">
          <h1
            className="t-display"
            style={{ color: "var(--heading)" }}
            data-testid="done-title"
          >
            {t("done.title", { n: config.corners.length })}
          </h1>
          <p className="muted">{t("done.body")}</p>
          <div className="panel" style={{ background: "var(--bg-2)" }}>
            <ul className="stack" style={{ gap: 6 }}>
              {config.corners.map((c) => (
                <li key={c.id} className="row between">
                  <span>{t("common.corner", { n: c.n })}</span>
                  <span className="num muted">
                    {foundSeconds.get(c.n) ?? "—"} s
                  </span>
                </li>
              ))}
              <li className="row between t-body-m">
                <span>
                  {t("hud.foundCount", {
                    found: config.corners.length,
                    total: config.corners.length,
                  })}
                </span>
                <span className="num">{totalSeconds} s</span>
              </li>
            </ul>
          </div>
          {config.media.homesite ? (
            <div>
              <p className="t-label" style={{ marginBottom: 6 }}>
                {t("done.homesite")}
              </p>
              <video
                src={config.media.homesite}
                controls
                playsInline
                className="w-full rounded-2"
                style={{ maxHeight: 260, background: "var(--gw-pine-3)" }}
                onPlay={() => loggerRef.current?.log("clip_played", { n: 0 })}
                data-testid="homesite-clip"
              />
            </div>
          ) : null}
          <ExitFeedback
            log={(d) => loggerRef.current?.log("walk_feedback", d)}
          />
          <InterestCard
            slug={config.slug}
            getSessionId={() => loggerRef.current?.sessionId() ?? null}
          />
          <Button
            size="lg"
            className="btn-block"
            onClick={restart}
            data-testid="walk-again"
          >
            {t("done.again")}
          </Button>
          <ShareWalk
            propertyName={propertyName}
            log={(method) => loggerRef.current?.log("walk_shared", { method })}
          />
          {config.master ? (
            <a
              className="t-body-m underline text-center"
              style={{ color: "var(--link)" }}
              href={`/walk/${config.master.slug}`}
              data-testid="done-other-lots"
            >
              {t("welcome.otherLots")}
            </a>
          ) : null}
        </section>
      ) : null}

      {showPicker && trackedCorner ? (
        <PickerSheet
          corners={config.corners}
          trackedId={trackedCorner.id}
          nearestUnfoundId={nearestUnfoundId}
          foundIds={foundIds}
          distances={distances}
          onTrack={track}
          onClose={() => setShowPicker(false)}
        />
      ) : null}

      {arrivalFor ? (
        <ArrivalCard
          corner={config.corners.find((c) => c.id === arrivalFor)!}
          clipUrl={
            config.media.corners[
              config.corners.find((c) => c.id === arrivalFor)!.n
            ] ?? null
          }
          onClipPlay={(n) => loggerRef.current?.log("clip_played", { n })}
          allFound={allFound}
          onNext={nextCorner}
          onStay={() => setArrivalFor(null)}
          interest={{
            slug: config.slug,
            getSessionId: () => loggerRef.current?.sessionId() ?? null,
          }}
        />
      ) : null}

      {showHelp ? (
        <HelpSheet
          onClose={() => setShowHelp(false)}
          interest={{
            slug: config.slug,
            getSessionId: () => loggerRef.current?.sessionId() ?? null,
          }}
        />
      ) : null}

      {showTerms ? <TermsSheet onClose={() => setShowTerms(false)} /> : null}

      {showPreview ? (
        <PreviewSheet
          media={config.media}
          corners={config.corners}
          onClose={() => setShowPreview(false)}
          onPlayed={() => loggerRef.current?.log("preview_played")}
        />
      ) : null}

      {config.demo && screen === "hud" ? (
        <DemoTray source={source} scenarioKey={config.demo.key} />
      ) : null}
    </main>
  );
}
