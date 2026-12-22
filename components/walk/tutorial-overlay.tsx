"use client";

import { useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * First-walk tutorial: three short animated beats with narration — the
 * arrow guides you corner to corner, stakes mark the spot and it dings on
 * arrival, afterwards you say what you thought. Always skippable, never
 * load-bearing: narration failing to play changes nothing, the captions
 * carry the script. Narration prefers the recorded VO file; without one it
 * falls back to the device's speech synthesis; silence is fine too.
 */

const STEP_MS = 5200;

export function TutorialOverlay({
  locale,
  onFinish,
}: {
  locale: string;
  onFinish: (skipped: boolean) => void;
}) {
  const t = useTranslations("tutorial");
  const [step, setStep] = useState(0);
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const spokeRef = useRef(false);
  const finishedRef = useRef(false);

  function finish(skipped: boolean) {
    if (finishedRef.current) return;
    finishedRef.current = true;
    audioRef.current?.pause();
    try {
      if (spokeRef.current) window.speechSynthesis?.cancel();
    } catch {
      // no speech synthesis — nothing to stop
    }
    onFinish(skipped);
  }

  const lang = locale === "es" ? "es" : "en";
  useEffect(() => {
    const audio = new Audio(`/walk/tutorial-${lang}.mp3`);
    audioRef.current = audio;
    audio.play().catch(() => {
      // No VO file or playback blocked: the device's own voice reads the
      // captions. Any failure here leaves a silent, still-working tutorial.
      try {
        const u = new SpeechSynthesisUtterance(
          [t("step1"), t("step2"), t("step3")].join(" "),
        );
        u.lang = lang === "es" ? "es-MX" : "en-US";
        u.rate = 0.95;
        window.speechSynthesis?.speak(u);
        spokeRef.current = true;
      } catch {
        // silent tutorial
      }
    });
    return () => {
      audio.pause();
      try {
        if (spokeRef.current) window.speechSynthesis?.cancel();
      } catch {
        // nothing to stop
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lang]);

  useEffect(() => {
    const id = setTimeout(() => {
      if (step >= 2) finish(false);
      else setStep((s) => s + 1);
    }, STEP_MS);
    return () => clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step]);

  return (
    <div
      className="fixed inset-0 z-50"
      style={{ background: "var(--gw-pine-3, #1B241A)" }}
      data-testid="tutorial-overlay"
    >
      <div className="relative mx-auto flex h-full w-full max-w-md flex-col items-center justify-center gap-8 px-6 text-center">
        <p className="t-label" style={{ color: "var(--gw-sage-mist)" }}>
          {t("title")}
        </p>

        <div style={{ height: 180 }} aria-hidden>
          {step === 0 ? (
            <svg width="180" height="180" viewBox="0 0 180 180">
              <circle
                cx="90"
                cy="90"
                r="80"
                fill="none"
                stroke="var(--gw-sage-mist)"
                strokeOpacity="0.3"
                strokeWidth="2"
              />
              <g style={{ transformOrigin: "90px 90px" }}>
                <animateTransform
                  attributeName="transform"
                  type="rotate"
                  values="-28 90 90; 24 90 90; -12 90 90; 8 90 90"
                  dur="5s"
                  repeatCount="indefinite"
                />
                <path
                  d="M90 26 L112 96 L90 82 L68 96 Z"
                  fill="var(--gw-harvest-gold, #BCAA6E)"
                />
              </g>
              <text
                x="90"
                y="140"
                textAnchor="middle"
                fill="var(--gw-prairie-cream, #F5F3E9)"
                style={{ font: "700 22px var(--gw-font-display)" }}
              >
                250 ft
              </text>
            </svg>
          ) : step === 1 ? (
            <svg width="180" height="180" viewBox="0 0 180 180">
              {[0, 1].map((i) => (
                <circle
                  key={i}
                  cx="90"
                  cy="96"
                  r="24"
                  fill="none"
                  stroke="var(--gw-harvest-gold, #BCAA6E)"
                  strokeWidth="3"
                >
                  <animate
                    attributeName="r"
                    values="24;72"
                    dur="1.8s"
                    begin={`${i * 0.9}s`}
                    repeatCount="indefinite"
                  />
                  <animate
                    attributeName="stroke-opacity"
                    values="0.9;0"
                    dur="1.8s"
                    begin={`${i * 0.9}s`}
                    repeatCount="indefinite"
                  />
                </circle>
              ))}
              {/* Stake */}
              <rect
                x="84"
                y="48"
                width="12"
                height="56"
                rx="3"
                fill="var(--gw-prairie-cream, #F5F3E9)"
              />
              <rect
                x="84"
                y="48"
                width="12"
                height="14"
                rx="3"
                fill="var(--gw-fence-post-red, #B4552D)"
              />
            </svg>
          ) : (
            <svg width="180" height="180" viewBox="0 0 180 180">
              <circle
                cx="90"
                cy="90"
                r="56"
                fill="var(--gw-pasture-green, #48712F)"
              />
              <path
                d="M64 92 L82 110 L118 72"
                fill="none"
                stroke="var(--gw-prairie-cream, #F5F3E9)"
                strokeWidth="10"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          )}
        </div>

        <p
          className="t-body-l"
          style={{ color: "var(--gw-prairie-cream)", minHeight: 96 }}
          data-testid={`tutorial-step-${step + 1}`}
        >
          {step === 0 ? t("step1") : step === 1 ? t("step2") : t("step3")}
        </p>

        <div className="row" style={{ gap: 8 }} aria-hidden>
          {[0, 1, 2].map((i) => (
            <span
              key={i}
              style={{
                width: 8,
                height: 8,
                borderRadius: 4,
                background:
                  i === step
                    ? "var(--gw-harvest-gold, #BCAA6E)"
                    : "var(--gw-sage-mist)",
                opacity: i === step ? 1 : 0.45,
              }}
            />
          ))}
        </div>

        <div className="absolute inset-x-0 bottom-0 flex justify-center p-6">
          <Button
            variant="secondary"
            size="lg"
            onClick={() => finish(true)}
            data-testid="tutorial-skip"
          >
            {t("skip")}
          </Button>
        </div>
      </div>
    </div>
  );
}
