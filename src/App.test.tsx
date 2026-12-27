// @vitest-environment-options {"url":"https://app.ulsa-evo.strvsn.net/"}
import { render, screen } from '@testing-library/react';
import { afterEach, vi } from 'vitest';
import { clearNfcRoutingIntent, subscribeNfcRoutingIntent } from './services/nfc/intent';
import App from './App';

vi.mock('@ionic/react', async () => {
  const actual = await vi.importActual<typeof import('@ionic/react')>('@ionic/react');
  const React = await import('react');
  const Container = ({ children }: { children?: unknown }) =>
    React.createElement('div', null, children as React.ReactNode);

  return {
    ...actual,
    IonApp: Container,
    IonRouterOutlet: Container,
    setupIonicReact: vi.fn(),
  };
});

vi.mock('@ionic/react-router', async () => ({
  IonReactRouter: (await import('react-router-dom')).BrowserRouter,
}));

vi.mock('./pages/Dashboard', async () => {
  const { useLocation } = await import('react-router-dom');
  const DashboardRouteMock = () => {
    const location = useLocation();
    return (
      <main data-testid="dashboard-route" data-pathname={location.pathname} data-hash={location.hash}>
        Dashboard
      </main>
    );
  };

  return {
    default: DashboardRouteMock,
  };
});

const route = '1234567890ab';
const hint = `#nfc=v2-${route}`;

afterEach(() => {
  window.history.replaceState(null, '', '/');
  clearNfcRoutingIntent(route);
});

test.each([
  ['app root', '/'],
  ['dashboard route', '/dashboard'],
  ['unknown route', '/saved/deep-link'],
])('renders Dashboard for the %s', (_label, initialPath) => {
  window.history.replaceState(null, '', initialPath);

  render(<App />);

  expect(screen.getByTestId('dashboard-route')).toHaveAttribute('data-pathname', '/dashboard');
});

test.each(['/', '/dashboard'])('delivers the canonical NFC target once from %s and clears the URL', path => {
  window.history.replaceState(null, '', path + hint);
  const received: string[] = [];
  const unsubscribe = subscribeNfcRoutingIntent(id => received.push(id));
  try {
    render(<App />);
    expect(screen.getByTestId('dashboard-route')).toHaveAttribute('data-pathname', '/dashboard');
    expect(received).toEqual([route]);
    expect(window.location.hash).toBe('');
  } finally {
    unsubscribe();
  }
});

test.each(['/?source=other', '/?', '/unknown', '/dashboard/', '/dashboard?source=other'])(
  'does not turn %s into a directed NFC connection through a redirect',
  path => {
    window.history.replaceState(null, '', path + hint);
    const received: string[] = [];
    const unsubscribe = subscribeNfcRoutingIntent(id => received.push(id));
    try {
      render(<App />);
      expect(screen.getByTestId('dashboard-route')).toHaveAttribute('data-pathname', '/dashboard');
      expect(received).toEqual([]);
      expect(window.location.href).not.toBe(`https://app.ulsa-evo.strvsn.net/dashboard${hint}`);
    } finally {
      unsubscribe();
    }
  },
);

test('preserves unrelated fragments during dashboard navigation', () => {
  window.history.replaceState(null, '', '/other#help');
  render(<App />);
  expect(window.location.hash).toBe('#help');
});

test('handles a new canonical NFC fragment on the open dashboard once and stops after unmount', () => {
  const received: string[] = [];
  const unsubscribe = subscribeNfcRoutingIntent(id => received.push(id));
  const change = (value: string) => {
    window.history.replaceState(null, '', value);
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  };
  try {
    window.history.replaceState(null, '', '/dashboard');
    const { unmount } = render(<App />);
    change('/dashboard?source=other' + hint);
    change('/dashboard#help');
    expect(window.location.hash).toBe('#help');
    expect(received).toEqual([]);
    change('/dashboard' + hint);
    expect(window.location.hash).toBe('');
    window.dispatchEvent(new HashChangeEvent('hashchange'));
    expect(received).toEqual([route]);
    unmount();
    change('/dashboard' + hint);
    expect(received).toEqual([route]);
  } finally {
    unsubscribe();
  }
});
