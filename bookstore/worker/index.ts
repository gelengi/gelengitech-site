/**
 * gelengitech.com Worker
 * - /bookstore/api/*  → Kitaplığım REST API (Cloudflare D1)
 * - diğer her şey     → statik site (Astro + bookstore derlemesi, ASSETS)
 *
 * Okuma uçları herkese açık; yazma uçları sahip girişi (Bearer token) ister.
 * Aynı API ileride mobil uygulama tarafından da kullanılacak (CORS açık, cookie yok).
 */
import {
  isReadingStatus,
  type Book,
  type BookInput,
  type LoginResponse,
  type ReadingStatus,
  type DuplicateMatch,
} from '../src/types';
import { createDuplicateIndex } from '../src/lib/duplicates';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** `wrangler secret put ADMIN_PASSWORD` */
  ADMIN_PASSWORD?: string;
  /** `wrangler secret put SESSION_SECRET` (uzun rastgele bir metin) */
  SESSION_SECRET?: string;
  /** İsteğe bağlı: `wrangler secret put GOOGLE_BOOKS_API_KEY` — kapak tanımada Google Books araması için */
  GOOGLE_BOOKS_API_KEY?: string;
  /** İsteğe bağlı: `wrangler secret put ANTHROPIC_API_KEY` — kapak fotoğrafını Claude Haiku ile okumak için */
  ANTHROPIC_API_KEY?: string;
  /** Cloudflare Images bağlantısı — küçük kapaklar için; yoksa/kota dolarsa özgün kapak verilir */
  IMAGES?: ImagesBinding;
}

const API_PREFIX = '/bookstore/api';
const TOKEN_TTL_DAYS = 30;
const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
/** İstek gövdesi üst sınırı (3 MB görselin base64 hali + form alanları) */
const MAX_BODY_BYTES = 6 * 1024 * 1024;
/** Raflarda ve ızgarada kullanılan küçük kapak genişliği (px) */
const THUMB_WIDTH = 360;
/** Giriş koruması: aynı IP'den bu süre içinde en fazla bu kadar deneme */
const LOGIN_WINDOW_MS = 15 * 60_000;
const LOGIN_MAX_ATTEMPTS = 8;
const COVER_MIMES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif']);
const COVER_HOSTS = new Set([
  'books.google.com',
  'books.googleusercontent.com',
  'covers.openlibrary.org',
]);

interface BookRow {
  id: number;
  title: string;
  author: string;
  publisher: string;
  page_count: number;
  genre: string;
  status: string;
  notes: string;
  publication_year: number | null;
  isbn: string | null;
  purchase_date: string | null;
  purchase_place: string | null;
  reading_note: string | null;
  created_at: string;
  updated_at: string;
  cover_updated_at: string | null;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly headers: Record<string, string> = {},
  ) {
    super(message);
  }
}

class DuplicateError extends HttpError {
  constructor(public readonly duplicates: DuplicateMatch[]) {
    super(409, 'Bu kitap zaten kayıtlı görünüyor');
  }
}

// ---------------------------------------------------------------- helpers

const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, If-None-Match',
  'Access-Control-Expose-Headers': 'ETag',
  'Access-Control-Max-Age': '86400',
};

/** API yanıtları hiçbir zaman sayfa olarak çalıştırılmamalı */
const SECURITY_HEADERS: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
};

function json(data: unknown, status = 200, extra: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...CORS_HEADERS,
      ...SECURITY_HEADERS,
      ...extra,
    },
  });
}

function nowIso(): string {
  return new Date().toISOString();
}

