import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/App';
import { startOfflineSupport } from './app/offlineSupport';
import { loadOnlineUi } from './app/onlineUi';
import { StartupProblem } from './app/StartupProblem';
import { ServicesContext, startServices } from './app/services';
import './ui/tokens.css';
import './ui/base.css';

const container = document.getElementById('root');
if (!container) throw new Error('index.html has no #root element');
const root = createRoot(container);

Promise.all([startServices(), loadOnlineUi()]).then(
  ([services, onlineUi]) =>
    root.render(
      <StrictMode>
        <ServicesContext value={services}>
          <App onlineUi={onlineUi} />
        </ServicesContext>
      </StrictMode>,
    ),
  (error: unknown) => {
    console.error('The application could not start', error);
    root.render(<StartupProblem error={error} />);
  },
);
startOfflineSupport();
