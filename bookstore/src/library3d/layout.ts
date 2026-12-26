// Kitapları dolaplara ve raflara yerleştirir. Saf hesaplama: three.js'e bağımlı değildir.
// Ölçüler metre cinsindendir; sırtlar okunabilsin diye kalınlıklar gerçeğinden biraz fazladır.

import type { Book } from '../types';
import { trCollator, sortByAuthorTitle } from '../lib/filters';
import { hashString } from '../lib/hash';

export type Arrangement = 'genre' | 'author' | 'status';

export const ARRANGEMENTS: Record<Arrangement, string> = {
  genre: 'Türe göre',
  author: 'Yazara göre',
  status: 'Okuma durumuna göre',
};

export const CASE = {
  inner: 1.5,
  pitch: 1.6, // iki dolabın merkezleri arası
  rows: 4,
  rowPitch: 0.4,
  base: 0.2, // en alt rafın üst yüzeyi
  depth: 0.27,
  board: 0.026,
  top: 0.2 + 4 * 0.4,
} as const;

const EDGE = 0.02;
const DISPLAY_SLOT = 0.225;
const GROUP_GAP = 0.05;

export interface Placement {
  book: Book;
  index: number; // kitaplıktaki sıra (klavye gezintisi)
  caseIndex: number;
  row: number;
  x: number;
  y: number;
  z: number;
  thickness: number;
  height: number;
  depth: number;
  faceOut: boolean; // kapağı öne dönük sergilenir
  lean: number; // yandaki kitaba yaslanma açısı
  hash: number;
}

export interface ShelfLabel {
  text: string;
  caseIndex: number;
  row: number;
  x: number; // etiketin sol kenarı
}

export interface Section {
  key: string;
  label: string;
  count: number;
  x: number; // kameranın gideceği yer
  endX: number;
}

export interface LibraryLayout {
  placements: Placement[];
  labels: ShelfLabel[];
  sections: Section[];
  plaques: string[]; // dolap başlıkları
  caseCount: number;
}

export function caseCenter(caseIndex: number): number {
  return caseIndex * CASE.pitch;
}

export function rowFloor(row: number): number {
  // 0 en üst raf: okuma sırası yukarıdan aşağıya
  return CASE.base + (CASE.rows - 1 - row) * CASE.rowPitch;
}

interface Group {
  key: string;
  label: string;
  books: Book[];
}

function firstLetter(author: string): string {
  const letter = author.trim().charAt(0).toLocaleUpperCase('tr').normalize('NFD').charAt(0);
  // Türkçe harfler kendi başlığını korur, diğer aksanlı harfler (É, Á) yalın haline iner
  const own = author.trim().charAt(0).toLocaleUpperCase('tr');
  if (/[ÇĞİÖŞÜ]/.test(own)) return own;
  return /\p{L}/u.test(letter) ? letter : '#';
}

export function groupBooks(books: readonly Book[], arrangement: Arrangement): Group[] {
  const map = new Map<string, Book[]>();
  for (const book of sortByAuthorTitle(books)) {
    const key = arrangement === 'genre' ? book.genre.trim() : arrangement === 'author' ? firstLetter(book.author) : book.status;
    const list = map.get(key);
    if (list) list.push(book);
    else map.set(key, [book]);
  }
  const groups = [...map].map(([key, list]) => ({
    key,
    label: key || 'Türü belirsiz',
    books: list,
  }));
  if (arrangement === 'author') {
    return groups.map((group) => (group.key === '#' ? { ...group, label: 'Yazarı belirsiz' } : group)).sort((a, b) => Number(a.key === '#') - Number(b.key === '#') || trCollator.compare(a.key, b.key));
  }
  if (arrangement === 'status') {
    const order = ['Okunuyor', 'Okunmadı', 'Okundu'];
    return groups.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  }
  // Büyük bölümler başta; "Diğer" ve türü girilmemişler sonda
  const last = (group: Group) => (group.key === '' ? 2 : group.key === 'Diğer' ? 1 : 0);
  return groups.sort((a, b) => last(a) - last(b) || b.books.length - a.books.length || trCollator.compare(a.label, b.label));
}

export function bookSize(book: Book, hash: number): { thickness: number; height: number; depth: number } {
  const thickness = book.pageCount > 0 ? Math.min(0.082, Math.max(0.034, 0.028 + book.pageCount * 0.00007)) : 0.042 + ((hash >> 4) % 10) * 0.0012;
  const height = 0.245 + ((hash >> 9) % 14) * 0.0055;
  return { thickness, height, depth: height * 0.66 };
}

