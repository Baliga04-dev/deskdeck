// The colour a cover gives to the room: the average of its most colourful pixels.

const SIZE = 24;

export function pickColor(rgba: Uint8ClampedArray): string | null {
  let r = 0;
  let g = 0;
  let b = 0;
  let total = 0;
  for (let i = 0; i < rgba.length; i += 4) {
    const [pr, pg, pb] = [rgba[i]!, rgba[i + 1]!, rgba[i + 2]!];
    const max = Math.max(pr, pg, pb);
    const weight = max === 0 ? 0 : ((max - Math.min(pr, pg, pb)) / max) ** 2 * max;
    r += pr * weight;
    g += pg * weight;
    b += pb * weight;
    total += weight;
  }
  // Black-and-white covers have no colour to give.
  if (total < SIZE * SIZE) return null;
  return `rgb(${Math.round(r / total)} ${Math.round(g / total)} ${Math.round(b / total)})`;
}

export async function ambientColor(src: string): Promise<string | null> {
  try {
    const img = new Image();
    img.src = src;
    await img.decode();
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = SIZE;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, SIZE, SIZE);
    return pickColor(ctx.getImageData(0, 0, SIZE, SIZE).data);
  } catch {
    return null;
  }
}
