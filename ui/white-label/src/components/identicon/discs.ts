import { rand, seedrand, encodeColor, createColor } from "./utils";

interface BuildOptsInput {
  seed?: string;
  size?: number;
  gridSize?: number;
  scale?: number;
}

interface BuildOptsOutput {
  seed: string;
  size: number;
  gridSize: number;
  scale: number;
}

function buildOpts(opts: BuildOptsInput): BuildOptsOutput {
  const newOpts = {} as BuildOptsOutput;

  newOpts.seed = opts.seed || Math.floor(Math.random() * Math.pow(10, 16)).toString(16);

  seedrand(newOpts.seed);

  if (opts.size && opts.gridSize && opts.scale) {
    throw new Error("Don't specify size, gridSize *and* scale. Choose two.");
  }

  newOpts.gridSize = opts.gridSize || opts.size! / opts.scale! || 8;
  newOpts.scale = opts.scale || opts.size! / opts.gridSize! || 4;
  newOpts.size = opts.size || newOpts.gridSize * newOpts.scale;

  return newOpts;
}

export function renderDiscIcon(opts: BuildOptsInput, canvas: HTMLCanvasElement): HTMLCanvasElement {
  const { size } = buildOpts(opts || {});

  canvas.width = canvas.height = size;

  const cc = canvas.getContext("2d")!;
  cc.fillStyle = encodeColor({ h: 0, s: 0, l: 100 * rand() });
  cc.fillRect(0, 0, canvas.width, canvas.height);
  const numDiscs = 3 + rand() * 10;
  for (let i = 0; i < numDiscs; i++) {
    cc.fillStyle = encodeColor(createColor());
    cc.beginPath();
    let radius;
    if (i < 2) {
      radius = rand() * size;
    } else {
      radius = rand() * size * 0.125;
    }
    cc.arc(rand() * size, rand() * size, radius, 0, 2 * Math.PI);
    cc.fill();
  }

  return canvas;
}
