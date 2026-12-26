// Canvas ile üretilen dokular: ahşap, parke, sırt atlası, etiketler. Dışarıdan görsel indirilmez.

import * as THREE from 'three';
import type { Placement } from './layout';
import type { HallTheme } from './themes';

export const SERIF = "'Playfair Display Variable', Georgia, serif";
export const SANS = "'Inter Variable', system-ui, sans-serif";

export function makeCanvas(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas desteklenmiyor');
  return [canvas, ctx];
}

export function toTexture(canvas: HTMLCanvasElement, anisotropy = 1): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = anisotropy;
  return texture;
}

function random(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

export function shade(hex: string, amount: number): string {
  const color = new THREE.Color(hex);
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  color.setHSL(hsl.h, hsl.s, Math.min(1, Math.max(0, hsl.l + amount)));
  return `#${color.getHexString()}`;
}

export function luminance(hex: string): number {
  const n = Number.parseInt(hex.slice(1), 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
}

export function woodTexture(base: string, dark: string): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(512, 512);
  const next = random(7);
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 260; i++) {
    const y = next() * 512;
    ctx.strokeStyle = dark;
    ctx.globalAlpha = 0.05 + next() * 0.16;
    ctx.lineWidth = 0.6 + next() * 2.4;
    ctx.beginPath();
    const bend = (next() - 0.5) * 16;
    ctx.moveTo(-10, y);
    ctx.bezierCurveTo(150, y + bend, 340, y - bend, 522, y + bend * 0.4);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  const texture = toTexture(canvas, 4);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

export function floorTexture(theme: HallTheme): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(1024, 1024);
  const next = random(21);
  const rows = 8;
  const height = 1024 / rows;
  for (let row = 0; row < rows; row++) {
    let x = -next() * 200;
    while (x < 1024) {
      const width = 260 + next() * 200;
      ctx.fillStyle = shade(theme.floor, (next() - 0.5) * 0.07);
      ctx.fillRect(x, row * height, width, height);
      for (let i = 0; i < 9; i++) {
        ctx.globalAlpha = 0.12;
        ctx.fillStyle = theme.floorLine;
        ctx.fillRect(x, row * height + next() * height, width, 1 + next() * 1.5);
      }
      ctx.globalAlpha = 0.8;
      ctx.fillStyle = theme.floorLine;
      ctx.fillRect(x + width - 2, row * height, 2, height);
      ctx.fillRect(x, (row + 1) * height - 2, width, 2);
      ctx.globalAlpha = 1;
      x += width;
    }
  }
  const texture = toTexture(canvas, 8);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/** Raf içi gölge: üst tahtanın altı ve köşeler koyulaşır */
export function nicheShadowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 128);
  const top = ctx.createLinearGradient(0, 0, 0, 128);
  top.addColorStop(0, 'rgba(0,0,0,0.78)');
  top.addColorStop(0.45, 'rgba(0,0,0,0.22)');
  top.addColorStop(1, 'rgba(0,0,0,0.38)');
  ctx.fillStyle = top;
  ctx.fillRect(0, 0, 256, 128);
  for (const [from, to] of [[0, 34], [256, 222]] as const) {
    const side = ctx.createLinearGradient(from, 0, to, 0);
    side.addColorStop(0, 'rgba(0,0,0,0.6)');
    side.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = side;
    ctx.fillRect(0, 0, 256, 128);
  }
  return toTexture(canvas);
}

/** Yukarıdan aşağı sönen lamba ışığı */
export function lightWashTexture(color: string): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(256, 256);
  const { r, g, b } = new THREE.Color(color).convertLinearToSRGB();
  const rgb = [r, g, b].map((v) => Math.round(v * 255)).join(',');
  const glow = ctx.createRadialGradient(128, 0, 4, 128, 0, 250);
  glow.addColorStop(0, `rgba(${rgb},0.75)`);
  glow.addColorStop(0.35, `rgba(${rgb},0.26)`);
  glow.addColorStop(1, `rgba(${rgb},0)`);
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 256, 256);
  // Yan kenarlarda sıfıra iner; komşu dolapların ışığı dikiş izi bırakmadan birleşir
  const sides = ctx.createLinearGradient(0, 0, 256, 0);
  sides.addColorStop(0, 'rgba(0,0,0,0)');
  sides.addColorStop(0.5, 'rgba(0,0,0,1)');
  sides.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.globalCompositeOperation = 'destination-in';
  ctx.fillStyle = sides;
  ctx.fillRect(0, 0, 256, 256);
  return toTexture(canvas);
}

