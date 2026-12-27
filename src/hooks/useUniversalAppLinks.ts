import { useEffect } from 'react';
import { useHistory } from 'react-router-dom';
import { App } from '@capacitor/app';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { routingIdFromAppUrl, routingIdFromOpenUrl } from '../services/nfc/routing';
import { publishNfcRoutingIntent } from '../services/nfc/intent';

const LAUNCH_EVENT_DUPLICATE_WINDOW_MS = 1500;

export const getUniversalAppLinkRoute = (value: string): '/dashboard' | null => {
  try {
    const url = new URL(value);
    return url.origin === 'https://ulsa-evo.strvsn.net'
      && !url.username && !url.password
      && (url.pathname === '/app/open' || url.pathname === '/app/open/')
      ? '/dashboard' : null;
  } catch {
    return null;
  }
};

export const useUniversalAppLinks = (): void => {
  const history = useHistory();

  useEffect(() => {
    if (!Capacitor.isNativePlatform()) {
      const consumeWebLink = () => {
        const routingId = routingIdFromAppUrl(window.location.href);
        if (!routingId) return;
        // The route hint is one-shot and must not survive a refresh or copied URL.
        window.history.replaceState(window.history.state, '', `${window.location.pathname}${window.location.search}`);
        publishNfcRoutingIntent(routingId);
      };
      consumeWebLink();
      window.addEventListener('hashchange', consumeWebLink);
      return () => window.removeEventListener('hashchange', consumeWebLink);
    }
    if (Capacitor.getPlatform() !== 'ios') return;

    let disposed = false;
    let listener: PluginListenerHandle | undefined;
    let handledOpenEvent = false;
    let handledLaunch: { url: string; at: number } | null = null;
    const open = ({ url }: { url: string }, source: 'event' | 'launch') => {
      if (disposed) return;
      const route = getUniversalAppLinkRoute(url);
      if (!route) return;
      if (source === 'launch') {
        // A newer appUrlOpen wins if getLaunchUrl resolves after it.
        if (handledOpenEvent) return;
        handledLaunch = { url, at: Date.now() };
      } else {
        handledOpenEvent = true;
        const elapsed = handledLaunch ? Date.now() - handledLaunch.at : null;
        const duplicateLaunch = handledLaunch?.url === url && elapsed !== null &&
          elapsed >= 0 && elapsed <= LAUNCH_EVENT_DUPLICATE_WINDOW_MS;
        if (duplicateLaunch || (elapsed !== null &&
            (elapsed < 0 || elapsed > LAUNCH_EVENT_DUPLICATE_WINDOW_MS))) {
          handledLaunch = null;
        }
        // Capacitor can deliver one launch through both APIs. Keep later taps actionable.
        if (duplicateLaunch) return;
      }
      const routingId = routingIdFromOpenUrl(url);
      if (routingId) publishNfcRoutingIntent(routingId);
      if (history.location.pathname !== route) {
        history.replace(route);
      }
    };

    void (async () => {
      // Listen first so a link arriving during launch-URL retrieval is not lost.
      const handle = await App.addListener('appUrlOpen', (event) => open(event, 'event'));
      if (disposed) {
        await handle.remove();
        return;
      }
      listener = handle;
      const launch = await App.getLaunchUrl();
      if (launch) open(launch, 'launch');
    })().catch(() => {
      console.warn('EVO APP could not initialize app links.');
    });

    return () => {
      disposed = true;
      void listener?.remove();
    };
  }, [history]);
};
