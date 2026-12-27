// GEÇİCİ: yalnızca deneme dalı. Gerçek veritabanına yazmaz; API bellekte taklit edilir.
import type { Book, BookInput } from './types';
import { createDuplicateIndex } from './lib/duplicates';

const LIVE = 'https://gelengitech.com/bookstore/api/books';
const realFetch = window.fetch.bind(window);

export async function scan() {
  const books = (await (await realFetch(LIVE)).json()) as Book[];
  const index = createDuplicateIndex(books);
  const lines = [`${books.length} kitap tarandı`];
  for (const book of books) {
    for (const m of index.find(book, book.id)) {
      if (m.book.id > book.id) continue;
      const f = (b: Book) => `${b.id} ${b.title} / ${b.author} / ${b.publisher || '-'} / ${b.publicationYear ?? '-'} / ${b.pageCount || '-'} s. / ${b.status} / ${b.createdAt.slice(0, 16)}`;
      lines.push(`[${m.kind}] ${f(book)} <> ${f(m.book)} (${m.reasons.join(', ')})`);
    }
  }
  lines.push('SON EKLENENLER: ' + books.slice(0, 12).map((b) => `${b.id} ${b.title} (${b.createdAt.slice(0, 16)})`).join('; '));
  const pre = document.createElement('pre');
  pre.style.whiteSpace = 'pre-wrap';
  pre.textContent = lines.join('\n');
  document.body.replaceChildren(pre);
}

const READINGS = [
  ['Sevme Biçimleri', 'Claire Adam', 'Kairos Yayınları'],
  ['Şeytanın Müridi', 'Glenn Meade', 'Deneme Yayınları'],
  ['Hiç Olmayan Kitap', 'Deneme Yazar', 'Deneme Yayınları'],
  ['Hiç Olmayan Kitap', 'Deneme Yazar', 'Deneme Yayınları'],
];

export async function mock() {
  let books = (await (await realFetch(LIVE)).json()) as Book[];
  // Kısa liste: ekran denemesi için yeterli
  const keep = ['Tadilat', 'Sevme Biçimleri', 'Şeytanın Müridi'];
  books = books.filter((b) => keep.includes(b.title));
  localStorage.setItem('kitapligim.viewMode.v2', '"grid"');
  books = books.map((b) => ({
    ...b,
    imageUrl: b.imageUrl ? `https://gelengitech.com${b.imageUrl}` : '',
    ...(b.title === 'Tadilat' ? { readingNote: 'Deneme notu: çok sevdim', purchasePlace: 'Deneme Kitabevi', purchaseDate: '2026-12-20', status: 'Okundu' as const } : {}),
  }));
  let nextId = 9000;
  let reading = 0;
  localStorage.setItem('kitapligim.config.v1', JSON.stringify({ authToken: 'deneme', authExpiresAt: '2099-01-01T00:00:00Z', apiBase: '/bookstore/api' }));
  const reply = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
  window.fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = url.startsWith('/bookstore/api') ? url.slice('/bookstore/api'.length) : null;
    if (path === null) return realFetch(input, init);
    const method = init?.method ?? 'GET';
    const body = init?.body ? (JSON.parse(init.body as string) as BookInput & { image?: string }) : null;
    if (path === '/auth/me') return reply({ authenticated: true });
    if (path === '/recognize/status') return reply({ status: 'ok' });
    if (path === '/recognize') {
      const [title, author, publisher] = READINGS[reading++ % READINGS.length] ?? [];
      return reply({ isBookCover: true, title, subtitle: '', author, translator: '', publisher, series: '', confidence: 'high' });
    }
    if (path.startsWith('/lookup')) return reply({ items: [] });
    if (path === '/books' && method === 'GET') return reply(books);
    if (path === '/books' && method === 'POST' && body) {
      if (body.onDuplicate === 'ask') {
        const duplicates = createDuplicateIndex(books).find(body);
        if (duplicates.length) return reply({ error: 'Bu kitap zaten kayıtlı görünüyor', duplicates }, 409);
      }
      const now = new Date().toISOString();
      const { image, coverUrl: _c, onDuplicate: _o, ...rest } = body;
      const book = { purchasePlace: '', readingNote: '', ...rest, id: nextId++, imageUrl: image ?? '', createdAt: now, updatedAt: now } as unknown as Book;
      books = [book, ...books];
      return reply(book, 201);
    }
    const id = Number(/^\/books\/(\d+)$/.exec(path)?.[1]);
    if (id && method === 'DELETE') {
      books = books.filter((b) => b.id !== id);
      return reply({ deleted: id });
    }
    return reply({ error: 'taklit edilmedi: ' + path }, 500);
  };
}
export const surum = 2;
