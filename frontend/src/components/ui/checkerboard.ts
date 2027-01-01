const squares = "bg-[repeating-conic-gradient(var(--panel-raised)_0%_25%,var(--bg)_0%_50%)]";

/** Transparency backdrop for sticker previews. Add it to the surface or the image. */
export const checkerboard = {
  tile: `${squares} bg-[length:16px_16px]`,
  preview: `${squares} bg-[length:20px_20px]`,
  canvas: `${squares} bg-[length:6.25%_6.25%]`,
} as const;
