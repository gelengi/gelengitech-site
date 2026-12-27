// Mükerrer kitap kontrolü — hem arayüz (yazarken uyarı) hem Worker (kaydetmeden önce) aynı kuralları kullanır.
// Saf fonksiyonlar: tarayıcıya ve veritabanına bağımlı değildir.
//
// "same"    → aynı kitap: ad ve yazar aynı, yayınevi ve basım yılı çelişmiyor (biri boş olabilir)
// "similar" → aynı eser ama ayrı baskı olabilir: yayınevi, yıl veya ISBN farklı; ya da ad/yazar bilgisi tam örtüşmüyor

import type { Book, BookInput, DuplicateMatch } from '../types';
import { editDistance, fold, tokenize } from './coverText';

export type DuplicateCandidate = Pick<BookInput, 'title' | 'author' | 'publisher'> & {
  publicationYear?: number | null;
  isbn?: string | null;
};

/** "Kairos" = "Kairos Yayınları", "Altın Kitap" = "Altın Kitaplar": yayınevi adındaki genel kelimeler */
const PUBLISHER_NOISE = new Set([
  'yayin', 'yayini', 'yayinlari', 'yayinevi', 'yayincilik', 'yayincilari', 'nesriyat', 'basim', 'basimevi', 'matbaasi',
  'kitap', 'kitabi', 'kitaplar', 'kitaplari', 'kitabevi', 'kitapligi', 'edebiyat', 'kultur', 'turkiye', 'publishing', 'publishers', 'books',
  'as', 'ltd', 'sti', 've',
]);
const PUBLISHER_ALIASES: Record<string, string> = { yky: 'yapi kredi', dk: 'dogan' };
/** Ad farklı ciltlere aitse (1/2, I/II) kitaplar aynı sayılmaz */
const VOLUME_TOKEN = /^(?:\d+|i{1,3}|iv|vi{0,3}|ix|x)$/;

interface TitleKey {
  full: string;
  /** Alt başlıktan (":", " - ", "(") önceki kısım; alt başlık yoksa full ile aynı */
  main: string;
  volumes: string;
}

interface IndexedBook {
  book: Book;
  title: TitleKey;
  authors: string[][];
  publisher: string;
}