function rowToBook(row: BookRow): Book {
  return {
    id: row.id,
    title: row.title,
    author: row.author,
    publisher: row.publisher,
    pageCount: row.page_count,
    genre: row.genre,
    status: isReadingStatus(row.status) ? row.status : 'Okunmadı',
    notes: row.notes,
    publicationYear: row.publication_year ?? undefined,
    isbn: row.isbn ?? undefined,
    purchaseDate: row.purchase_date ?? undefined,
    purchasePlace: row.purchase_place ?? '',
    readingNote: row.reading_note ?? '',
    imageUrl: row.cover_updated_at
      ? `${API_PREFIX}/books/${row.id}/cover?v=${encodeURIComponent(row.cover_updated_at)}`
      : '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------------------------------------------------------------- şema güncellemesi
// Sonradan eklenen kolonlar: Worker ilk istekte eksik olanları ekler (D1 konsolunda elle migration gerekmez,
// production ve preview veritabanları kendiliğinden güncellenir).
const ADDED_COLUMNS: ReadonlyArray<[name: string, definition: string]> = [
  ['purchase_date', 'TEXT'],
  ['purchase_place', "TEXT NOT NULL DEFAULT ''"],
  ['reading_note', "TEXT NOT NULL DEFAULT ''"],
];
const EXTRA_SCHEMA: readonly string[] = [
  // Liste sorgusu kapak tarihini bu indeksten okur; indeks olmadan SQLite her satırda ~150 KB'lık görselin üzerinden geçiyor
  'CREATE INDEX IF NOT EXISTS idx_covers_version ON covers (book_id, updated_at)',
  // Küçük kapaklar: ilk istekte üretilir, kapak değişince yenilenir
  'CREATE TABLE IF NOT EXISTS thumbs (book_id INTEGER PRIMARY KEY, source_updated_at TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL)',
  // Giriş denemeleri (IP'nin kendisi değil, HMAC özeti tutulur)
  'CREATE TABLE IF NOT EXISTS login_attempts (ip_hash TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_start INTEGER NOT NULL)',
];
let schemaReady: Promise<void> | null = null;

function ensureSchema(env: Env): Promise<void> {
  if (!schemaReady) {
    schemaReady = (async () => {
      const { results } = await env.DB.prepare('PRAGMA table_info(books)').all<{ name: string }>();
      const existing = new Set(results.map((column) => column.name));
      const missing = ADDED_COLUMNS.filter(([name]) => !existing.has(name));
      await env.DB.batch(EXTRA_SCHEMA.map((sql) => env.DB.prepare(sql)));
      for (const [name, definition] of missing) {
        try {
          await env.DB.prepare(`ALTER TABLE books ADD COLUMN ${name} ${definition}`).run();
        } catch (error) {
          // Aynı anda başka bir istek eklemiş olabilir
          if (!String(error).includes('duplicate column')) throw error;
        }
      }
    })();
    schemaReady.catch(() => {
      schemaReady = null;
    });
  }
  return schemaReady;
}

const SELECT_BOOKS = `
  SELECT b.*, c.updated_at AS cover_updated_at
  FROM books b LEFT JOIN covers c INDEXED BY idx_covers_version ON c.book_id = b.id`;

/** Alış bilgisi ve kişisel notlar yalnızca sahibe gider */
function publicBook(book: Book): Book {
  return { ...book, notes: '', readingNote: '', purchasePlace: '', purchaseDate: undefined };
}

async function getBook(env: Env, id: number): Promise<Book> {
  const row = await env.DB.prepare(`${SELECT_BOOKS} WHERE b.id = ?`).bind(id).first<BookRow>();
  if (!row) throw new HttpError(404, 'Kitap bulunamadı');
  return rowToBook(row);
}

async function readJson<T>(request: Request): Promise<T> {
  if (Number(request.headers.get('Content-Length') ?? 0) > MAX_BODY_BYTES) throw new HttpError(413, 'İstek çok büyük');
  try {
    return (await request.json()) as T;
  } catch {
    throw new HttpError(400, 'Geçersiz JSON gövdesi');
  }
}

function str(value: unknown, field: string, max: number, required = false): string {
  if (value === undefined || value === null) {
    if (required) throw new HttpError(400, `${field} zorunludur`);
    return '';
  }
  if (typeof value !== 'string') throw new HttpError(400, `${field} metin olmalıdır`);
  const trimmed = value.trim();
  if (required && !trimmed) throw new HttpError(400, `${field} zorunludur`);
  if (trimmed.length > max) throw new HttpError(400, `${field} en fazla ${max} karakter olabilir`);
  return trimmed;
}

function int(value: unknown, field: string, min: number, max: number): number | null {
  if (value === undefined || value === null || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < min || n > max) {
    throw new HttpError(400, `${field} ${min}–${max} arasında tam sayı olmalıdır`);
  }
  return n;
}

function cleanIsbn(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string') throw new HttpError(400, 'ISBN metin olmalıdır');
  const digits = value.replace(/[^0-9Xx]/g, '').toUpperCase();
  if (digits.length !== 10 && digits.length !== 13) throw new HttpError(400, 'ISBN 10 veya 13 haneli olmalıdır');
  return digits;
}

interface CleanBook {
  title: string;
  author: string;
  publisher: string;
  pageCount: number;
  genre: string;
  status: ReadingStatus;
  notes: string;
  publicationYear: number | null;
  isbn: string | null;
  purchaseDate: string | null;
  purchasePlace: string;
  readingNote: string;
}

/** YYYY-MM-DD; boş → null. Gelecek tarih kabul edilmez. */
function cleanDate(value: unknown, field: string): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw new HttpError(400, `${field} YYYY-AA-GG biçiminde olmalıdır`);
  const parsed = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== value) throw new HttpError(400, `${field} geçerli bir tarih değil`);
  if (parsed.getTime() > Date.now() + 36 * 3600 * 1000) throw new HttpError(400, `${field} gelecekte olamaz`);
  return value;
}

