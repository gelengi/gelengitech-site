// Gezilebilir 3B kitaplık: raflar arasında sürükleyerek dolaşılır, kitap raftan çekilip incelenir.
// Ağır kısım (three.js) yalnızca bu görünüm açılınca indirilir; WebGL yoksa düz raf görünümüne dönülür.

import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { ArrowLeft, ArrowRight, BookOpen, ChevronLeft, ChevronRight, Footprints, Minus, Palette, Pause, Plus, Shuffle, X } from 'lucide-react';
import type { Book } from '../types';
import type { LibraryHall as HallScene } from '../library3d/scene';
import type { Arrangement, Section } from '../library3d/layout';
import { PREF_KEYS, readJsonStorage, writeJsonStorage } from '../services/config';
import { BookFacts } from './BookDetailModal';
import { SHELF_THEMES, type ShelfThemeId } from './LibraryView';
import { Spinner } from './ui';

const ARRANGEMENT_LABELS: Record<Arrangement, string> = { genre: 'Tür', author: 'Yazar', status: 'Durum' };

/** Sahne kodunu indirir; App, kitap listesini beklemeden çağırır ki ikisi aynı anda gelsin */
export const loadHall = () => import('../library3d/scene');

interface LibraryHallProps {
  books: readonly Book[];
  /** null: arama/filtre yok */
  matches: readonly Book[] | null;
  theme: ShelfThemeId;
  canEdit: boolean;
  /** Üstte başka bir pencere açıkken klavye kısayolları susar */
  suspended: boolean;
  coverUrl: (book: Book, small: boolean) => string;
  onThemeChange: (theme: ShelfThemeId) => void;
  onEdit: (book: Book) => void;
  onDelete: (book: Book) => void;
  onCycleStatus: (book: Book) => void;
  onUnsupported: () => void;
}

