// Ortak arayüz parçaları: Modal, onay penceresi, spinner, toast

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { AnimatePresence } from 'motion/react';
import * as m from 'motion/react-m';
import { AlertTriangle, CheckCircle2, Info, Loader2, X } from 'lucide-react';

// ------------------------------------------------------------------ Sayfa kaydırma kilidi

let locks = 0;
const openModals: object[] = [];

/** Pencere açıkken arkadaki sayfa kaymasın. İç içe pencereler sayılır; son kapanan kilidi açar */
export function lockScroll(): () => void {
  if (locks++ === 0) document.documentElement.style.overflow = 'hidden';
  let released = false;
  return () => {
    if (released) return;
    released = true;
    if (--locks === 0) document.documentElement.style.overflow = '';
  };
}

// ------------------------------------------------------------------ Modal

interface ModalProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  subtitle?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  /** Tailwind max-w sınıfı */
  size?: 'sm' | 'md' | 'lg' | 'xl' | 'full';
  /** İşlem sürerken dışarı tıklayarak/ESC ile kapatmayı engelle */
  locked?: boolean;
}

const SIZE_CLASS: Record<NonNullable<ModalProps['size']>, string> = {
  sm: 'max-w-sm',
  md: 'max-w-lg',
  lg: 'max-w-3xl',
  xl: 'max-w-5xl',
  full: 'max-w-none h-full',
};

export function Modal({ open, onClose, title, subtitle, children, footer, size = 'md', locked = false }: ModalProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  // onClose/locked her çizimde değişebilir; ref ile okunur ki odak yazarken panele geri sıçramasın
  const latest = useRef({ onClose, locked });
  latest.current = { onClose, locked };

  useEffect(() => {
    if (!open) return;
    const layer = {};
    openModals.push(layer);
    const onKey = (event: KeyboardEvent) => {
      // İç içe pencerelerde Esc yalnızca en üsttekini kapatır
      if (event.key === 'Escape' && !latest.current.locked && openModals[openModals.length - 1] === layer) latest.current.onClose();
    };
    const unlock = lockScroll();
    window.addEventListener('keydown', onKey);
    const opener = document.activeElement;
    panelRef.current?.focus();
    return () => {
      openModals.splice(openModals.indexOf(layer), 1);
      unlock();
      window.removeEventListener('keydown', onKey);
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, [open]);

  return (
    <AnimatePresence>
      {open && (
        <m.div
          className="fixed inset-0 z-50 flex items-end justify-center bg-ink/40 pt-[max(1rem,env(safe-area-inset-top))] backdrop-blur-[2px] sm:items-center sm:p-4"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !locked) onClose();
          }}
        >
          <m.div
            ref={panelRef}
            tabIndex={-1}
            role="dialog"
            aria-modal="true"
            className={`flex max-h-[94dvh] w-full flex-col overflow-hidden rounded-t-2xl bg-paper shadow-2xl outline-none sm:rounded-2xl ${SIZE_CLASS[size]}`}
            initial={{ y: 24, opacity: 0, scale: 0.98 }}
            animate={{ y: 0, opacity: 1, scale: 1 }}
            exit={{ y: 24, opacity: 0, scale: 0.98 }}
            transition={{ type: 'spring', damping: 30, stiffness: 360 }}
          >
            {(title || subtitle) && (
              <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4 sm:px-6">
                <div className="min-w-0">
                  {title && <h2 className="font-serif text-xl font-semibold leading-tight">{title}</h2>}
                  {subtitle && <p className="mt-0.5 text-sm text-muted">{subtitle}</p>}
                </div>
                <button type="button" className="icon-btn -mr-2 shrink-0" onClick={onClose} disabled={locked} aria-label="Kapat">
                  <X size={18} />
                </button>
              </div>
            )}
            <div className="scrollbar-thin flex-1 overflow-y-auto">{children}</div>
            {footer && <div className="flex flex-wrap items-center justify-end gap-2 border-t border-line bg-white/60 px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-6 sm:pb-3">{footer}</div>}
          </m.div>
        </m.div>
      )}
    </AnimatePresence>
  );
}

// ------------------------------------------------------------------ Onay

interface ConfirmDialogProps {
  open: boolean;
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmDialog({ open, title, message, confirmLabel = 'Onayla', danger = false, busy = false, onConfirm, onCancel }: ConfirmDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      size="sm"
      locked={busy}
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onCancel} disabled={busy}>
            Vazgeç
          </button>
          <button type="button" className={danger ? 'btn-danger' : 'btn-primary'} onClick={onConfirm} disabled={busy}>
            {busy && <Spinner size={14} />}
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="px-5 py-4 text-sm leading-relaxed text-muted sm:px-6">{message}</div>
    </Modal>
  );
}

// ------------------------------------------------------------------ Spinner

export function Spinner({ size = 16, className = '' }: { size?: number; className?: string }) {
  return <Loader2 size={size} className={`animate-spin ${className}`} aria-hidden="true" />;
}

// ------------------------------------------------------------------ Toast

type ToastKind = 'success' | 'error' | 'info';
interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastApi {
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastApi | null>(null);

export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  const push = useCallback((kind: ToastKind, message: string) => {
    const id = ++counter.current;
    setItems((current) => [...current.slice(-3), { id, kind, message }]);
    window.setTimeout(() => setItems((current) => current.filter((item) => item.id !== id)), kind === 'error' ? 6000 : 3500);
  }, []);

  const api = useMemo<ToastApi>(
    () => ({
      success: (message) => push('success', message),
      error: (message) => push('error', message),
      info: (message) => push('info', message),
    }),
    [push],
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      <div className="pointer-events-none fixed inset-x-0 top-[max(0.75rem,env(safe-area-inset-top))] z-[70] flex flex-col items-center gap-2 px-3" aria-live="polite">
        <AnimatePresence>
          {items.map((item) => (
            <m.div
              key={item.id}
              initial={{ opacity: 0, y: -12 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -12 }}
              className="pointer-events-auto flex max-w-md items-start gap-2.5 rounded-xl border border-line bg-white px-4 py-3 text-sm shadow-lg"
            >
              {item.kind === 'success' && <CheckCircle2 size={18} className="mt-px shrink-0 text-read" />}
              {item.kind === 'error' && <AlertTriangle size={18} className="mt-px shrink-0 text-danger" />}
              {item.kind === 'info' && <Info size={18} className="mt-px shrink-0 text-accent" />}
              <span>{item.message}</span>
            </m.div>
          ))}
        </AnimatePresence>
      </div>
    </ToastContext.Provider>
  );
}

export function useToast(): ToastApi {
  const context = useContext(ToastContext);
  if (!context) throw new Error('useToast ToastProvider içinde kullanılmalı');
  return context;
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : 'Beklenmeyen bir hata oluştu';
}