export function roundGlowTexture(): THREE.CanvasTexture {
  const [canvas, ctx] = makeCanvas(64, 64);
  const glow = ctx.createRadialGradient(32, 32, 0, 32, 32, 32);
  glow.addColorStop(0, 'rgba(255,255,255,1)');
  glow.addColorStop(1, 'rgba(255,255,255,0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, 64, 64);
  return toTexture(canvas);
}

function fitText(ctx: CanvasRenderingContext2D, text: string, width: number): string {
  if (ctx.measureText(text).width <= width) return text;
  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (ctx.measureText(`${text.slice(0, mid).trimEnd()}…`).width <= width) low = mid;
    else high = mid - 1;
  }
  return `${text.slice(0, low).trimEnd()}…`;
}

export function labelTexture(text: string, theme: HallTheme, options: { height: number; font: string; plate: boolean; maxWidth?: number }): { texture: THREE.CanvasTexture; aspect: number } {
  const { height, font, plate, maxWidth = 1400 } = options;
  const [, probe] = makeCanvas(1, 1);
  probe.font = font;
  const label = fitText(probe, text, maxWidth);
  const width = Math.ceil(probe.measureText(label).width + height * 0.9);
  const [canvas, ctx] = makeCanvas(width, height);
  if (plate) {
    const metal = ctx.createLinearGradient(0, 0, 0, height);
    metal.addColorStop(0, shade(theme.metal, 0.12));
    metal.addColorStop(0.5, theme.metal);
    metal.addColorStop(1, shade(theme.metal, -0.14));
    ctx.fillStyle = metal;
    ctx.beginPath();
    ctx.roundRect(0, 0, width, height, height * 0.16);
    ctx.fill();
    ctx.strokeStyle = 'rgba(0,0,0,0.28)';
    ctx.lineWidth = height * 0.03;
    ctx.stroke();
  }
  ctx.font = font;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = plate ? theme.plaqueText : theme.sign;
  ctx.fillText(label, width / 2, height * 0.54);
  return { texture: toTexture(canvas, 8), aspect: width / height };
}

// ------------------------------------------------------------------ sırt atlası

export interface UvRect {
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

export interface SpineAtlas {
  canvas: HTMLCanvasElement;
  spines: Map<number, UvRect>;
}

interface Slot {
  placement: Placement;
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Atlas yerleşimi çizimden ayrı: UV'ler hemen hazır olur, çizim dolap yaklaşınca yapılır */
export function planAtlas(placements: readonly Placement[], pxPerMetre: number, width: number): { slots: Slot[]; width: number; height: number; rects: Map<number, UvRect> } {
  const slots: Slot[] = [];
  const pad = 2;
  let x = pad;
  let y = pad;
  let rowHeight = 0;
  for (const placement of placements) {
    const w = Math.max(14, Math.round(placement.thickness * pxPerMetre));
    const h = Math.round(placement.height * pxPerMetre);
    if (x + w + pad > width) {
      x = pad;
      y += rowHeight + pad * 2;
      rowHeight = 0;
    }
    slots.push({ placement, x, y, w, h });
    x += w + pad * 2;
    rowHeight = Math.max(rowHeight, h);
  }
  const height = Math.max(4, y + rowHeight + pad);
  const rects = new Map(
    slots.map((slot) => [slot.placement.book.id, { u0: slot.x / width, u1: (slot.x + slot.w) / width, v0: 1 - (slot.y + slot.h) / height, v1: 1 - slot.y / height }]),
  );
  return { slots, width, height, rects };
}

export function spineColor(placement: Placement, theme: HallTheme): string {
  return theme.spines[placement.hash % theme.spines.length] ?? '#555555';
}

function drawSpine(ctx: CanvasRenderingContext2D, slot: Slot, theme: HallTheme): void {
  const { placement, x, y, w, h } = slot;
  const { book, hash } = placement;
  const base = spineColor(placement, theme);
  const light = luminance(base) > 0.58;
  const ink = light ? '#2a211a' : '#f7eddc';
  const gold = light ? shade(theme.gold, -0.3) : theme.gold;
  const style = (hash >> 13) % 4;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x - 1, y - 1, w + 2, h + 2);
  ctx.clip();
  ctx.fillStyle = base;
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);

  // Başlık bandı
  const band = shade(base, light ? -0.12 : -0.09);
  if (style === 1) {
    ctx.fillStyle = band;
    ctx.fillRect(x, y + h * 0.12, w, h * 0.6);
  } else if (style === 2) {
    ctx.fillStyle = band;
    ctx.fillRect(x, y, w, h * 0.09);
    ctx.fillRect(x, y + h * 0.88, w, h * 0.12);
  }

  // Yaldız çizgiler
  ctx.fillStyle = gold;
  ctx.globalAlpha = 0.85;
  const line = Math.max(1, h * 0.005);
  const rules = style === 0 ? [0.055, 0.075, 0.9] : style === 1 ? [0.115, 0.722] : style === 2 ? [0.092, 0.874] : [0.05, 0.93, 0.95];
  for (const at of rules) ctx.fillRect(x + w * 0.06, y + h * at, w * 0.88, line);
  ctx.globalAlpha = 1;

