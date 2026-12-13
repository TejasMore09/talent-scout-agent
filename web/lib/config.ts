/**
 * Frontend configuration, read once from public env vars (inlined at build time).
 * See web/.env.example.
 */

/** Base URL of the FastAPI backend, without a trailing slash. */
export const API_URL: string = (process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:8000").replace(
  /\/+$/,
  "",
);

/** When true, the app uses in-browser fixtures instead of calling the API. */
export const USE_MOCKS: boolean = process.env.NEXT_PUBLIC_USE_MOCKS === "true";
