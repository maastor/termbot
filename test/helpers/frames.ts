import jpeg from 'jpeg-js';

/** A synthetic "page" JPEG: white page, dark header bar, a blue button and a red dot at (x, y). */
export function pageJpeg(w = 320, h = 200, dot: { x: number; y: number } = { x: 40, y: 40 }): Buffer {
  const data = Buffer.alloc(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = (y * w + x) * 4;
    let c = [255, 255, 255];
    if (y < h * 0.15) c = [20, 24, 38];
    else if (x > w * 0.3 && x < w * 0.7 && y > h * 0.6 && y < h * 0.75) c = [37, 99, 235];
    if (Math.abs(x - dot.x) < 6 && Math.abs(y - dot.y) < 6) c = [220, 30, 30];
    data[i] = c[0]; data[i + 1] = c[1]; data[i + 2] = c[2]; data[i + 3] = 255;
  }
  return jpeg.encode({ width: w, height: h, data }, 80).data;
}
