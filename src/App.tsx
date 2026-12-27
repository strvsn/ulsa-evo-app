import { Redirect, Route } from 'react-router-dom';
import { IonApp, IonRouterOutlet, setupIonicReact } from '@ionic/react';
import { IonReactRouter } from '@ionic/react-router';
import Dashboard from './pages/Dashboard';
import { useUniversalAppLinks } from './hooks/useUniversalAppLinks';
import { routingIdFromAppUrl } from './services/nfc/routing';

/* Core CSS required for Ionic components to work properly */
import '@ionic/react/css/core.css';

/* Basic CSS for apps built with Ionic */
import '@ionic/react/css/normalize.css';
import '@ionic/react/css/structure.css';
import '@ionic/react/css/typography.css';

/* Optional CSS utils that can be commented out */
import '@ionic/react/css/padding.css';
import '@ionic/react/css/float-elements.css';
import '@ionic/react/css/text-alignment.css';
import '@ionic/react/css/text-transformation.css';
import '@ionic/react/css/flex-utils.css';
import '@ionic/react/css/display.css';

/**
 * Ionic Dark Mode
 * -----------------------------------------------------
 * For more info, please see:
 * https://ionicframework.com/docs/theming/dark-mode
 */

/* import '@ionic/react/css/palettes/dark.always.css'; */
/* import '@ionic/react/css/palettes/dark.class.css'; */
/* The user-selected ULSA theme owns color-scheme; do not add a second OS
 * preference axis through Ionic's dark.system palette. */

/* Theme variables */
import './theme/variables.css';
import './theme/control-tokens.css';

setupIonicReact();

const UniversalAppLinks: React.FC = () => {
  useUniversalAppLinks();
  return null;
};

// Redirects run before the link listener. Do not turn a query or an unknown
// path into a directed connection by forwarding only its NFC fragment.
const dashboardHash = (hash: string): string => {
  if (!hash.startsWith('#nfc=')) return hash;
  return window.location.hash === hash && routingIdFromAppUrl(window.location.href) ? hash : '';
};

const App: React.FC = () => (
  <IonApp>
    <IonReactRouter>
      <UniversalAppLinks />
      <IonRouterOutlet>
        <Route exact path="/dashboard">
          <Dashboard />
        </Route>
        <Route exact path="/" render={({ location }) => (
          <Redirect to={{ pathname: '/dashboard', hash: dashboardHash(location.hash) }} />
        )} />
        <Route
          render={({ location }) => (
            location.pathname === '/dashboard'
              ? null
              : <Redirect to={{ pathname: '/dashboard', hash: dashboardHash(location.hash) }} />
          )}
        />
      </IonRouterOutlet>
    </IonReactRouter>
  </IonApp>
);

export default App;