function validateBook(input: Partial<BookInput>): CleanBook {
  const status = input.status ?? 'Okunmadı';
  if (!isReadingStatus(status)) throw new HttpError(400, 'Geçersiz okuma durumu');
  return {
    title: str(input.title, 'Kitap adı', 300, true),
    author: str(input.author, 'Yazar', 200),
    publisher: str(input.publisher, 'Yayınevi', 200),
    pageCount: int(input.pageCount, 'Sayfa sayısı', 0, 20000) ?? 0,
    genre: str(input.genre, 'Tür', 80),
    status,
    notes: str(input.notes, 'Notlar', 20000),
    publicationYear: int(input.publicationYear, 'Basım yılı', 0, new Date().getFullYear() + 1),
    isbn: cleanIsbn(input.isbn),
    purchaseDate: cleanDate(input.purchaseDate, 'Alış tarihi'),
    purchasePlace: str(input.purchasePlace, 'Alındığı yer', 200),
    readingNote: str(input.readingNote, 'Okuma notu', 20000),
  };
}

function decodeDataUrl(dataUrl: string): { mime: string; bytes: Uint8Array } {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl);
  if (!match || !match[1] || !match[2]) throw new HttpError(400, 'Görsel JPEG/PNG/WebP data URL olmalıdır');
  const binary = atob(match[2]);
  if (binary.length > MAX_IMAGE_BYTES) throw new HttpError(413, 'Görsel çok büyük (en fazla 3 MB)');
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return { mime: match[1], bytes };
}

async function fetchRemoteCover(url: string): Promise<{ mime: string; bytes: Uint8Array }> {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new HttpError(400, 'Geçersiz kapak adresi');
  }
  if (!COVER_HOSTS.has(parsed.hostname)) throw new HttpError(400, 'Bu kaynaktan kapak indirilemez');
  parsed.protocol = 'https:';
  const response = await fetch(parsed.toString(), { headers: { 'User-Agent': 'gelengitech-bookstore/1.0' } });
  const mime = (response.headers.get('Content-Type') ?? '').split(';')[0]?.trim() ?? '';
  if (!response.ok || !COVER_MIMES.has(mime)) throw new HttpError(502, 'Kapak görseli indirilemedi');
  const buffer = await response.arrayBuffer();
  if (buffer.byteLength > MAX_IMAGE_BYTES) throw new HttpError(413, 'Kapak görseli çok büyük');
  // Open Library, kapak yoksa 1x1 boş gif döndürür
  if (buffer.byteLength < 1000) throw new HttpError(404, 'Kaynakta kapak görseli yok');
  return { mime, bytes: new Uint8Array(buffer) };
}

function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

async function resolveCover(input: Partial<BookInput>): Promise<{ mime: string; bytes: Uint8Array } | null | undefined> {
  if (typeof input.image === 'string' && input.image) return decodeDataUrl(input.image);
  if (typeof input.coverUrl === 'string' && input.coverUrl) {
    try {
      return await fetchRemoteCover(input.coverUrl);
    } catch (error) {
      // İzinsiz alan adı gibi istemci hataları bildirilir; ağ sorunları kaydı engellemez (kitap kapaksız kaydedilir)
      if (error instanceof HttpError && error.status === 400) throw error;
      console.warn('Kapak indirilemedi', input.coverUrl, error);
      return undefined;
    }
  }
  if (input.image === null) return null; // kapağı kaldır
  return undefined; // değiştirme
}

function coverStatement(env: Env, bookId: number, cover: { mime: string; bytes: Uint8Array } | null): D1PreparedStatement {
  if (cover === null) return env.DB.prepare('DELETE FROM covers WHERE book_id = ?').bind(bookId);
  return env.DB.prepare(
    `INSERT INTO covers (book_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
     ON CONFLICT(book_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`,
  ).bind(bookId, cover.mime, toArrayBuffer(cover.bytes), nowIso());
}

function parseIds(value: unknown): number[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 1000) {
    throw new HttpError(400, 'ids 1–1000 elemanlı bir dizi olmalıdır');
  }
  return value.map((v) => {
    const n = int(v, 'id', 1, Number.MAX_SAFE_INTEGER);
    if (n === null) throw new HttpError(400, 'Geçersiz id');
    return n;
  });
}

// ---------------------------------------------------------------- auth

const encoder = new TextEncoder();

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const b of bytes) binary += String.fromCharCode(b);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function hmac(secret: string, data: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encoder.encode(data));
  return base64Url(new Uint8Array(signature));
}

