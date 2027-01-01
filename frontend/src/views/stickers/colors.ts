// Sticker canvas and picker colours shared by controls and overlay painting.
const hex = (digits: string) => `#${digits}`;

export const LAYER_COLOR_WHITE = hex("ffffff");
export const LAYER_COLOR_BLACK = hex("000000");
export const CUSTOM_COLOR_FALLBACK = hex("3366ff");
export const LAYER_PILL_FILL = `rgba(${0}, ${0}, ${0}, ${0.55})`;
