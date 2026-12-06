import React from 'react';
import ReactDOM from 'react-dom/client';
import { ReminderCard } from './components/reminders/ReminderCard';
import * as api from './services/api';
import './styles/index.css';
import './styles/reminder-card.css';

// The card is a separate webview, so it does not inherit the main window's
// `dark` class. Apply the persisted theme before rendering.
const media = window.matchMedia('(prefers-color-scheme: dark)');
void api
  .settingsGet()
  .then((settings) => {
    const dark =
      settings.theme === 'dark' || (settings.theme === 'system' && media.matches);
    document.documentElement.classList.toggle('dark', dark);
  })
  .catch(() => {
    document.documentElement.classList.toggle('dark', media.matches);
  });

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ReminderCard />
  </React.StrictMode>,
);
