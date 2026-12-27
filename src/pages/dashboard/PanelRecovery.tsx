import { Component, lazy, Suspense, useEffect, useRef, useState, type ReactNode, type ComponentType } from 'react';
import { NativeControlButton } from '../../components/controls';
import './PanelRecovery.css';

type Recovery = { label: string; close: () => void; retry?: () => void };

function RecoveryDialog({ label, close, retry }: Recovery) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal?.();
    return () => dialog.close?.();
  }, []);
  return (
    <dialog className="panel-recovery" ref={ref} aria-label={label}
      onCancel={event => { event.preventDefault(); close(); }}>
      <strong role="status">{label}{retry ? 'を読み込めませんでした' : 'を読み込んでいます'}</strong>
      {retry && <p>通信環境を確認し、もう一度お試しください。</p>}
      <div>
        <NativeControlButton controlSize="M44" controlVariant="secondary" onClick={close}>閉じる</NativeControlButton>
        {retry && <NativeControlButton controlSize="M44" controlVariant="primary" onClick={retry}>再試行</NativeControlButton>}
      </div>
    </dialog>
  );
}

function Pending({ label, close }: Recovery) {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    const id = window.setTimeout(() => setVisible(true), 800);
    return () => window.clearTimeout(id);
  }, []);
  return visible ? <RecoveryDialog label={label} close={close} /> : null;
}

// Keep the dashboard mounted. A rejected lazy import needs a new React.lazy instance.
export function recoverablePanel<P extends object>(
  label: string, load: () => Promise<{ default: ComponentType<P> }>,
) {
  // Browsers remember rejected module URLs. Retry only the bundled entry from
  // the same origin, with a fresh fragment (the HTTP resource stays identical).
  let failed = false;
  async function resolvePanel() {
    try {
      return await load();
    } catch (error) {
      if (!failed) { failed = true; throw error; }
      const url = error instanceof Error && error.message.match(/Failed to fetch dynamically imported module: (\S+)$/)?.[1];
      if (!url) throw error;
      const source = new URL(url);
      if (source.origin !== location.origin ||
        !/^\/(?:assets\/(?:BLEModal|BLESettingsDrawerBridge)-[\w-]+\.js|src\/components\/(?:BLEModal|BLESettingsDrawerBridge)\.tsx)$/.test(source.pathname)) throw error;
      source.hash = 'retry-' + Date.now();
      return import(/* @vite-ignore */ source.href) as Promise<{ default: ComponentType<P> }>;
    }
  }
  const create = () => lazy(resolvePanel);
  let initial = create();
  return class PanelBoundary extends Component<{ active: boolean; close: () => void; children: (panel: typeof initial) => ReactNode }> {
    state = { failed: false, panel: initial };
    static getDerivedStateFromError() { return { failed: true }; }
    componentDidCatch() { initial = create(); }
    render() {
      const { active, close, children } = this.props;
      const Panel = this.state.panel;
      if (this.state.failed) {
        return active ? <RecoveryDialog label={label} close={close}
          retry={() => this.setState({ failed: false, panel: initial })} /> : null;
      }
      return (
        <Suspense fallback={active && <Pending label={label} close={close} />}>
          {children(Panel)}
        </Suspense>
      );
    }
  };
}
