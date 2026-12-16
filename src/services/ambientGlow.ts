/**
 * Port of Alder's Screen.kt filmGlow(): samples backdrop image on a small offscreen canvas
 * and computes a muted ambient glow rgba() color capped at ~70% lightness.
 */
export async function extractFilmGlow(imageUrl?: string): Promise<string> {
  if (!imageUrl) return "rgba(107, 138, 255, 0.22)";
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const w = 24;
        const h = 14;
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d");
        if (!ctx) return resolve("rgba(107, 138, 255, 0.22)");
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h).data;
        let r = 0,
          g = 0,
          b = 0;
        const count = w * h;
        for (let i = 0; i < data.length; i += 4) {
          r += data[i];
          g += data[i + 1];
          b += data[i + 2];
        }
        r /= count;
        g /= count;
        b /= count;
        const lightness = (Math.max(r, g, b) + Math.min(r, g, b)) / 2;
        const scale = lightness > 178.5 ? 178.5 / lightness : 1;
        resolve(
          `rgba(${Math.round(r * scale)}, ${Math.round(g * scale)}, ${Math.round(b * scale)}, 0.42)`
        );
      } catch {
        resolve("rgba(107, 138, 255, 0.22)");
      }
    };
    img.onerror = () => resolve("rgba(107, 138, 255, 0.22)");
    img.src = imageUrl;
  });
}