  // Okuma durumu: okunuyor → kırmızı ayraç, okundu → küçük yaldız nokta
  if (book.status === 'Okunuyor') {
    ctx.fillStyle = '#d3382f';
    ctx.fillRect(x + w * 0.62, y, Math.max(3, w * 0.16), h * 0.16);
  } else if (book.status === 'Okundu') {
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.arc(x + w / 2, y + h * 0.965, Math.max(1.6, h * 0.0095), 0, Math.PI * 2);
    ctx.fill();
  }

  // Yazı aşağıdan yukarı okunur (Türkçe yayınlarda yaygın yön)
  ctx.translate(x + w / 2, y + h * 0.855);
  ctx.rotate(-Math.PI / 2);
  ctx.textBaseline = 'middle';
  ctx.fillStyle = ink;
  const run = h * 0.74;
  const twoLines = w > h * 0.19 && book.author !== '';
  const titleSize = Math.min(h * 0.082, w * (twoLines ? 0.4 : 0.56));
  ctx.font = `600 ${titleSize}px ${SERIF}`;
  if (twoLines) {
    ctx.fillText(fitText(ctx, book.title, run), 0, -w * 0.15);
    ctx.font = `500 ${Math.min(h * 0.045, w * 0.24)}px ${SANS}`;
    ctx.globalAlpha = 0.8;
    ctx.fillText(fitText(ctx, book.author.toLocaleUpperCase('tr'), run), 0, w * 0.24);
  } else {
    const title = fitText(ctx, book.title, run);
    ctx.fillText(title, 0, 0);
    const used = ctx.measureText(title).width + h * 0.035;
    if (book.author && run - used > h * 0.14) {
      ctx.font = `500 ${Math.min(h * 0.042, w * 0.36)}px ${SANS}`;
      ctx.globalAlpha = 0.75;
      ctx.fillText(fitText(ctx, book.author.toLocaleUpperCase('tr'), run - used), used, 0);
    }
  }
  ctx.restore();

  // Yuvarlak sırt hissi
  const round = ctx.createLinearGradient(x, 0, x + w, 0);
  round.addColorStop(0, 'rgba(0,0,0,0.5)');
  round.addColorStop(0.16, 'rgba(0,0,0,0.05)');
  round.addColorStop(0.34, 'rgba(255,255,255,0.17)');
  round.addColorStop(0.6, 'rgba(0,0,0,0)');
  round.addColorStop(1, 'rgba(0,0,0,0.5)');
  ctx.fillStyle = round;
  ctx.fillRect(x - 1, y - 1, w + 2, h + 2);
}

export function drawAtlas(plan: ReturnType<typeof planAtlas>, theme: HallTheme): HTMLCanvasElement {
  const [canvas, ctx] = makeCanvas(plan.width, plan.height);
  for (const slot of plan.slots) drawSpine(ctx, slot, theme);
  return canvas;
}

/** Kapağı olmayan (ya da henüz yüklenmemiş) kitap için ön yüz */
export function plainCoverCanvas(placement: Placement, theme: HallTheme, inside = false): HTMLCanvasElement {
  const { book } = placement;
  const [canvas, ctx] = makeCanvas(400, 606);
  const base = inside ? '#f4ecdd' : spineColor(placement, theme);
  const light = inside || luminance(base) > 0.58;
  ctx.fillStyle = base;
  ctx.fillRect(0, 0, 400, 606);
  ctx.strokeStyle = inside ? 'rgba(90,70,45,0.35)' : light ? shade(theme.gold, -0.3) : theme.gold;
  ctx.lineWidth = 3;
  ctx.strokeRect(24, 24, 352, 558);
  ctx.fillStyle = light ? '#2a211a' : '#f7eddc';
  ctx.textAlign = 'center';
  ctx.font = `600 40px ${SERIF}`;
  const words = book.title.split(/\s+/);
  const lines: string[] = [];
  for (const word of words) {
    const current = lines[lines.length - 1];
    if (current && ctx.measureText(`${current} ${word}`).width < 310) lines[lines.length - 1] = `${current} ${word}`;
    else lines.push(word);
  }
  const shown = lines.slice(0, 6);
  shown.forEach((text, i) => ctx.fillText(fitText(ctx, text, 320), 200, 190 + i * 50));
  ctx.font = `500 22px ${SANS}`;
  ctx.globalAlpha = 0.75;
  if (book.author) ctx.fillText(fitText(ctx, book.author, 320), 200, 220 + shown.length * 50);
  const foot = [book.publisher, book.publicationYear].filter(Boolean).join(' · ');
  if (foot) ctx.fillText(fitText(ctx, foot, 320), 200, 545);
  return canvas;
}
