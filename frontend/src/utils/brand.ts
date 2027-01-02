// file: frontend/src/utils/brand.ts
export const BRAND_FALLBACK = {
  name: "Levix",
  tagline: "Private control room",
  version: "",
  developer: "Abdelrhman Diab",
  studio: "Leviro",
  developerSite: "https://github.com/Abdodiab2005",
  studioSite: "https://leviro.net",
};

export function getBrand() {
  return (window as any).__BRAND__ || BRAND_FALLBACK;
}
