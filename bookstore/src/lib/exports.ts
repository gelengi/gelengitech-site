// Dışa aktarma: Excel (.xlsx) ve kapak fotoğrafları yedeği (.zip)

import type { Book } from '../types';
import { sortByAuthorTitle } from './filters';
import { createXlsx } from './xlsx';

function todayStamp(): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function triggerDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const EXCEL_HEADER = ['#', 'Yazar', 'Kitap Adı', 'Yayınevi', 'Tür', 'Sayfa Sayısı', 'Basım Yılı', 'Durum', 'Alış Tarihi', 'Nereden Alındı', 'Okuma Notu', 'Notlar'] as const;

export async function exportToExcel(books: readonly Book[]): Promise<void> {
  const rows = sortByAuthorTitle(books).map((book, index) => [
    index + 1,
    book.author,
    book.title,
    book.publisher,
    book.genre,
    book.pageCount || '',
    book.publicationYear ?? '',
    book.status,
    book.purchaseDate ?? '',
    book.purchasePlace,
    book.readingNote,
    book.notes,
  ]);
  triggerDownload(await createXlsx('Kitaplığım', EXCEL_HEADER, rows), `kitapligim_${todayStamp()}.xlsx`);
}

function safeFileName(value: string): string {
  return value.replace(/[\\/:*?"<>|]+/g, '').replace(/\s+/g, ' ').trim().slice(0, 80) || 'kitap';
}

/** Tüm kapakları bookstore_photos_TARIH.zip olarak indirir (books.json ile birlikte) */
export async function backupPhotos(
  books: readonly Book[],
  coverUrl: (book: Book) => string,
  onProgress?: (done: number, total: number) => void,
): Promise<{ photos: number; failed: number }> {
  const { default: JSZip } = await import('jszip');
  const zip = new JSZip();
  const folder = zip.folder('kapaklar') ?? zip;
  const withCovers = books.filter((book) => book.imageUrl);
  let photos = 0;
  let failed = 0;

  for (let i = 0; i < withCovers.length; i++) {
    const book = withCovers[i];
    if (!book) continue;
    try {
      const response = await fetch(coverUrl(book));
      if (!response.ok) throw new Error(String(response.status));
      const blob = await response.blob();
      const ext = blob.type === 'image/png' ? 'png' : blob.type === 'image/webp' ? 'webp' : 'jpg';
      folder.file(`${book.id} - ${safeFileName(`${book.author} - ${book.title}`)}.${ext}`, blob);
      photos++;
    } catch {
      failed++;
    }
    onProgress?.(i + 1, withCovers.length);
  }

  zip.file('books.json', JSON.stringify(books, null, 2));
  const content = await zip.generateAsync({ type: 'blob' });
  triggerDownload(content, `bookstore_photos_${todayStamp()}.zip`);
  return { photos, failed };
}
