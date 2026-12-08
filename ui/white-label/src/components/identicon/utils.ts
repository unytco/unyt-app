export interface IconOptions {
  seed?: string;
  size?: number;
  gridSize?: number;
  scale?: number;
  color?: Color;
  bgcolor?: Color;
}

export interface BuiltIconOptions {
  seed: string;
  size: number;
  gridSize: number;
  scale: number;
  color: Color;
  bgcolor: Color;
}

export type Color = { h: number; s: number; l: number };

const randseed: number[] = new Array(4); // Xorshift: [x, y, z, w] 32 bit values

export function seedrand(seed: string): void {
  randseed.fill(0);

  for (let i = 0; i < seed.length; i++) {
    randseed[i % 4] = (randseed[i % 4]! << 5) - randseed[i % 4]! + seed.charCodeAt(i);
  }
}

export function rand(): number {
  // based on Java's String.hashCode(), expanded to 4 32bit values
  const t = randseed[0]! ^ (randseed[0]! << 11);

  randseed[0] = randseed[1]!;
  randseed[1] = randseed[2]!;
  randseed[2] = randseed[3]!;
  randseed[3] = randseed[3]! ^ (randseed[3]! >> 19) ^ t ^ (t >> 8);

  return (randseed[3]! >>> 0) / ((1 << 31) >>> 0);
}

export function createColor(): Color {
  //saturation is the whole color spectrum
  const h = Math.floor(rand() * 360);
  //saturation goes from 40 to 100, it avoids greyish colors
  const s = rand() * 60 + 40;
  //lightness can be anything from 0 to 100, but probabilities are a bell curve around 50%
  const l = (rand() + rand() + rand() + rand()) * 25;

  return { h, s, l };
}

export function mixColors(a: Color, b: Color, amt: number): Color {
  return {
    h: a.h * (1 - amt) + b.h * amt,
    s: a.s * (1 - amt) + b.s * amt,
    l: a.l * (1 - amt) + b.l * amt,
  };
}

export function encodeColor({ h, s, l }: Color): string {
  return `hsl(${h}, ${s}%, ${l}%)`;
}

export function stringToBits(string: string): string {
  return (
    Array.from(string)
      // @ts-ignore
      .reduce((acc, char) => acc.concat(char.charCodeAt(0).toString(2)), [])
      // @ts-ignore
      .map(bin => "0".repeat(8 - bin.length) + bin)
      .join("")
  );
}

export function* getBitStream(string: string): Generator<number> {
  const bits = stringToBits(string);

  for (let i = 0; i < bits.length; i++) {
    yield parseInt(bits[i]!);
  }
}
