/** Input limits the API enforces (docs/API_CONTRACT.md, "Limits"); the inputs match them. */

/** POST /runs: `request` is at most this many characters. */
export const MAX_REQUEST_CHARS = 500;

/** POST /runs/{id}/resume: at most this many answers… */
export const MAX_ANSWERS = 3;

/** …each at most this many characters (the server cuts longer ones). */
export const MAX_ANSWER_CHARS = 300;

/** Plan review edit: at most this many search titles… */
export const MAX_PLAN_TITLES = 5;

/** …each at most this many characters. */
export const MAX_PLAN_TITLE_CHARS = 80;

/** Plan review edit: the location is at most this many characters. */
export const MAX_PLAN_LOCATION_CHARS = 100;
