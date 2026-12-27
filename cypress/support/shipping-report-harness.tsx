import { setupIonicReact } from '@ionic/react';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import BLESettingsDrawer from '../../src/components/BLESettingsDrawer';
import { drawerLayoutFixtureProps } from './drawer-layout-fixture';
import fixture from '../../contracts/shipping-report-v1.fixture.json';
import { parseShippingReport } from '../../src/services/ble/shippingReportProtocol';
import type { ShippingReportViewState } from '../../src/types/shippingReport';
import '@ionic/react/css/core.css';
import '@ionic/react/css/normalize.css';
import '@ionic/react/css/structure.css';
import '../../src/theme/variables.css';
import '../../src/theme/control-tokens.css';

setupIonicReact({ mode: 'ios' });
const params = new URLSearchParams(location.search);
const report = parseShippingReport(new DataView(Uint8Array.from(fixture.bytes).buffer));
const scenario = params.get('scenario');
if (scenario === 'factory-failures') {
  report.points[1] = { ...report.points[1], factoryResult: 2 };
  report.initialTests[0] = { ...report.initialTests[0], factoryResult: 2 };
}
if (scenario === 'comparison') {
  report.points[1] = { ...report.points[1], reference: 5, measured: 5.28, factoryResult: 2 };
  report.points[8] = { ...report.points[8], reference: 30, measured: 30.2 };
}
if (scenario === 'missing') report.points[0] = { ...report.points[0], reference: null, measured: null, factoryResult: 0 };
if (scenario === 'unknown') { report.modelCode = 72; report.policyId = 0; }
if (scenario === 'inconsistent') report.recordStatus = 2;
const status: ShippingReportViewState['status'] = scenario === 'disconnected' ? 'disconnected' : scenario === 'manual' ? 'idle' : scenario === 'missing' ? 'incomplete'
  : scenario === 'inconsistent' ? 'inconsistent'
    : scenario === 'stale' || scenario === 'unsupported' || scenario === 'communication' ? scenario : 'ready';
const initialState: ShippingReportViewState = { status,
  report: ['idle', 'disconnected', 'stale', 'unsupported', 'communication'].includes(status) ? null : report, message: null };
const light = params.get('theme') !== 'dark';
let requests = 0;
document.documentElement.dataset.reportRequests = '0';
export const ReportHarness = () => {
  const [state, setState] = useState(initialState);
  const [open, setOpen] = useState(true);
  return <>
    {!open && <button onClick={() => setOpen(true)}>設定を開く</button>}
    <BLESettingsDrawer {...drawerLayoutFixtureProps} isOpen={open} onDismiss={() => setOpen(false)}
      deviceInfo={{ ...drawerLayoutFixtureProps.deviceInfo, productSerial: '010203040506' }}
      shippingReportState={state} themeIsLight={light} currentThemeIndex={light ? 7 : 3}
      onLoadShippingReport={() => {
        document.documentElement.dataset.reportRequests = String(++requests);
        if (scenario === 'manual') setState({ status: 'loading', report: null, message: null });
      }} />
  </>;
};
createRoot(document.getElementById('root')!).render(<ReportHarness />);
document.documentElement.dataset.shippingReportHarness = 'ready';