export function buildLayout(books: readonly Book[], arrangement: Arrangement): LibraryLayout {
  const groups = groupBooks(books, arrangement);
  const placements: Placement[] = [];
  const labels: ShelfLabel[] = [];
  const sections: Section[] = [];
  const plaqueSets: string[][] = [];

  let caseIndex = 0;
  let row = 0;
  let cursor = EDGE; // raf içinde soldan itibaren
  let rowCount = 0;

  const left = () => caseCenter(caseIndex) - CASE.inner / 2;
  // Göz hizasındaki iki rafta kapaklar öne dönük durur
  const displayStart = () => row === 1 && caseIndex % 2 === 1;
  const displayEnd = () => (row === 1 && caseIndex % 2 === 0) || row === 2;
  const limit = () => CASE.inner - EDGE - (displayEnd() ? DISPLAY_SLOT * 2 : 0);

  const nextRow = () => {
    row += 1;
    if (row >= CASE.rows) {
      row = 0;
      caseIndex += 1;
    }
    cursor = EDGE;
    rowCount = 0;
  };

  const place = (book: Book, hash: number, size: ReturnType<typeof bookSize>, extra: Partial<Placement>) => {
    placements.push({
      book,
      hash,
      ...size,
      index: placements.length,
      caseIndex,
      row,
      x: 0,
      y: rowFloor(row) + size.height / 2,
      z: CASE.depth / 2 - 0.022 - size.depth / 2,
      faceOut: false,
      lean: 0,
      ...extra,
    });
  };

  /** Raf doldu: sağdaki sergi yerlerine sıradaki kapaklı kitapları koyar, sonra alt rafa geçer */
  const fillDisplayAndAdvance = (queue: Book[]) => {
    if (displayEnd()) {
      for (let slot = 0; slot < 2; slot++) {
        const at = queue.findIndex((item) => item.imageUrl);
        const shown = at >= 0 ? queue.splice(at, 1)[0] : undefined;
        if (!shown) break;
        const hash = hashString(`${shown.id}-${shown.title}`);
        place(shown, hash, bookSize(shown, hash), {
          faceOut: true,
          x: left() + CASE.inner - EDGE - DISPLAY_SLOT * (1.5 - slot),
          z: CASE.depth / 2 - 0.07,
        });
      }
    }
    nextRow();
  };

  for (const group of groups) {
    const queue = [...group.books];
    const firstIndex = placements.length;
    // Bölümler arasında küçük bir boşluk bırakılır; raflar yarım kalmasın diye aynı rafta sürerler
    if (rowCount > 0) {
      cursor += GROUP_GAP;
      if (cursor + 0.2 > limit()) fillDisplayAndAdvance(queue);
    }
    let labelled = false;
    while (queue.length > 0) {
      const book = queue[0];
      if (!book) break;
      const hash = hashString(`${book.id}-${book.title}`);
      const size = bookSize(book, hash);

      const label = () => {
        if (labelled) return;
        labels.push({ text: group.label, caseIndex, row, x: left() + cursor });
        const set = (plaqueSets[caseIndex] ??= []);
        if (!set.includes(group.label)) set.push(group.label);
        labelled = true;
      };

      // Sol baştaki sergi yeri
      if (displayStart() && rowCount < 2 && book.imageUrl) {
        label();
        place(book, hash, size, { faceOut: true, x: left() + cursor + DISPLAY_SLOT / 2, z: CASE.depth / 2 - 0.07 });
        cursor += DISPLAY_SLOT;
        rowCount += 1;
        queue.shift();
        continue;
      }
      if (cursor + size.thickness > limit()) {
        fillDisplayAndAdvance(queue);
        labelled = false;
        continue;
      }
      label();
      place(book, hash, size, { x: left() + cursor + size.thickness / 2 });
      cursor += size.thickness + 0.0015;
      rowCount += 1;
      queue.shift();
    }
    // Bölümün son kitabı, yanında boşluk varsa hafifçe yaslanır
    const tail = placements[placements.length - 1];
    if (tail && !tail.faceOut && rowCount > 4 && cursor + 0.07 < limit()) {
      const angle = 0.16;
      const start = tail.x - tail.thickness / 2;
      const width = tail.height * Math.sin(angle) + tail.thickness * Math.cos(angle);
      tail.lean = angle;
      tail.x = start + width / 2;
      tail.y = rowFloor(tail.row) + (tail.height * Math.cos(angle) + tail.thickness * Math.sin(angle)) / 2;
      cursor = start - left() + width;
    }
    const first = placements[firstIndex];
    if (first && tail) sections.push({ key: group.key, label: group.label, count: group.books.length, x: caseCenter(first.caseIndex), endX: caseCenter(tail.caseIndex) });
  }

  const caseCount = Math.max(1, (placements[placements.length - 1]?.caseIndex ?? 0) + 1);
  const plaques = Array.from({ length: caseCount }, (_, i) => {
    const names = plaqueSets[i] ?? [];
    return names.length > 3 ? `${names.slice(0, 2).join(' · ')} ve diğerleri` : names.join(' · ');
  });
  return { placements, labels, sections, plaques, caseCount };
}

/** Aynı rafta/yakın raflarda klavyeyle gezinti */
export function neighbour(layout: LibraryLayout, current: Placement, direction: 'left' | 'right' | 'up' | 'down'): Placement {
  if (direction === 'left' || direction === 'right') {
    const row = layout.placements.filter((item) => item.row === current.row).sort((a, b) => a.x - b.x);
    const at = row.indexOf(current);
    return row[at + (direction === 'right' ? 1 : -1)] ?? current;
  }
  const targetRow = current.row + (direction === 'down' ? 1 : -1);
  let best = current;
  let distance = Infinity;
  for (const item of layout.placements) {
    if (item.row !== targetRow) continue;
    const d = Math.abs(item.x - current.x);
    if (d < distance) {
      best = item;
      distance = d;
    }
  }
  return best;
}