async function safeEqual(a: string, b: string): Promise<boolean> {
  const [ha, hb] = await Promise.all([
    crypto.subtle.digest('SHA-256', encoder.encode(a)),
    crypto.subtle.digest('SHA-256', encoder.encode(b)),
  ]);
  return crypto.subtle.timingSafeEqual(ha, hb);
}

function requireSecrets(env: Env): { password: string; secret: string } {
  if (!env.ADMIN_PASSWORD || !env.SESSION_SECRET) {
    throw new HttpError(503, 'Sunucuda ADMIN_PASSWORD / SESSION_SECRET tanımlı değil');
  }
  return { password: env.ADMIN_PASSWORD, secret: env.SESSION_SECRET };
}

async function issueToken(env: Env): Promise<LoginResponse> {
  const { secret } = requireSecrets(env);
  const expiresAt = new Date(Date.now() + TOKEN_TTL_DAYS * 86_400_000).toISOString();
  const payload = base64Url(encoder.encode(JSON.stringify({ role: 'owner', exp: expiresAt })));
  return { token: `${payload}.${await hmac(secret, payload)}`, expiresAt };
}

async function isAuthenticated(request: Request, env: Env): Promise<boolean> {
  const header = request.headers.get('Authorization') ?? '';
  const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
  const [payload, signature] = token.split('.');
  if (!payload || !signature || !env.SESSION_SECRET) return false;
  if (!(await safeEqual(signature, await hmac(env.SESSION_SECRET, payload)))) return false;
  try {
    const padded = payload.replace(/-/g, '+').replace(/_/g, '/');
    const data = JSON.parse(atob(padded)) as { exp?: string };
    return typeof data.exp === 'string' && Date.parse(data.exp) > Date.now();
  } catch {
    return false;
  }
}

/** Deneme önce sayılır, sonra şifre kontrol edilir; böylece paralel istekler de sınıra takılır */
async function countLoginAttempt(request: Request, env: Env, secret: string): Promise<string> {
  await ensureSchema(env);
  const ipHash = await hmac(secret, `login:${request.headers.get('CF-Connecting-IP') ?? 'yerel'}`);
  const now = Date.now();
  const row = await env.DB.prepare(
    `INSERT INTO login_attempts (ip_hash, attempts, window_start) VALUES (?1, 1, ?2)
     ON CONFLICT(ip_hash) DO UPDATE SET
       attempts = CASE WHEN window_start < ?3 THEN 1 ELSE attempts + 1 END,
       window_start = CASE WHEN window_start < ?3 THEN ?2 ELSE window_start END
     RETURNING attempts, window_start`,
  )
    .bind(ipHash, now, now - LOGIN_WINDOW_MS)
    .first<{ attempts: number; window_start: number }>();
  if (row && row.attempts > LOGIN_MAX_ATTEMPTS) {
    const seconds = Math.max(1, Math.ceil((row.window_start + LOGIN_WINDOW_MS - now) / 1000));
    throw new HttpError(429, `Çok fazla deneme yapıldı. ${Math.ceil(seconds / 60)} dakika sonra tekrar deneyin.`, { 'Retry-After': String(seconds) });
  }
  return ipHash;
}

async function requireAuth(request: Request, env: Env): Promise<void> {
  if (!(await isAuthenticated(request, env))) throw new HttpError(401, 'Bu işlem için giriş yapmalısınız');
}

// ---------------------------------------------------------------- Google Books vekili

