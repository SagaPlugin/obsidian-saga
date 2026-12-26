/** The production build embeds the bundled local reader here. Source-only consumers use the same synchronous reader. */
export const MAPS_READ_WORKER_SOURCE: string | null = null;
/** Identity of the code that checks map files: a hash of the bundled reader. Without one, no check is remembered. */
export const MAPS_CHECK_CODE: string | null = null;