export function LibraryHall(props: LibraryHallProps) {
  const { books, matches, theme, canEdit, suspended, coverUrl, onThemeChange, onEdit, onDelete, onCycleStatus, onUnsupported } = props;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<HallScene | null>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const progressRef = useRef<HTMLDivElement>(null);
  const [ready, setReady] = useState(false);
  const [sections, setSections] = useState<Section[]>([]);
  const [section, setSection] = useState('');
  const [pickedId, setPickedId] = useState<number | null>(null);
  const [hovered, setHovered] = useState<Book | null>(null);
  const [touring, setTouring] = useState(false);
  const [announcement, setAnnouncement] = useState('');
  const [hint, setHint] = useState(() => !readJsonStorage<boolean>(PREF_KEYS.hallHint, false));
  const [arrangement, setArrangement] = useState<Arrangement>(() => {
    const stored = readJsonStorage<string>(PREF_KEYS.hallArrangement, 'genre');
    return stored in ARRANGEMENT_LABELS ? (stored as Arrangement) : 'genre';
  });

  // Sahne bir kez kurulur; değişen değerler ref üzerinden okunur
  const latest = useRef({ books, theme, arrangement, coverUrl, onUnsupported });
  latest.current = { books, theme, arrangement, coverUrl, onUnsupported };

  const hideHint = useCallback(() => {
    setHint((current) => {
      if (current) writeJsonStorage(PREF_KEYS.hallHint, true);
      return false;
    });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let scene: HallScene | null = null;
    void (async () => {
      try {
        const [{ LibraryHall: Scene }, { HALL_THEMES }] = await Promise.all([
          loadHall(),
          import('../library3d/themes'),
          // Sırt yazıları canvas'a çizildiği için yazı tipleri önce hazır olmalı
          document.fonts.load("600 20px 'Playfair Display Variable'", 'Kğşİı').catch(() => []),
          document.fonts.load("italic 500 20px 'Playfair Display Variable'", 'Kğşİı').catch(() => []),
          document.fonts.load("500 20px 'Inter Variable'", 'Kğşİı').catch(() => []),
        ]);
        const canvas = canvasRef.current;
        if (cancelled || !canvas) return;
        const now = latest.current;
        scene = new Scene(
          canvas,
          HALL_THEMES[now.theme],
          now.arrangement,
          (book, small) => latest.current.coverUrl(book, small),
          {
            onHover: (book, x, y) => {
              setHovered(book);
              if (tipRef.current && book) tipRef.current.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
            },
            onPick: (book) => {
              setPickedId(book?.id ?? null);
              if (book) hideHint();
            },
            onMove: (progress, key) => {
              if (progressRef.current) progressRef.current.style.transform = `scaleX(${Math.max(0.02, progress)})`;
              setSection(key);
            },
            onCursor: (book) => setAnnouncement(`${book.title}${book.author ? `, ${book.author}` : ''}, ${book.status}`),
            onTour: setTouring,
            onLost: () => latest.current.onUnsupported(),
          },
          window.matchMedia('(prefers-reduced-motion: reduce)').matches,
        );
        sceneRef.current = scene;
        scene.setBooks(now.books);
        setSections(scene.getLayout().sections);
        setReady(true);
      } catch (error) {
        console.warn('3B kitaplık açılamadı', error);
        if (!cancelled) latest.current.onUnsupported();
      }
    })();
    return () => {
      cancelled = true;
      scene?.dispose();
      sceneRef.current = null;
    };
  }, [hideHint]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene || !ready) return;
    scene.setBooks(books);
    setSections(scene.getLayout().sections);
  }, [books, ready]);

  const matchIds = useMemo(() => (matches ? new Set(matches.map((book) => book.id)) : null), [matches]);
  useEffect(() => {
    if (ready) sceneRef.current?.setMatches(matchIds);
  }, [matchIds, ready]);

  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    void import('../library3d/themes').then(({ HALL_THEMES }) => {
      if (!cancelled) sceneRef.current?.setTheme(HALL_THEMES[theme]);
    });
    return () => {
      cancelled = true;
    };
  }, [theme, ready]);

  const changeArrangement = (next: Arrangement) => {
    setArrangement(next);
    writeJsonStorage(PREF_KEYS.hallArrangement, next);
    const scene = sceneRef.current;
    if (!scene) return;
    scene.setArrangement(next);
    scene.setMatches(matchIds);
    setSections(scene.getLayout().sections);
  };

  // Bulunduğun bölümün düğmesi görünür kalsın
  useEffect(() => {
    const rail = railRef.current;
    const active = rail?.querySelector<HTMLElement>('[aria-current="true"]');
    if (rail && active) rail.scrollTo({ left: active.offsetLeft - rail.clientWidth / 2 + active.clientWidth / 2, behavior: 'smooth' });
  }, [section, sections]);

  const picked = pickedId === null ? null : (books.find((book) => book.id === pickedId) ?? null);
  const pool = matches ?? books;

  const surprise = () => {
    const choices = pool.filter((book) => book.id !== pickedId);
    const book = choices[Math.floor(Math.random() * choices.length)];
    if (book) sceneRef.current?.pick(book.id);
  };

  /** Raftaki sırada önceki/sonraki kitap; filtre varsa yalnızca eşleşenler arasında */
  const step = (direction: 1 | -1) => {
    const scene = sceneRef.current;
    if (!scene || pickedId === null) return;
    const order = scene.getLayout().placements.map((item) => item.book.id).filter((id) => !matchIds || matchIds.has(id) || id === pickedId);
    const next = order[(order.indexOf(pickedId) + direction + order.length) % order.length];
    if (next !== undefined) scene.pick(next);
  };

  const onKeyDown = (event: KeyboardEvent) => {
    const scene = sceneRef.current;
    if (!scene || event.metaKey || event.ctrlKey || event.altKey) return;
    const arrows = { ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as const;
    if (event.key in arrows) {
      event.preventDefault();
      if (picked && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) step(event.key === 'ArrowRight' ? 1 : -1);
      else if (!picked) scene.moveCursor(arrows[event.key as keyof typeof arrows]);
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      if (picked) scene.toggleCover();
      else scene.pickCursor();
    } else if (event.key === 'PageDown' || event.key === 'PageUp') {
      event.preventDefault();
      scene.pan(event.key === 'PageDown' ? 1 : -1);
    } else if (event.key === '+' || event.key === '=') scene.zoom(0.8);
    else if (event.key === '-') scene.zoom(1.25);
  };

  // Esc: önce kitabı rafa koy
  useEffect(() => {
    if (pickedId === null || suspended) return;
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape') sceneRef.current?.release();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pickedId, suspended]);

  const glass = 'border border-white/10 bg-black/45 text-white backdrop-blur-md';
  const tool = 'flex h-10 w-10 items-center justify-center rounded-full transition hover:bg-white/15 focus-visible:outline-2 focus-visible:outline-white disabled:opacity-40';

  return (
    <section className="relative h-full w-full select-none overflow-hidden bg-[#17100b]" aria-label="Gezilebilir kitaplık">
      <canvas
        ref={canvasRef}
        tabIndex={0}
        role="application"
        aria-label="Kitaplık salonu. Ok tuşlarıyla kitaplar arasında gezin, Enter ile kitabı raftan çekin."
        onKeyDown={onKeyDown}
        className="block h-full w-full cursor-grab touch-none outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-white/50"
      />
      <p className="sr-only" aria-live="polite">
        {picked ? `${picked.title} raftan çekildi` : announcement}
      </p>

      {!ready && (
        <div className="absolute inset-0 flex items-center justify-center gap-3 text-sm text-white/70">
          <Spinner size={18} />
          Raflar diziliyor…
        </div>
      )}

      {/* Üzerine gelinen kitabın adı */}
      <div ref={tipRef} className="pointer-events-none absolute left-0 top-0 z-10" aria-hidden="true">
        {hovered && !picked && (
          <div className={`w-max max-w-64 -translate-x-1/2 -translate-y-full rounded-lg px-3 py-1.5 text-center shadow-xl ${glass}`}>
            <p className="font-serif text-sm font-semibold leading-tight">{hovered.title}</p>
            {hovered.author && <p className="mt-0.5 text-xs text-white/70">{hovered.author}</p>}
          </div>
        )}
      </div>

      {ready && (
        <>
          {/* Sağ üst: düzen, tema */}
          <div className={`absolute right-3 top-3 flex flex-row-reverse items-center gap-2 transition duration-300 sm:right-5 sm:top-4 sm:flex-col sm:items-end ${picked ? 'pointer-events-none opacity-0' : ''}`}>
            <div className={`flex rounded-full p-0.5 ${glass}`} role="radiogroup" aria-label="Rafların düzeni">
              {(Object.keys(ARRANGEMENT_LABELS) as Arrangement[]).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={arrangement === id}
                  onClick={() => changeArrangement(id)}
                  className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${arrangement === id ? 'bg-white/90 text-ink' : 'text-white/80 hover:text-white'}`}
                >
                  {ARRANGEMENT_LABELS[id]}
                </button>
              ))}
            </div>
            <label className={`relative flex h-8 items-center gap-1.5 rounded-full pl-3 pr-3 text-xs font-medium ${glass}`}>
              <Palette size={14} aria-hidden="true" />
              <span className="sr-only">Tema</span>
              <span aria-hidden="true">{SHELF_THEMES[theme].label}</span>
              <select value={theme} onChange={(event) => onThemeChange(event.target.value as ShelfThemeId)} className="absolute inset-0 cursor-pointer opacity-0">
                {(Object.keys(SHELF_THEMES) as ShelfThemeId[]).map((id) => (
                  <option key={id} value={id}>
                    {SHELF_THEMES[id].label}
                  </option>
                ))}
              </select>
            </label>
          </div>

          {/* Arama/filtre sonucu */}
          {matches && !picked && (
            <div className={`absolute left-3 top-14 rounded-full px-4 py-2 text-xs font-medium sm:left-5 sm:top-4 ${glass}`} role="status">
              {matches.length === 0 ? 'Eşleşen kitap yok' : `${matches.length} kitap öne çıktı`}
            </div>
          )}

          {hint && !picked && !matches && (
            <div className={`absolute left-3 top-3 flex items-start gap-2 rounded-2xl py-2 pl-4 pr-2 text-xs leading-relaxed max-sm:right-3 max-sm:top-14 sm:left-5 sm:top-4 sm:max-w-sm ${glass}`}>
              <p>
                <span className="hidden [@media(pointer:fine)]:inline">Sürükle ya da kaydır, raflar arasında dolaş. Bir kitaba tıkla, rafından çıksın.</span>
                <span className="[@media(pointer:fine)]:hidden">Kaydırarak dolaş, iki parmakla yaklaş. Bir kitaba dokun, rafından çıksın.</span>
              </p>
              <button type="button" onClick={hideHint} aria-label="İpucunu kapat" className="rounded-full p-1 hover:bg-white/15">
                <X size={14} />
              </button>
            </div>
          )}

          {/* Alt gezinti çubuğu */}
          <div className={`absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/75 via-black/40 to-transparent px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-10 transition duration-300 sm:px-5 ${picked ? 'pointer-events-none translate-y-6 opacity-0' : ''}`}>
            <div className="mx-auto flex max-w-5xl items-center gap-2">
              <button type="button" className={`${tool} ${glass} hidden shrink-0 sm:flex`} onClick={() => sceneRef.current?.pan(-1)} aria-label="Önceki dolap">
                <ArrowLeft size={18} />
              </button>
              <div className="min-w-0 flex-1">
                <div ref={railRef} className="scrollbar-none relative flex gap-1.5 overflow-x-auto py-1" role="group" aria-label="Bölümler">
                  {sections.map((item) => (
                    <button
                      key={item.key}
                      type="button"
                      aria-current={section === item.key}
                      onClick={() => sceneRef.current?.goTo(item.x)}
                      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium transition ${section === item.key ? 'bg-[#e3bf78] text-[#2a1a0c]' : 'bg-white/10 text-white/85 hover:bg-white/20'}`}
                    >
                      {item.label} <span className="opacity-60">{item.count}</span>
                    </button>
                  ))}
                </div>
                <div className="mt-1.5 h-0.5 overflow-hidden rounded-full bg-white/15">
                  <div ref={progressRef} className="h-full origin-left bg-[#e3bf78]" style={{ transform: 'scaleX(0.02)' }} />
                </div>
              </div>
              <button type="button" className={`${tool} ${glass} hidden shrink-0 sm:flex`} onClick={() => sceneRef.current?.pan(1)} aria-label="Sonraki dolap">
                <ArrowRight size={18} />
              </button>
            </div>
            <div className="mt-2.5 flex justify-center">
              <div className={`flex items-center gap-0.5 rounded-full p-0.5 ${glass}`}>
                <button type="button" className={tool} onClick={() => sceneRef.current?.zoom(1.3)} aria-label="Uzaklaş" title="Uzaklaş">
                  <Minus size={17} />
                </button>
                <button type="button" className={tool} onClick={() => sceneRef.current?.zoom(0.75)} aria-label="Yaklaş" title="Yaklaş">
                  <Plus size={17} />
                </button>
                <button type="button" className="flex h-10 items-center gap-2 rounded-full px-3.5 text-xs font-medium transition hover:bg-white/15" onClick={() => sceneRef.current?.setTour(!touring)} aria-pressed={touring}>
                  {touring ? <Pause size={16} /> : <Footprints size={16} />}
                  {touring ? 'Dur' : 'Gezdir'}
                </button>
                <button type="button" className="flex h-10 items-center gap-2 rounded-full px-3.5 text-xs font-medium transition hover:bg-white/15 disabled:opacity-40" onClick={surprise} disabled={pool.length === 0}>
                  <Shuffle size={16} />
                  Rastgele
                </button>
              </div>
            </div>
          </div>
        </>
      )}

      {/* Raftan çekilen kitabın künyesi */}
      {picked && (
        <div className="pointer-events-none absolute inset-0 z-20 flex items-end sm:items-center sm:justify-end sm:p-6 lg:pr-[6%]">
          <div
            key={picked.id}
            role="dialog"
            aria-label={picked.title}
            className="hall-panel scrollbar-thin pointer-events-auto max-h-[52%] w-full select-text overflow-y-auto rounded-t-3xl bg-paper/95 p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-2xl backdrop-blur sm:max-h-full sm:w-[min(400px,46%)] sm:rounded-3xl sm:p-7"
          >
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2 className="font-serif text-2xl font-semibold leading-tight">{picked.title}</h2>
                <p className="mt-1 text-base text-muted">{picked.author || 'Yazar bilinmiyor'}</p>
              </div>
              <button type="button" className="icon-btn -mr-2 -mt-1 shrink-0" onClick={() => sceneRef.current?.release()} aria-label="Rafa geri koy" title="Rafa geri koy">
                <X size={18} />
              </button>
            </div>
            <BookFacts book={picked} canEdit={canEdit} onEdit={onEdit} onDelete={onDelete} onCycleStatus={onCycleStatus} />
            <div className="mt-6 flex items-center gap-1.5 border-t border-line pt-4">
              <button type="button" className="btn-secondary px-2.5" onClick={() => step(-1)} aria-label="Soldaki kitap">
                <ChevronLeft size={17} />
              </button>
              <button type="button" className="btn-secondary px-2.5" onClick={() => step(1)} aria-label="Sağdaki kitap">
                <ChevronRight size={17} />
              </button>
              <button type="button" className="btn-ghost ml-auto" onClick={() => sceneRef.current?.toggleCover()}>
                <BookOpen size={16} />
                Kapağı aç / kapat
              </button>
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