async function googleBooksLookup(env: Env, rawQuery: string): Promise<{ items: unknown[] }> {
  const query = rawQuery.trim().slice(0, 200);
  if (!query) throw new HttpError(400, 'Arama metni gerekli');
  // country: Worker IP'sinden konum çıkarılamayabiliyor; Türkiye sabit verilir
  const params = new URLSearchParams({ q: query, maxResults: '10', printType: 'books', country: 'TR' });
  if (env.GOOGLE_BOOKS_API_KEY) params.set('key', env.GOOGLE_BOOKS_API_KEY);
  const url = `https://www.googleapis.com/books/v1/volumes?${params.toString()}`;
  const init: RequestInit = {
    headers: { 'User-Agent': 'Kitapligim/1.0 (+https://gelengitech.com/bookstore)', Accept: 'application/json' },
    cf: { cacheTtlByStatus: { '200-299': 86400, '300-599': 0 }, cacheEverything: true },
  };
  let response: Response | null = null;
  // Google zaman zaman geçici 503 döndürüyor — kısa aralıklarla iki kez daha dene
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 400 * attempt));
    try {
      response = await fetch(url, init);
    } catch {
      response = null;
      continue;
    }
    if (response.status !== 503 && response.status !== 500) break;
  }
  if (!response) throw new HttpError(502, 'Google Books’a ulaşılamadı');
  if (response.status === 429) throw new HttpError(503, 'Google Books kotası dolu — GOOGLE_BOOKS_API_KEY tanımlayın');
  if (!response.ok) {
    // Google'ın kendi açıklamasını ilet (ör. "API key not valid", "API has not been used in project") — anahtar değeri içermez
    let detail = '';
    try {
      detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '';
    } catch {
      // gövde JSON değil
    }
    throw new HttpError(502, `Google Books yanıt vermedi (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  const data = (await response.json()) as { items?: { volumeInfo?: unknown }[] };
  return { items: (data.items ?? []).flatMap((item) => (item.volumeInfo ? [item.volumeInfo] : [])) };
}

// ---------------------------------------------------------------- Kapak tanıma (Claude Haiku)

const RECOGNIZE_MODEL = 'claude-haiku-5-5';
const RECOGNIZE_PROMPT = `Bu bir kitap kapağı fotoğrafı (çoğunlukla Türkçe kitaplar). Kapakta yazanları oku ve YALNIZCA şu JSON'u döndür, başka hiçbir şey yazma:
{"isBookCover": true, "title": "", "subtitle": "", "author": "", "translator": "", "publisher": "", "series": "", "confidence": "high"}
Kurallar:
- title: kitabın asıl adı, kapakta göründüğü gibi ama normal büyük/küçük harf kullanımıyla ("ROMA'NIN BEŞ GÜNÜ" → "Roma'nın Beş Günü"). Türkçe karakterleri (ç, ğ, ı, İ, ö, ş, ü) doğru yaz.
- author: yazar(lar), virgülle ayrılmış; çevirmen, editör veya önsöz yazarı değil.
- publisher: yayınevinin tam adı; logodan anlaşılıyorsa açık adını yaz (YKY → Yapı Kredi Yayınları, DK → Doğan Kitap).
- "Bir X Kitabı", ödül, "çok satan" gibi tanıtım yazılarını başlığa katma; seri/dizi adını series alanına yaz.
- Okuyamadığın alanı boş bırak; uydurma. Emin değilsen confidence "low" olsun. Kitap kapağı değilse isBookCover false.`;

interface CoverReading {
  isBookCover: boolean;
  title: string;
  subtitle: string;
  author: string;
  translator: string;
  publisher: string;
  series: string;
  confidence: 'high' | 'medium' | 'low';
}

type KeyStatus = 'ok' | 'missing' | 'invalid' | 'error';

/** Anthropic anahtarını token harcamadan doğrular (GET /v1/models) */
async function anthropicKeyStatus(env: Env): Promise<{ status: KeyStatus; detail?: string }> {
  if (!env.ANTHROPIC_API_KEY) return { status: 'missing' };
  try {
    const response = await fetch('https://api.anthropic.com/v1/models?limit=1', {
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01' },
    });
    if (response.ok) return { status: 'ok' };
    if (response.status === 401 || response.status === 403) return { status: 'invalid' };
    return { status: 'error', detail: `HTTP ${response.status}` };
  } catch {
    return { status: 'error', detail: 'Anthropic API’ye ulaşılamadı' };
  }
}

async function recognizeCover(env: Env, image: unknown): Promise<CoverReading> {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, 'Kapak tanıma kapalı — sunucuda ANTHROPIC_API_KEY tanımlı değil');
  const match = typeof image === 'string' ? /^data:(image\/(?:jpeg|png|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(image) : null;
  if (!match?.[1] || !match[2]) throw new HttpError(400, 'Görsel data URL (jpeg/png/webp) olmalıdır');
  if (match[2].length * 0.75 > MAX_IMAGE_BYTES) throw new HttpError(413, 'Görsel çok büyük');

  let response: Response;
  try {
    response = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'x-api-key': env.ANTHROPIC_API_KEY, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: RECOGNIZE_MODEL,
        // model yanıttan önce düşünebiliyor; sınır düşük olursa JSON'a sıra gelmeden kesiliyor
        max_tokens: 4000,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image', source: { type: 'base64', media_type: match[1], data: match[2] } },
              { type: 'text', text: RECOGNIZE_PROMPT },
            ],
          },
        ],
      }),
    });
  } catch {
    throw new HttpError(502, 'Claude API’ye ulaşılamadı');
  }
  if (!response.ok) {
    let detail = '';
    try {
      detail = ((await response.json()) as { error?: { message?: string } }).error?.message ?? '';
    } catch {
      // gövde JSON değil
    }
    if (response.status === 401 || response.status === 403) {
      throw new HttpError(503, 'Anthropic API anahtarı geçersiz veya süresi dolmuş — Console’da yeni anahtar oluşturup Cloudflare’de ANTHROPIC_API_KEY’i güncelleyin');
    }
    throw new HttpError(502, `Claude API yanıt vermedi (${response.status})${detail ? `: ${detail.slice(0, 200)}` : ''}`);
  }
  const data = (await response.json()) as { content?: { type: string; text?: string }[]; stop_reason?: string };
  const text = (data.content ?? []).filter((part) => part.type === 'text').map((part) => part.text ?? '').join('');
  const jsonText = /\{[\s\S]*\}/.exec(text)?.[0];
  if (!jsonText) throw new HttpError(502, `Kapak okunamadı (yanıt: ${data.stop_reason ?? '?'}${text ? `, "${text.slice(0, 80)}"` : ''})`);
  let parsed: Partial<Record<keyof CoverReading, unknown>>;
  try {
    parsed = JSON.parse(jsonText) as typeof parsed;
  } catch {
    throw new HttpError(502, 'Kapak okunamadı (yanıt çözümlenemedi)');
  }
  const field = (value: unknown, max = 300) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const confidence = parsed.confidence === 'high' || parsed.confidence === 'medium' ? parsed.confidence : 'low';
  return {
    isBookCover: parsed.isBookCover !== false,
    title: field(parsed.title),
    subtitle: field(parsed.subtitle),
    author: field(parsed.author),
    translator: field(parsed.translator),
    publisher: field(parsed.publisher),
    series: field(parsed.series),
    confidence,
  };
}

// ---------------------------------------------------------------- kapaklar

interface CoverData {
  mime: string;
  data: ArrayBuffer | number[];
}

function blobBuffer(data: ArrayBuffer | number[]): ArrayBuffer {
  return data instanceof ArrayBuffer ? data : new Uint8Array(data).buffer;
}

async function readThumb(env: Env, id: number): Promise<CoverData | null> {
  const row = await env.DB.prepare(
    `SELECT t.mime, t.data FROM covers c INDEXED BY idx_covers_version
     JOIN thumbs t ON t.book_id = c.book_id AND t.source_updated_at = c.updated_at WHERE c.book_id = ?`,
  )
    .bind(id)
    .first<CoverData>();
  return row ?? null;
}

/** Kapağı küçültüp D1'e yazar; Images bağlantısı yoksa veya kota dolduysa null */
async function createThumb(env: Env, ctx: ExecutionContext, id: number, cover: CoverData & { updated_at: string }): Promise<CoverData | null> {
  if (!env.IMAGES) return null;
  try {
    const stream = new Blob([blobBuffer(cover.data)]).stream();
    const output = await env.IMAGES.input(stream).transform({ width: THUMB_WIDTH, fit: 'scale-down' }).output({ format: 'image/webp', quality: 78 });
    const data = await output.response().arrayBuffer();
    if (data.byteLength === 0) return null;
    ctx.waitUntil(
      env.DB.prepare('INSERT OR REPLACE INTO thumbs (book_id, source_updated_at, mime, data) VALUES (?, ?, ?, ?)')
        .bind(id, cover.updated_at, 'image/webp', data)
        .run()
        .catch((error: unknown) => console.warn('Küçük kapak kaydedilemedi', id, error)),
    );
    return { mime: 'image/webp', data };
  } catch (error) {
    console.warn('Küçük kapak üretilemedi', id, error);
    return null;
  }
}

async function coverResponse(request: Request, env: Env, ctx: ExecutionContext, id: number): Promise<Response> {
  const url = new URL(request.url);
  const wantsThumb = url.searchParams.get('size') === 'thumb';
  // Önbellek anahtarı yalnızca bilinen parametrelerden kurulur (rastgele sorgularla önbellek atlatılamasın)
  const version = url.searchParams.get('v') ?? '';
  const cacheKey = new Request(`${url.origin}${url.pathname}?v=${encodeURIComponent(version)}${wantsThumb ? '&size=thumb' : ''}`);
  const cached = await caches.default.match(cacheKey);
  if (cached) return cached;

  let cover: CoverData | null = wantsThumb ? await readThumb(env, id) : null;
  let final = true;
  if (!cover) {
    const original = await env.DB.prepare('SELECT mime, data, updated_at FROM covers WHERE book_id = ?').bind(id).first<CoverData & { updated_at: string }>();
    if (!original) throw new HttpError(404, 'Kapak yok');
    cover = original;
    if (wantsThumb) {
      const thumb = await createThumb(env, ctx, id, original);
      if (thumb) cover = thumb;
      else final = false; // özgün kapak yedek olarak veriliyor; küçük hali sonra üretilebilsin
    }
  }
  const response = new Response(blobBuffer(cover.data), {
    headers: {
      'Content-Type': cover.mime,
      // Adreste ?v=<güncelleme zamanı> olduğu için uzun süre önbelleklenebilir
      'Cache-Control': final && version ? 'public, max-age=31536000, immutable' : 'public, max-age=3600',
      ...CORS_HEADERS,
      ...SECURITY_HEADERS,
    },
  });
  ctx.waitUntil(caches.default.put(cacheKey, response.clone()));
  return response;
}

// ---------------------------------------------------------------- routes

async function handleApi(request: Request, env: Env, ctx: ExecutionContext, path: string): Promise<Response> {
  const method = request.method.toUpperCase();
  if (method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS_HEADERS });

  const segments = path.split('/').filter(Boolean); // ['books', '12', 'cover']

  // GET /health
  if (segments[0] === 'health' && method === 'GET') {
    return json({ ok: true, time: nowIso() });
  }

  // POST /auth/login  |  GET /auth/me
  if (segments[0] === 'auth') {
    if (segments[1] === 'login' && method === 'POST') {
      const { password, secret } = requireSecrets(env);
      const ipHash = await countLoginAttempt(request, env, secret);
      const body = await readJson<{ password?: unknown }>(request);
      const given = typeof body.password === 'string' ? body.password : '';
      if (!(await safeEqual(given, password))) {
        await new Promise((resolve) => setTimeout(resolve, 600)); // kaba kuvveti yavaşlat
        throw new HttpError(401, 'Şifre hatalı');
      }
      await env.DB.prepare('DELETE FROM login_attempts WHERE ip_hash = ?').bind(ipHash).run();
      return json(await issueToken(env));
    }
    if (segments[1] === 'me' && method === 'GET') {
      return json({ authenticated: await isAuthenticated(request, env) });
    }
  }

  // GET /lookup?q=... — Google Books araması (yalnızca sahip; anahtar sunucuda kalır, mobil de kullanır)
  if (segments[0] === 'lookup' && segments.length === 1 && method === 'GET') {
    await requireAuth(request, env);
    return json(await googleBooksLookup(env, new URL(request.url).searchParams.get('q') ?? ''));
  }

  // GET /recognize/status — Anthropic anahtarı geçerli mi (yalnızca sahip; token harcamaz)
  if (segments[0] === 'recognize' && segments[1] === 'status' && segments.length === 2 && method === 'GET') {
    await requireAuth(request, env);
    return json(await anthropicKeyStatus(env));
  }

  // POST /recognize {image: dataURL} — kapak fotoğrafından başlık/yazar/yayınevi (Claude Haiku; yalnızca sahip)
  if (segments[0] === 'recognize' && segments.length === 1 && method === 'POST') {
    await requireAuth(request, env);
    const body = await readJson<{ image?: unknown }>(request);
    return json(await recognizeCover(env, body.image));
  }

  if (segments[0] !== 'books') throw new HttpError(404, 'Bulunamadı');
  await ensureSchema(env);

  // /books
  if (segments.length === 1) {
    if (method === 'GET') {
      const owner = await isAuthenticated(request, env);
      const version = await env.DB.prepare('SELECT COUNT(*) AS n, MAX(updated_at) AS u FROM books').first<{ n: number; u: string | null }>();
      const etag = `W/"${owner ? 'o' : 'p'}2-${version?.n ?? 0}-${version?.u ?? ''}"`;
      // Değişiklik yoksa gövdesiz 304: tarayıcı elindeki listeyi kullanır
      const headers = { ETag: etag, 'Cache-Control': 'private, no-cache', Vary: 'Authorization' };
      if (request.headers.get('If-None-Match') === etag) {
        return new Response(null, { status: 304, headers: { ...CORS_HEADERS, ...SECURITY_HEADERS, ...headers } });
      }
      const { results } = await env.DB.prepare(`${SELECT_BOOKS} ORDER BY b.created_at DESC, b.id DESC`).all<BookRow>();
      const list = results.map(rowToBook);
      return json(owner ? list : list.map(publicBook), 200, headers);
    }
    if (method === 'POST') {
      await requireAuth(request, env);
      const input = await readJson<Partial<BookInput>>(request);
      const book = validateBook(input);
      // Başka cihazdan yeni eklenenleri de görsün diye kontrol güncel veritabanında yapılır (yanıt yalnızca sahibe gider)
      if (input.onDuplicate === 'ask') {
        const { results } = await env.DB.prepare(SELECT_BOOKS).all<BookRow>();
        const duplicates = createDuplicateIndex(results.map(rowToBook)).find(book);
        if (duplicates.length > 0) throw new DuplicateError(duplicates);
      }
      const cover = await resolveCover(input);
      const ts = nowIso();
      const inserted = await env.DB.prepare(
        `INSERT INTO books (title, author, publisher, page_count, genre, status, notes, publication_year, isbn,
           purchase_date, purchase_place, reading_note, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      )
        .bind(
          book.title, book.author, book.publisher, book.pageCount, book.genre, book.status, book.notes, book.publicationYear, book.isbn,
          book.purchaseDate, book.purchasePlace, book.readingNote, ts, ts,
        )
        .first<{ id: number }>();
      if (!inserted) throw new HttpError(500, 'Kitap kaydedilemedi');
      if (cover) {
        await env.DB.batch([
          coverStatement(env, inserted.id, cover),
          // liste sürümü (ETag) kapak yazıldıktan sonra değişsin
          env.DB.prepare('UPDATE books SET updated_at = ? WHERE id = ?').bind(nowIso(), inserted.id),
        ]);
      }
      return json(await getBook(env, inserted.id), 201);
    }
  }

  // PATCH /books/status  { ids, status }
  if (segments.length === 2 && segments[1] === 'status' && method === 'PATCH') {
    await requireAuth(request, env);
    const body = await readJson<{ ids?: unknown; status?: unknown }>(request);
    const ids = parseIds(body.ids);
    if (!isReadingStatus(body.status)) throw new HttpError(400, 'Geçersiz okuma durumu');
    const ts = nowIso();
    await env.DB.batch(ids.map((id) => env.DB.prepare('UPDATE books SET status = ?, updated_at = ? WHERE id = ?').bind(body.status, ts, id)));
    return json({ updated: ids.length });
  }

  const id = /^\d{1,15}$/.test(segments[1] ?? '') ? Number(segments[1]) : null;
  if (id === null || id < 1) throw new HttpError(404, 'Bulunamadı');

  // GET /books/:id/cover
  if (segments.length === 3 && segments[2] === 'cover' && method === 'GET') {
    return coverResponse(request, env, ctx, id);
  }

  if (segments.length === 2) {
    if (method === 'GET') {
      const book = await getBook(env, id);
      return json((await isAuthenticated(request, env)) ? book : publicBook(book));
    }

    if (method === 'PUT') {
      await requireAuth(request, env);
      const existing = await getBook(env, id);
      const input = await readJson<Partial<BookInput>>(request);
      const merged: Partial<BookInput> = {
        title: existing.title,
        author: existing.author,
        publisher: existing.publisher,
        pageCount: existing.pageCount,
        genre: existing.genre,
        status: existing.status,
        notes: existing.notes,
        publicationYear: existing.publicationYear ?? null,
        isbn: existing.isbn ?? null,
        purchaseDate: existing.purchaseDate ?? null,
        purchasePlace: existing.purchasePlace,
        readingNote: existing.readingNote,
        ...input,
      };
      const book = validateBook(merged);
      const cover = await resolveCover(input);
      const statements: D1PreparedStatement[] = [
        env.DB.prepare(
          `UPDATE books SET title = ?, author = ?, publisher = ?, page_count = ?, genre = ?, status = ?, notes = ?,
           publication_year = ?, isbn = ?, purchase_date = ?, purchase_place = ?, reading_note = ?, updated_at = ? WHERE id = ?`,
        ).bind(
          book.title, book.author, book.publisher, book.pageCount, book.genre, book.status, book.notes, book.publicationYear, book.isbn,
          book.purchaseDate, book.purchasePlace, book.readingNote, nowIso(), id,
        ),
      ];
      if (cover !== undefined) statements.push(coverStatement(env, id, cover));
      await env.DB.batch(statements);
      return json(await getBook(env, id));
    }

    if (method === 'DELETE') {
      await requireAuth(request, env);
      await env.DB.batch([
        env.DB.prepare('DELETE FROM thumbs WHERE book_id = ?').bind(id),
        env.DB.prepare('DELETE FROM covers WHERE book_id = ?').bind(id),
        env.DB.prepare('DELETE FROM books WHERE id = ?').bind(id),
      ]);
      return json({ deleted: id });
    }
  }

  throw new HttpError(405, 'Desteklenmeyen işlem');
}

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const url = new URL(request.url);
    if (url.pathname === API_PREFIX || url.pathname.startsWith(`${API_PREFIX}/`)) {
      try {
        return await handleApi(request, env, ctx, url.pathname.slice(API_PREFIX.length));
      } catch (error) {
        if (error instanceof DuplicateError) return json({ error: error.message, duplicates: error.duplicates }, error.status);
        if (error instanceof HttpError) return json({ error: error.message }, error.status, error.headers);
        console.error(error);
        return json({ error: 'Sunucu hatası' }, 500);
      }
    }
    return env.ASSETS.fetch(request);
  },
} satisfies ExportedHandler<Env>;
