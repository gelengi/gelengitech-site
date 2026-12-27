// Kitap detay kartı — ziyaretçiler ve sahip için

import { Pencil, Trash2, X } from 'lucide-react';
import type { Book } from '../types';
import { BookCover } from './BookCover';
import { StatusBadge } from './StatusBadge';
import { Modal } from './ui';

interface BookDetailModalProps {
  book: Book | null;
  coverSrc: string;
  canEdit: boolean;
  onClose: () => void;
  onEdit: (book: Book) => void;
  onDelete: (book: Book) => void;
  onCycleStatus: (book: Book) => void;
}

export function BookDetailModal({ book, coverSrc, canEdit, onClose, onEdit, onDelete, onCycleStatus }: BookDetailModalProps) {
  return (
    <Modal open={book !== null} onClose={onClose} size="lg">
      {book && (
        <div className="grid gap-6 p-5 sm:grid-cols-[200px_1fr] sm:p-7">
          <div className="mx-auto aspect-[3/4] w-40 overflow-hidden rounded-md shadow-[0_18px_36px_-14px_rgba(26,26,26,0.5)] ring-1 ring-ink/5 sm:w-full">
            <BookCover book={book} src={coverSrc} />
          </div>
          <div className="min-w-0">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-serif text-2xl font-semibold leading-tight sm:text-3xl">{book.title}</h2>
                <p className="mt-1 text-base text-muted">{book.author || 'Yazar bilinmiyor'}</p>
              </div>
              <button type="button" className="icon-btn -mr-2 -mt-1 shrink-0" onClick={onClose} aria-label="Kapat">
                <X size={18} />
              </button>
            </div>

            <BookFacts book={book} canEdit={canEdit} onEdit={onEdit} onDelete={onDelete} onCycleStatus={onCycleStatus} />
          </div>
        </div>
      )}
    </Modal>
  );
}

interface BookFactsProps {
  book: Book;
  canEdit: boolean;
  onEdit: (book: Book) => void;
  onDelete: (book: Book) => void;
  onCycleStatus: (book: Book) => void;
}

/** Durum, künye, notlar ve sahip düğmeleri; detay penceresi ve 3B kitaplık ortak kullanır */
export function BookFacts({ book, canEdit, onEdit, onDelete, onCycleStatus }: BookFactsProps) {
  // Boş alanlar gizlenir: "—" dolu bir tablo yerine yalnızca bilinenler görünür
  const facts: [label: string, value: string][] = [
    ['Yayınevi', book.publisher],
    ['Tür', book.genre],
    ['Sayfa', book.pageCount ? String(book.pageCount) : ''],
    ['Basım Yılı', book.publicationYear ? String(book.publicationYear) : ''],
    ['Ne Zaman Aldım', book.purchaseDate ? formatDate(book.purchaseDate) : ''],
    ['Nereden Aldım', book.purchasePlace],
    ['Eklenme', new Date(book.createdAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' })],
  ];
  return (
    <>
      <div className="mt-3">
        <StatusBadge status={book.status} size="md" onClick={canEdit ? () => onCycleStatus(book) : undefined} />
      </div>

      <dl className="mt-5 grid grid-cols-2 gap-x-6 gap-y-3 text-sm">
        {facts.map(([label, value]) => (value ? <Item key={label} label={label} value={value} /> : null))}
      </dl>

      {book.readingNote && (
        <section className="mt-5 rounded-lg border border-line bg-soft/60 px-4 py-3">
          <h3 className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted">Okuduktan Sonra Notum</h3>
          <p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed">{book.readingNote}</p>
        </section>
      )}

      {book.notes && (
        <blockquote className="mt-5 whitespace-pre-wrap border-l-2 border-accent/60 pl-4 font-serif text-[15px] italic leading-relaxed text-ink/85">{book.notes}</blockquote>
      )}

      {canEdit && (
        <div className="mt-6 flex gap-2">
          <button type="button" className="btn-secondary" onClick={() => onEdit(book)}>
            <Pencil size={15} />
            Düzenle
          </button>
          <button type="button" className="btn-ghost text-danger hover:text-danger" onClick={() => onDelete(book)}>
            <Trash2 size={15} />
            Sil
          </button>
        </div>
      )}
    </>
  );
}

/** "2026-10-16" → "16 Ekim 2026" (saat dilimi kaymasın diye yerel tarih olarak kurulur) */
export function formatDate(value: string): string {
  const [year, month, day] = value.split('-').map(Number);
  if (!year || !month || !day) return value;
  return new Date(year, month - 1, day).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' });
}

function Item({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <dt className="text-[10px] font-medium uppercase tracking-[0.1em] text-muted">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}
