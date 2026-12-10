/** What the served door may be given, checked the same way on the command line and in `engine.serve`. */

/** The ports it may listen on. */
export const servedPorts = { min: 1024, max: 65535 };
/** An origin it may be told to take besides its own: a scheme and a host, nothing after. */
export const servedOriginPattern = /^[a-z][a-z0-9+.-]*:\/\/[^\s/]+$/i;
