// Ayarlar — sahip girişi, kitap tanıma seçenekleri, API adresi

import { useEffect, useState, type FormEvent } from 'react';
import { CircleAlert, CircleCheck, KeyRound, LogOut, RefreshCw, ScanText, ServerCog, ShieldCheck } from 'lucide-react';
import type { AppConfig } from '../services/config';
import { DEFAULT_API_BASE } from '../services/config';
import type { RecognizeStatus } from '../services/db';
import { Modal, Spinner, errorMessage } from './ui';

interface SettingsModalProps {
  open: boolean;
  config: AppConfig;
  canEdit: boolean;
  onClose: () => void;
  onSave: (config: AppConfig) => void;
  onLogin: (password: string) => Promise<void>;
  onLogout: () => void;
  checkKey: () => Promise<RecognizeStatus>;
}

const KEY_TEXT: Record<RecognizeStatus['status'], string> = {
  ok: 'Claude anahtarı çalışıyor',
  missing: 'ANTHROPIC_API_KEY sunucuda tanımlı değil — kapak okuma OCR ile yapılıyor',
  invalid: 'Claude anahtarı geçersiz veya süresi dolmuş — yeni anahtar (Expires: Never) oluşturup Cloudflare’de güncelleyin',
  error: 'Claude anahtarı doğrulanamadı',
};

