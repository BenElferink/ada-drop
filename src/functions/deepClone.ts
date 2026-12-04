// Copied verbatim from the vendored UI kit removed in #69: a JSON round-trip, not structuredClone.
export const deepClone: <T = any>(item: T) => T = (item) => {
  return JSON.parse(JSON.stringify(item));
};
