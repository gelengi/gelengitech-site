import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { LazyMotion, MotionConfig, domAnimation } from 'motion/react';
import App from './App';
import { ToastProvider } from './components/ui';
import './index.css';
import { mock, scan } from './deneme';

const root = document.getElementById('root');
if (!root) throw new Error('#root bulunamadı');

const start = () => createRoot(root, { onUncaughtError: (error, info) => { const pre = document.createElement('pre'); pre.textContent = 'HATA: ' + String(error) + (error instanceof Error ? error.stack : '') + (info.componentStack ?? ''); document.body.append(pre); } }).render(
  <StrictMode>
    <LazyMotion features={domAnimation} strict>
      <MotionConfig reducedMotion="user">
        <ToastProvider>
          <App />
        </ToastProvider>
      </MotionConfig>
    </LazyMotion>
  </StrictMode>,
);
if (location.search === '?tarama') void scan();
else void mock().then(start);
