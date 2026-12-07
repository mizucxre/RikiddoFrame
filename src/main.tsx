import { createRoot } from 'react-dom/client';
import './styles.css';
import { App } from './App';
import { lang, tx } from './i18n';

document.documentElement.lang = lang;
document.title = tx('RikiddoFrame — монтаж с AI');

createRoot(document.getElementById('root')!).render(<App />);

// в режиме разработки — доступ к внутренностям из консоли, для отладки
if (import.meta.env.DEV) {
  void Promise.all([import('./state/store'), import('./actions'), import('./engine/engine'), import('./state/ops'), import('./engine/exact'), import('./engine/exporter')]).then(
    ([store, actions, eng, ops, exact, exporter]) => {
      (window as unknown as Record<string, unknown>).__rikiddo = { ...store, actions, engine: eng.engine, ops, exact, exporter };
    },
  );
}
