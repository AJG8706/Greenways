"use client";

import { Component, type ReactNode } from "react";
import * as Sentry from "@sentry/nextjs";

/**
 * Error boundary around a single map layer. A tile layer that throws in the
 * browser (MapLibre refuses to start without WebGL, a vendor SDK update
 * misbehaves) must degrade to this message — never take down the whole
 * Corners tab, whose table and lock controls don't need a map at all.
 */
export class MapLayerBoundary extends Component<
  {
    children: ReactNode;
    /** Changing this (e.g. the picked provider) retries the layer. */
    resetKey: string;
    note: string;
  },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error) {
    Sentry.captureException(error);
  }

  componentDidUpdate(prev: { resetKey: string }) {
    if (prev.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null });
    }
  }

  render() {
    if (this.state.error) {
      return (
        <div
          className="grid place-items-center rounded-2 p-8 text-center"
          style={{
            aspectRatio: "1",
            background: "var(--gw-pine-3)",
            color: "var(--gw-sage-mist)",
          }}
          role="alert"
          data-testid="map-layer-error"
        >
          <div className="stack" style={{ gap: "var(--gw-s-2)" }}>
            <p>{this.props.note}</p>
            <p className="t-small" style={{ opacity: 0.8 }}>
              {this.state.error.message}
            </p>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}
