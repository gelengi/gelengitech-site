// Mükerrer kayıt penceresi — eklenmek istenen kitapla kayıtlı olanı yan yana gösterir.
// Hiçbir kayıt kendiliğinden silinmez; silme ayrı bir onay adımından geçer.

import { useEffect, useState } from 'react';
import { ArrowLeft, CopyCheck, Trash2 } from 'lucide-react';
import type { Book, BookInput, DuplicateMatch } from '../types';
import { samePublisher } from '../lib/duplicates';
import { formatDate } from './BookDetailModal';
import { BookCover } from './BookCover';
import { Modal, Spinner } from './ui';

interface DuplicateDialogProps {
  /** null → kapalı */
  input: BookInput | null;
  newCoverSrc: string;
  matches: readonly DuplicateMatch[];
  coverUrl: (book: Book) => string;
  busy: boolean;
  error: string;
  onClose: () => void;
  /** Kayıtlı olan kalır, yenisi eklenmez */
  onSkip: () => void;
  /** İkisi de kalır */
  onAdd: () => void;
  /** Yenisi eklenir, seçilen kayıt silinir */
  onReplace: (existing: Book, fill: boolean) => void;
}

export function DuplicateDialog({ input, newCoverSrc, matches, coverUrl, busy, error, onClose, onSkip, onAdd, onReplace }: DuplicateDialogProps) {
  const open = input !== null && matches.length > 0;
  const [index, setIndex] = useState(0);
  const [confirming, setConfirming] = useState(false);
  const [fill, setFill] = useState(true);

  useEffect(() => {
    if (!open) return;
    setIndex(0);
    setConfirming(false);
    setFill(true);
  }, [open, matches]);

  const match = matches[index] ?? matches[0];
  const same = match?.kind === 'same';
  const existing = match?.book;
  const personal = existing ? personalInfo(existing) : [];

  return (
    <Modal
      open={open}
      onClose={onClose}
      locked={busy}
      size="lg"
      title={same ? 'Bu kitap zaten kitaplığında' : 'Bu kitap kitaplığında olabilir'}
      subtitle={same ? 'Birini tutup fazlasını silmek yeterli.' : 'Aynı eserin ayrı bir baskısı da olabilir, karar senin.'}
      footer={
        confirming && existing ? (
          <>
            {error && <p className="mr-auto text-sm text-danger">{error}</p>}
            <button type="button" className="btn-ghost" onClick={() => setConfirming(false)} disabled={busy}>
              <ArrowLeft size={15} />
              Geri
            </button>
            <button type="button" className="btn-danger" onClick={() => onReplace(existing, fill)} disabled={busy}>
              {busy ? <Spinner size={14} /> : <Trash2 size={15} />}
              Eskisini sil, yenisini ekle
            </button>
          </>
        ) : (
          <>
            {error && <p className="mr-auto text-sm text-danger">{error}</p>}
            <button type="button" className="btn-ghost text-danger hover:text-danger" onClick={() => setConfirming(true)} disabled={busy}>
              <Trash2 size={15} />
              Kayıtlı olanı sil…
            </button>
            <button type="button" className={same ? 'btn-secondary' : 'btn-primary'} onClick={onAdd} disabled={busy}>
              {busy && <Spinner size={14} />}
              {same ? 'Yine de ekle' : 'Ayrı baskı, ekle'}
            </button>
            <button type="button" className={same ? 'btn-primary' : 'btn-secondary'} onClick={onSkip} disabled={busy}>
              Yenisini ekleme
            </button>
          </>
        )
      }
    >
      {input && match && existing && (
        <div className="space-y-4 px-5 py-5 sm:px-6">
          {matches.length > 1 && (
            <div className="flex flex-wrap gap-1.5" role="tablist" aria-label="Kayıtlı eşleşmeler">
              {matches.map((item, itemIndex) => (
                <button
                  key={item.book.id}
                  type="button"
                  role="tab"
                  aria-selected={item === match}
                  onClick={() => {
                    setIndex(itemIndex);
                    setConfirming(false);
                  }}
                  disabled={busy}
                  className={`rounded-lg border px-2.5 py-1.5 text-[13px] ${item === match ? 'border-ink bg-ink text-paper' : 'border-line bg-white hover:border-accent/60'}`}
                >
                  {itemIndex + 1}. {item.book.publisher || item.book.title}
                </button>
              ))}
            </div>
          )}

          <p className="flex items-start gap-2 rounded-lg border border-[#ecd7ad] bg-[#fbf3e4] px-3 py-2.5 text-sm">
            <CopyCheck size={16} className="mt-0.5 shrink-0 text-reading" />
            <span>
              {same ? 'Kitap adı ve yazar aynı, yayınevi ve yıl çelişmiyor.' : `${match.reasons.join(', ')}.`}
            </span>
          </p>

          {confirming ? (
            <div className="space-y-3 text-sm leading-relaxed">
              <p>
                <strong className="font-serif">“{existing.title}”</strong> kitabının {formatDate(existing.createdAt.slice(0, 10))} tarihli kaydı kalıcı olarak silinecek, yerine yenisi eklenecek. Bu işlem geri alınamaz.
              </p>
              {personal.length > 0 && (
                <div className="rounded-lg border border-line bg-soft/60 px-4 py-3">
                  <p className="font-medium">Silinecek kayıtta senin girdiğin bilgiler var:</p>
                  <ul className="mt-1.5 space-y-1 text-muted">
                    {personal.map(([label, value]) => (
                      <li key={label}>
                        <span className="text-ink">{label}:</span> <span className="whitespace-pre-wrap">{value}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <label className="flex cursor-pointer items-start gap-2">
                <input type="checkbox" className="mt-1 accent-[#1a1a1a]" checked={fill} onChange={(event) => setFill(event.target.checked)} disabled={busy} />
                <span>Yeni kayıtta boş kalan alanları (kapak, okuma durumu, notlar ve alış bilgisi dahil) eskisinden tamamla</span>
              </label>
            </div>
          ) : (
            <Comparison input={input} newCoverSrc={newCoverSrc} existing={existing} existingCoverSrc={coverUrl(existing)} />
          )}
        </div>
      )}
    </Modal>
  );
}

function personalInfo(book: Book): [label: string, value: string][] {
  const rows: [string, string][] = [
    ['Okuma durumu', book.status === 'Okunmadı' ? '' : book.status],
    ['Ne zaman aldım', book.purchaseDate ? formatDate(book.purchaseDate) : ''],
    ['Nereden aldım', book.purchasePlace],
    ['Okuduktan sonra notum', book.readingNote],
    ['Notlar', book.notes],
  ];
  return rows.filter(([, value]) => value.trim() !== '');
}

interface ComparisonProps {
  input: BookInput;
  newCoverSrc: string;
  existing: Book;
  existingCoverSrc: string;
}

function Comparison({ input, newCoverSrc, existing, existingCoverSrc }: ComparisonProps) {
  const rows: [label: string, fresh: string, saved: string][] = [
    ['Kitap adı', input.title, existing.title],
    ['Yazar', input.author, existing.author],
    ['Yayınevi', input.publisher, existing.publisher],
    ['Basım yılı', input.publicationYear ? String(input.publicationYear) : '', existing.publicationYear ? String(existing.publicationYear) : ''],
    ['Sayfa', input.pageCount ? String(input.pageCount) : '', existing.pageCount ? String(existing.pageCount) : ''],
    ['Tür', input.genre, existing.genre],
    ['Durum', input.status, existing.status],
    ['Ne zaman aldım', input.purchaseDate ? formatDate(input.purchaseDate) : '', existing.purchaseDate ? formatDate(existing.purchaseDate) : ''],
    ['Nereden aldım', input.purchasePlace ?? '', existing.purchasePlace],
    ['Okuma notum', input.readingNote ?? '', existing.readingNote],
    ['Notlar', input.notes, existing.notes],
    ['Eklenme', 'Şimdi', formatDate(existing.createdAt.slice(0, 10))],
  ];
  const differs = (label: string, a: string, b: string) =>
    label !== 'Eklenme' && a !== '' && b !== '' && a !== b && !(label === 'Yayınevi' && samePublisher(a, b));

  return (
    <div className="grid grid-cols-[minmax(4.5rem,auto)_1fr_1fr] gap-x-3 text-sm sm:gap-x-5">
      <span />
      <ColumnHead title="Yeni" book={input} src={newCoverSrc} />
      <ColumnHead title="Kayıtlı olan" book={existing} src={existingCoverSrc} />
      {rows.map(([label, fresh, saved]) =>
        fresh || saved ? (
          <div key={label} className="col-span-3 grid grid-cols-subgrid border-t border-line py-2">
            <span className="text-[11px] font-medium uppercase leading-5 tracking-[0.06em] text-muted">{label}</span>
            <Cell value={fresh} highlight={differs(label, fresh, saved)} />
            <Cell value={saved} highlight={differs(label, fresh, saved)} />
          </div>
        ) : null,
      )}
    </div>
  );
}

function ColumnHead({ title, book, src }: { title: string; book: Pick<Book, 'title' | 'author'>; src: string }) {
  return (
    <div className="pb-3">
      <p className="label">{title}</p>
      <div className="aspect-[3/4] w-20 overflow-hidden rounded bg-soft ring-1 ring-ink/5 sm:w-24">
        <BookCover book={book} src={src} />
      </div>
    </div>
  );
}

function Cell({ value, highlight }: { value: string; highlight: boolean }) {
  return (
    <span className={`min-w-0 break-words ${value ? '' : 'text-muted/60'}`}>
      <span className={`line-clamp-4 whitespace-pre-wrap ${highlight ? 'w-fit rounded bg-[#fbf3e4] px-1 -mx-1' : ''}`}>{value || 'Boş'}</span>
    </span>
  );
}