export function SettingsModal({ open, config, canEdit, onClose, onSave, onLogin, onLogout, checkKey }: SettingsModalProps) {
  const [draft, setDraft] = useState(config);
  const [password, setPassword] = useState('');
  const [loginBusy, setLoginBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [keyStatus, setKeyStatus] = useState<RecognizeStatus | null>(null);
  const [keyBusy, setKeyBusy] = useState(false);

  const runKeyCheck = async () => {
    setKeyBusy(true);
    try {
      setKeyStatus(await checkKey());
    } catch (error) {
      setKeyStatus({ status: 'error', detail: errorMessage(error) });
    } finally {
      setKeyBusy(false);
    }
  };

  useEffect(() => {
    if (open && canEdit) void runKeyCheck();
    if (!open) setKeyStatus(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, canEdit]);

  useEffect(() => {
    if (open) {
      setDraft(config);
      setPassword('');
      setLoginError('');
    }
  }, [open, config]);

  const submitLogin = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) return;
    setLoginBusy(true);
    setLoginError('');
    try {
      await onLogin(password);
      setPassword('');
    } catch (error) {
      setLoginError(errorMessage(error));
    } finally {
      setLoginBusy(false);
    }
  };

  const expires = config.authExpiresAt ? new Date(config.authExpiresAt).toLocaleDateString('tr-TR', { day: 'numeric', month: 'long', year: 'numeric' }) : '';

  return (
    <Modal
      open={open}
      onClose={onClose}
      title="Ayarlar"
      subtitle="Sahip girişi ve kitap tanıma"
      footer={
        <>
          <button type="button" className="btn-ghost" onClick={onClose}>
            Vazgeç
          </button>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              onSave({ ...draft, apiBase: draft.apiBase.trim() || DEFAULT_API_BASE });
              onClose();
            }}
          >
            Kaydet
          </button>
        </>
      }
    >
      <div className="space-y-6 px-5 py-5 sm:px-6">
        {/* Sahip girişi */}
        <section className="rounded-xl border border-line bg-white p-4">
          <div className="mb-3 flex items-center gap-2">
            {canEdit ? <ShieldCheck size={18} className="text-read" /> : <KeyRound size={18} className="text-accent" />}
            <h3 className="font-serif text-base font-semibold">Sahip Girişi</h3>
          </div>
          {canEdit ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-sm text-muted">
                Düzenleme modundasınız{expires ? ` · oturum ${expires} tarihine kadar geçerli` : ''}.
              </p>
              <button type="button" className="btn-secondary" onClick={onLogout}>
                <LogOut size={15} />
                Çıkış Yap
              </button>
            </div>
          ) : (
            <form onSubmit={submitLogin} className="space-y-2">
              <p className="text-sm text-muted">Ziyaretçiler kitaplığı yalnızca görüntüler. Kitap eklemek ve düzenlemek için şifrenizi girin.</p>
              <div className="flex gap-2">
                <input
                  type="password"
                  className="field"
                  placeholder="Şifre"
                  autoComplete="current-password"
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                />
                <button type="submit" className="btn-primary shrink-0" disabled={loginBusy || !password}>
                  {loginBusy && <Spinner size={14} />}
                  Giriş
                </button>
              </div>
              {loginError && <p className="text-sm text-danger">{loginError}</p>}
            </form>
          )}
        </section>

        {/* Kitap tanıma */}
        <section className="space-y-4">
          <div className="flex items-center gap-2">
            <ScanText size={18} className="text-accent" />
            <h3 className="font-serif text-base font-semibold">Kitap Tanıma</h3>
          </div>
          <p className="-mt-2 text-sm leading-relaxed text-muted">
            Ön kapak fotoğrafı sunucu üzerinden Claude Haiku ile okunur (başlık, yazar, yayınevi); sayfa sayısı ve yıl Google Books / Open Library'den
            tamamlanır. Claude kullanılamazsa tarayıcıdaki OCR devreye girer (ilk kullanımda ~15 MB dil verisi indirilir).
          </p>
          {canEdit && (
            <p className="rounded-xl border border-line bg-white p-3.5 text-xs leading-relaxed text-muted">
              Sunucuda <code className="font-mono text-ink">ANTHROPIC_API_KEY</code> (kapak okuma) ve <code className="font-mono text-ink">GOOGLE_BOOKS_API_KEY</code> (sayfa/yıl) tanımlı olmalı
              (Cloudflare → Worker → Settings → Variables and Secrets). Anahtarlar tarayıcıya gönderilmez.
            </p>
          )}
          {canEdit && (
            <div
              className={`flex items-start gap-2 rounded-xl border p-3.5 text-sm ${
                keyStatus?.status === 'ok' ? 'border-read/40 bg-read/5' : keyStatus ? 'border-danger/40 bg-danger/5' : 'border-line bg-white'
              }`}
            >
              {keyBusy || !keyStatus ? (
                <Spinner size={16} />
              ) : keyStatus.status === 'ok' ? (
                <CircleCheck size={16} className="mt-0.5 shrink-0 text-read" />
              ) : (
                <CircleAlert size={16} className="mt-0.5 shrink-0 text-danger" />
              )}
              <p className="flex-1 leading-snug">
                {keyBusy || !keyStatus ? 'Claude anahtarı kontrol ediliyor…' : KEY_TEXT[keyStatus.status]}
                {keyStatus?.detail && !keyBusy ? <span className="text-muted"> ({keyStatus.detail})</span> : null}
              </p>
              <button type="button" className="text-muted hover:text-ink" onClick={() => void runKeyCheck()} disabled={keyBusy} aria-label="Yeniden kontrol et">
                <RefreshCw size={15} />
              </button>
            </div>
          )}
        </section>

        {/* Gelişmiş */}
        <details className="group rounded-xl border border-line bg-white p-3.5">
          <summary className="flex cursor-pointer list-none items-center gap-2 text-sm font-medium">
            <ServerCog size={16} className="text-accent" />
            Gelişmiş: API adresi
          </summary>
          <div className="mt-3 space-y-1.5">
            <input
              className="field font-mono text-xs"
              value={draft.apiBase}
              onChange={(event) => setDraft({ ...draft, apiBase: event.target.value })}
              spellCheck={false}
            />
            <p className="text-xs text-muted">Varsayılan: {DEFAULT_API_BASE}. Mobil uygulama da aynı API’yi (https://gelengitech.com/bookstore/api) kullanır.</p>
          </div>
        </details>
      </div>
    </Modal>
  );
}