function titleKey(title: string): TitleKey {
  const tokens = tokenize(title);
  const mainPart = title.split(/:|\s[-–—]\s|\(/)[0] ?? title;
  const full = tokens.join('') || title.trim().toLocaleLowerCase('tr');
  return { full, main: tokenize(mainPart).join('') || full, volumes: tokens.filter((token) => VOLUME_TOKEN.test(token)).join(',') };
}

/** Her yazar kelimelerine ayrılır; "Harari, Yuval Noah" gibi tek kişilik yazım da aynı kelimeleri verir */
function authorKeys(author: string): string[][] {
  return author
    .split(/[,;&/]|\sve\s/)
    .map(tokenize)
    .filter((words) => words.length > 0);
}

function publisherKey(publisher: string): string {
  const alias = PUBLISHER_ALIASES[fold(publisher)];
  if (alias) return alias;
  const words = tokenize(publisher);
  const kept = words.filter((word) => !PUBLISHER_NOISE.has(word));
  return (kept.length > 0 ? kept : words).join(' ');
}

export function samePublisher(a: string, b: string): boolean {
  return publisherKey(a) === publisherKey(b);
}

/** "tolstoy" ↔ "tolstoi", "dostoyevski" ↔ "dostoevsky" */
function sameSurname(a: string, b: string): boolean {
  if (a === b) return true;
  const shorter = Math.min(a.length, b.length);
  if (shorter < 6) return false;
  return editDistance(a, b) <= (shorter >= 9 ? 2 : 1);
}

function samePerson(a: string[], b: string[]): boolean {
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  if (few.every((word) => many.includes(word))) return true; // "Livaneli" ⊂ "Zülfü Livaneli"
  if (!sameSurname(a[a.length - 1] ?? '', b[b.length - 1] ?? '')) return false;
  if (a.length === 1 || b.length === 1) return true;
  const [firstA = '', firstB = ''] = [a[0], b[0]];
  // "J. K. Rowling" ↔ "Joanne Rowling": kısaltılmış ad yalnızca baş harfiyle karşılaştırılır
  if (firstA.length === 1 || firstB.length === 1) return firstA[0] === firstB[0];
  return firstA === firstB;
}

function sameAuthor(a: string[][], b: string[][]): boolean {
  if (a.some((personA) => b.some((personB) => samePerson(personA, personB)))) return true;
  // "Soyad, Ad" yazımı virgülden bölündüğü için bütün kelimeler bir de sırasız karşılaştırılır
  const flatA = a.flat().sort().join(' ');
  return flatA === b.flat().sort().join(' ');
}

type TitleMatch = 'exact' | 'subtitle' | 'typo' | null;

function matchTitle(a: TitleKey, b: TitleKey): TitleMatch {
  if (a.full === b.full) return 'exact';
  const oneHasSubtitle = (a.main === a.full) !== (b.main === b.full);
  if (oneHasSubtitle && a.main === b.main) return 'subtitle';
  if (a.volumes !== b.volumes) return null;
  const shorter = Math.min(a.full.length, b.full.length);
  if (shorter >= 8 && editDistance(a.full, b.full) <= (shorter >= 14 ? 2 : 1)) return 'typo';
  return null;
}

export interface DuplicateIndex {
  find(candidate: DuplicateCandidate, ignoreId?: number): DuplicateMatch[];
}

/** Kitaplığı bir kez hazırlar; ardından her sorgu yalnızca karşılaştırma yapar */
export function createDuplicateIndex(books: readonly Book[]): DuplicateIndex {
  const indexed: IndexedBook[] = books.map((book) => ({
    book,
    title: titleKey(book.title),
    authors: authorKeys(book.author),
    publisher: publisherKey(book.publisher),
  }));

  return {
    find(candidate, ignoreId) {
      if (!candidate.title.trim()) return [];
      const title = titleKey(candidate.title);
      const authors = authorKeys(candidate.author);
      const publisher = publisherKey(candidate.publisher);
      const matches: DuplicateMatch[] = [];

      for (const entry of indexed) {
        const { book } = entry;
        if (book.id === ignoreId) continue;
        const sameIsbn = Boolean(candidate.isbn) && candidate.isbn === book.isbn;
        if (sameIsbn) {
          matches.push({ book, kind: 'same', reasons: ['ISBN aynı'] });
          continue;
        }
        const titleMatch = matchTitle(title, entry.title);
        if (!titleMatch) continue;
        const authorKnown = authors.length > 0 && entry.authors.length > 0;
        if (authorKnown && !sameAuthor(authors, entry.authors)) continue;
        // Yazar bilinmiyorsa yalnızca birebir aynı ad yeterli sayılır
        if (!authorKnown && titleMatch !== 'exact') continue;

        const reasons: string[] = [];
        if (titleMatch === 'subtitle') reasons.push('Birinde alt başlık var');
        if (titleMatch === 'typo') reasons.push('Kitap adının yazımı biraz farklı');
        if (!authorKnown && authors.length !== entry.authors.length) reasons.push('Birinde yazar bilgisi yok');
        if (publisher && entry.publisher && publisher !== entry.publisher) reasons.push('Yayınevi farklı');
        if (candidate.publicationYear && book.publicationYear && candidate.publicationYear !== book.publicationYear) reasons.push('Basım yılı farklı');
        if (candidate.isbn && book.isbn) reasons.push('ISBN farklı');
        matches.push({ book, kind: reasons.length === 0 ? 'same' : 'similar', reasons });
      }
      return matches.sort((a, b) => Number(b.kind === 'same') - Number(a.kind === 'same') || a.reasons.length - b.reasons.length);
    },
  };
}

/** Eski kayıt silinip yenisi eklenirken yeni kayıtta boş kalan alanlar eskisinden tamamlanır */
export function fillFromExisting(input: BookInput, existing: Book): BookInput {
  return {
    ...input,
    author: input.author || existing.author,
    publisher: input.publisher || existing.publisher,
    pageCount: input.pageCount || existing.pageCount,
    genre: input.genre || existing.genre,
    status: input.status === 'Okunmadı' ? existing.status : input.status,
    notes: input.notes || existing.notes,
    publicationYear: input.publicationYear ?? existing.publicationYear ?? null,
    isbn: input.isbn ?? existing.isbn ?? null,
    purchaseDate: input.purchaseDate || existing.purchaseDate || null,
    purchasePlace: input.purchasePlace || existing.purchasePlace,
    readingNote: input.readingNote || existing.readingNote,
  };
}
