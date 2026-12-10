"use client";

import { useEffect } from "react";
import * as Sentry from "@sentry/nextjs";
import { Button } from "@/components/ui/button";

/**
 * Error boundary for the admin console: a server-side exception becomes a
 * readable in-app message with the reference code, instead of Next's bare
 * "Application error" page.
 */
export default function AdminError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  // Boundary-caught errors never reach window.onerror, so without this they
  // are invisible to Sentry — a client-side crash would leave no trace
  // anywhere but the user's own console.
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <div
      className="card stack"
      style={{ maxWidth: 560 }}
      data-testid="admin-error"
    >
      <h2>Something broke on the server</h2>
      <p className="muted">
        The last action didn&apos;t complete. Try again — if it keeps happening,
        send the reference code below along with what you were doing.
      </p>
      {error.digest ? (
        <p className="t-small muted">Reference: {error.digest}</p>
      ) : null}
      {/* Server errors are redacted to a digest; a client-side crash keeps its
          message, and showing it turns a mystery screen into a report. */}
      {!error.digest && error.message ? (
        <p className="t-small muted">Detail: {error.message}</p>
      ) : null}
      <div className="row">
        <Button onClick={reset}>Try again</Button>
      </div>
    </div>
  );
}
