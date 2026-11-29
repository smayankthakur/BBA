import * as Sentry from "@sentry/nextjs";

/**
 * Error monitoring (Sentry). Off unless a DSN is set, so local development
 * and any deploy without the variable behave as before. Customer details are
 * never sent: personal-data capture is off and request bodies are dropped.
 */
const dsn = process.env.SENTRY_DSN ?? process.env.NEXT_PUBLIC_SENTRY_DSN;

const scrub = (event: Sentry.ErrorEvent) => {
  if (event.request) {
    delete event.request.data;
    delete event.request.cookies;
    delete event.request.headers;
  }
  return event;
};

export async function register() {
  if (!dsn) return;
  if (process.env.NEXT_RUNTIME === "nodejs" || process.env.NEXT_RUNTIME === "edge") {
    Sentry.init({
      dsn,
      environment: process.env.VERCEL_ENV ?? "development",
      release: process.env.VERCEL_GIT_COMMIT_SHA,
      sendDefaultPii: false,
      tracesSampleRate: 0.1,
      beforeSend: scrub,
    });
  }
}

export const onRequestError = Sentry.captureRequestError;
