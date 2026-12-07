import { useEffect, useState } from 'react';
import { useStore } from './state/store';
import { boot } from './actions';
import { initAi } from './ai/client';
import { initFeatures } from './features';
import { onShortcut } from './shortcuts';
import { TitleBar } from './ui/TitleBar';
import { initPrefs, usePrefs } from './prefs';
import { openSettings } from './commands';
import { LeftPanel } from './ui/LeftPanel';
import { Preview } from './ui/Preview';
import { Timeline } from './ui/Timeline';
import { Chat } from './ui/Chat';
import { Dialogs, Splash } from './ui/Dialogs';
import { Panel, Splitter, rememberedPanels } from './ui/Dock';
import { Toasts } from './ui/kit';
import { tx } from './i18n';

export function App() {
  const ready = useStore((s) => s.ready);
  const detached = useStore((s) => s.detached);
  const layout = useStore((s) => s.layout);
  const [fatal, setFatal] = useState('');

  useEffect(() => {
    initPrefs();
    initAi();
    initFeatures();
    boot()
      .then(() => {
        useStore.setState({ detached: rememberedPanels() });
        // после смены языка интерфейс перезагружается — возвращаем человека в настройки
        const reopen = sessionStorage.getItem('rikiddo.reopen');
        if (reopen) {
          sessionStorage.removeItem('rikiddo.reopen');
          openSettings(reopen);
        } else if (usePrefs.getState().startup === 'projects') useStore.setState({ dialog: 'projects' });
      })
      .catch((e) => setFatal((e as Error).message));
    window.addEventListener('keydown', onShortcut);
    // когда человек выделяет клип — показываем его свойства
    const unsub = useStore.subscribe((s, prev) => {
      if (s.selection !== prev.selection && s.selection.length === 1 && prev.selection[0] !== s.selection[0] && s.leftTab !== 'props' && !s.aiBusy) {
        useStore.setState({ leftTab: 'props' });
      }
    });
    return () => {
      window.removeEventListener('keydown', onShortcut);
      unsub();
    };
  }, []);

  if (fatal) {
    return (
      <div className="splash">
        <b>{tx('Не удалось запустить редактор')}</b>
        <span>{fatal}</span>
      </div>
    );
  }
  if (!ready) return <Splash />;

  const left = !detached.left, chat = !detached.chat, timeline = !detached.timeline;
  const cols = [left && `${layout.leftW}px`, left && '5px', 'minmax(0, 1fr)', chat && '5px', chat && `${layout.chatW}px`].filter(Boolean).join(' ');
  const rows = ['var(--title-h)', 'minmax(0, 1fr)', timeline && '5px', timeline && `${layout.tlH}px`].filter(Boolean).join(' ');

  return (
    <div className="app" style={{ gridTemplateRows: rows }}>
      <TitleBar />
      <div className="workspace" style={{ gridTemplateColumns: cols }}>
        <Panel id="left"><LeftPanel /></Panel>
        {left && <Splitter prop="leftW" dir="x" />}
        <Panel id="preview" placeholder><Preview /></Panel>
        {chat && <Splitter prop="chatW" dir="x" invert />}
        <Panel id="chat"><Chat /></Panel>
      </div>
      {timeline && <Splitter prop="tlH" dir="y" invert />}
      <Panel id="timeline"><Timeline /></Panel>
      <Dialogs />
      <Toasts />
    </div>
  );
}
