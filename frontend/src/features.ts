/**
 * The site is a place for a teacher and students now. The earlier features
 * (article import, reader, review, trainer, word bank, textbook) are hidden,
 * not removed: they return in a build made with VITE_LEGACY_FEATURES=true.
 */
export const legacyFeatures = import.meta.env.VITE_LEGACY_FEATURES === "true";
