// Ortak tipler — hem web uygulaması hem Worker API tarafından kullanılır.
// İleride mobil uygulama da aynı sözleşmeyi (API yanıtlarını) kullanacak.

export const READING_STATUSES = ['Okunmadı', 'Okunuyor', 'Okundu'] as const;
export type ReadingStatus = (typeof READING_STATUSES)[number];

export interface Book {
  id: number;
  title: string; // Kitap adı
  author: string; // Yazar
  publisher: string; // Yayınevi
  pageCount: number; // Sayfa sayısı
  genre: string; // Tür (Roman, Tarih, Felsefe, Bilim vb.)
  imageUrl: string; // Kapak görseli URL'i (API: /bookstore/api/books/:id/cover?v=...) — yoksa ''
  status: ReadingStatus; // Okuma durumu
  notes: string; // Kişisel notlar / alıntılar
  publicationYear?: number; // Basım yılı
  isbn?: string; // ISBN-13 (varsa)
  purchaseDate?: string; // Alış tarihi (YYYY-AA-GG)
  purchasePlace: string; // Nereden alındı (kitapçı, site, hediye…)
  readingNote: string; // Okuduktan sonra kısa not / değerlendirme
  createdAt: string; // ISO tarih
  updatedAt: string; // ISO tarih
}

export interface BookDetails {
  title: string;
  author: string;
  publisher: string;
  pageCount: number;
  genre: string;
  publicationYear?: number;
  /** Çevrimiçi kaynaktan bulunan kapak görseli (Google Books / Open Library) */
  coverUrl?: string;
  /** Bilginin geldiği kaynak */
  source?: 'Google Books' | 'Open Library';
}

/** POST/PUT gövdesi */
export interface BookInput {
  title: string;
  author: string;
  publisher: string;
  pageCount: number;
  genre: string;
  status: ReadingStatus;
  notes: string;
  publicationYear?: number | null;
  isbn?: string | null;
  purchaseDate?: string | null;
  purchasePlace?: string;
  readingNote?: string;
  /** data:image/jpeg;base64,... — yeni kapak. null => kapağı kaldır, undefined => değiştirme */
  image?: string | null;
  /** Çevrimiçi kapak URL'i; sunucu indirip saklar (yalnızca izinli alan adları) */
  coverUrl?: string | null;
  /**
   * Yalnızca POST: 'ask' → aynı veya benzer kitap kayıtlıysa eklenmez, 409 ile kayıtlar döner; 'add' → yine de eklenir.
   * Alanı göndermeyen eski istemciler (ör. güncellenmemiş mobil uygulama) kontrolsüz ekler.
   */
  onDuplicate?: 'ask' | 'add';
}

/** Eklenmek istenen kitapla eşleşen kayıt */
export interface DuplicateMatch {
  book: Book;
  /** same: aynı kitap; similar: aynı eserin ayrı baskısı olabilir */
  kind: 'same' | 'similar';
  /** Neden kesin aynı sayılmadığı (ör. "Yayınevi farklı") veya eşleşme nedeni */
  reasons: string[];
}

export interface ApiError {
  error: string;
  /** 409 yanıtında: kayıtlı eşleşmeler */
  duplicates?: DuplicateMatch[];
}

export interface LoginResponse {
  token: string;
  expiresAt: string;
}

export function isReadingStatus(value: unknown): value is ReadingStatus {
  return typeof value === 'string' && (READING_STATUSES as readonly string[]).includes(value);
}

export function nextStatus(status: ReadingStatus): ReadingStatus {
  const index = READING_STATUSES.indexOf(status);
  return READING_STATUSES[(index + 1) % READING_STATUSES.length] ?? 'Okunmadı';
}
