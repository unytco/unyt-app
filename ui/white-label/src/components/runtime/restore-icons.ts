import { svg } from "lit";

/**
 * Material icons from public/assets/icons/material/outlined, inlined because the splash
 * window, where a restore runs, registers no Shoelace icon library.
 */
const icon = (viewBox: string, path: string) => svg`<svg
  class="icon"
  viewBox=${viewBox}
  fill="currentColor"
  aria-hidden="true"
>
  <path d=${path} />
</svg>`;

export const draftIcon = icon(
  "0 -960 960 960",
  "M240-80q-33 0-56.5-23.5T160-160v-640q0-33 23.5-56.5T240-880h320l240 240v480q0 33-23.5 56.5T720-80H240Zm280-520v-200H240v640h480v-440H520ZM240-800v200-200 640-640Z"
);

export const cancelIcon = icon(
  "0 0 24 24",
  "M12 2C6.47 2 2 6.47 2 12s4.47 10 10 10s10-4.47 10-10S17.53 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8s8 3.59 8 8s-3.59 8-8 8zm3.59-13L12 10.59L8.41 7L7 8.41L10.59 12L7 15.59L8.41 17L12 13.41L15.59 17L17 15.59L13.41 12L17 8.41z"
);

export const checkCircleIcon = icon(
  "0 -960 960 960",
  "m424-296 282-282-56-56-226 226-114-114-56 56 170 170Zm56 216q-83 0-156-31.5T197-197q-54-54-85.5-127T80-480q0-83 31.5-156T197-763q54-54 127-85.5T480-880q83 0 156 31.5T763-763q54 54 85.5 127T880-480q0 83-31.5 156T763-197q-54 54-127 85.5T480-80Zm0-80q134 0 227-93t93-227q0-134-93-227t-227-93q-134 0-227 93t-93 227q0 134 93 227t227 93Zm0-320Z"
);

export const checkIcon = icon(
  "0 -960 960 960",
  "M382-240 154-468l57-57 171 171 367-367 57 57-424 424Z"
);
