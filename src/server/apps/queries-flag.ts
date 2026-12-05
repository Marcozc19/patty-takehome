/**
 * Stored queries (AI-written SQL over the data catalog) are off unless APP_QUERIES=1 is set.
 * Off: the builder agent is never told about them and a plan that contains queries is refused, so nothing about
 * existing builds changes. Apps that already have stored queries keep running either way.
 */
export const queriesEnabled = () => process.env.APP_QUERIES === "1";
