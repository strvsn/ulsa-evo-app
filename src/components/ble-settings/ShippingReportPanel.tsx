import { compareIdentity } from './reportIdentity';
import { ReportCopy } from './ReportCopy';
import { FileChartColumnIncreasing } from 'lucide-react';
import type { ShippingReportViewState } from '../../types/shippingReport';
import type { getShippingReportFirmwareRequirement } from '../../services/updateNotices';
import { NativeControlButton } from '../controls';
import { AdvancedDetails, InfoGrid, SectionCard } from './primitives';
import { ShippingReportChart } from './ShippingReportChart';
import { DirectionalSensitivityReferencePanel } from './DirectionalSensitivityReferencePanel';
import {
  assessShippingReportPoint, formatShippingNumber, hasShippingReportPublicSpecification,
  shippingDestinationCode,
  SHIPPING_REPORT_ASSESSMENT_LABELS, shippingFactoryResultLabel, shippingReportPointLabel,
} from '../../services/ble/shippingReportDisplay';
import './styles/shipping-report.css';

const STATUS_TEXT: Record<ShippingReportViewState['status'], string> = {
  idle: '', disconnected: '設定を閉じて、上部の「本体に接続」を押してください。',
  loading: '本体から出荷成績書を取得しています…', ready: '出荷時の保存記録',
  maintenance: '本体が設定・更新モードのため、出荷成績書は読み取れません。計測モードに戻ってから読み取ってください。',
  stale: '本体の設定・状態が変わったため、成績書の表示を停止しました。すべての接続端末を切断してから再接続してください。',
  unsupported: 'このファームウェアは出荷成績書の読取りに対応していません。',
  incomplete: '出荷成績書の記録が不足しています。未記録の値は表示・判定しません。',
  inconsistent: '記録の整合性を確認できません。合格結果として扱わないでください。',
  communication: '出荷成績書を取得できませんでした。計測接続はそのまま使用できます。',
};

type Props = {
  state: ShippingReportViewState;
  onLoad: () => void;
  nfcRoute?: boolean;
  serial?: string | null;
  route?: string | null;
  webBluetooth?: boolean;
  onOpenFirmware?: () => void;
  themeIndex: number;
  firmwareRequirement?: ReturnType<typeof getShippingReportFirmwareRequirement>;
};

export const ShippingReportPanel = ({ state, onLoad, themeIndex, firmwareRequirement, nfcRoute, serial, route, webBluetooth, onOpenFirmware }: Props) => {
  const report = state.report;
  const match = report ? compareIdentity(report, serial, route) : 'unknown';
  const identityConfirmed = match === 'same' && (!nfcRoute || !!route);
  // Web Bluetooth blocks DIS 0x2A25. The report cannot verify its own serial.
  const manualCheck = webBluetooth && !serial && !route && !nfcRoute && match === 'unknown'
    && !!report?.serialNumber && state.status === 'ready';
  const known = report ? hasShippingReportPublicSpecification(report) : false;
  const assessments = report?.points.map(point =>
    assessShippingReportPoint(point, known && report.recordStatus !== 2)) ?? [];
  const outside = assessments.filter(result => result === 'outside').length;
  const allInside = assessments.length === 9 && assessments.every(result => result === 'inside');
  const showRequirement = (state.status === 'idle' || state.status === 'unsupported') &&
    (firmwareRequirement?.needsEsp32 || firmwareRequirement?.needsStm32);
  const retry = ['incomplete', 'inconsistent', 'communication'].includes(state.status);
  const loading = state.status === 'loading';
  const statusClass = retry ? 'ble-settings-message danger'
    : ['maintenance', 'unsupported', 'stale'].includes(state.status) ? 'ble-settings-message warning' : undefined;
  return <section className="shipping-report" data-testid="shipping-report-panel">
    <SectionCard icon={<FileChartColumnIncreasing size={18} aria-hidden="true" />} title="製造時の検査記録">
      {!showRequirement && state.status !== 'idle' && <p className={statusClass} role="status">
        {nfcRoute && state.status === 'disconnected' ? '設定の「NFC」で指定された本体に接続してください。' : STATUS_TEXT[state.status]}
      </p>}
      {showRequirement && firmwareRequirement && <>
        <p className="ble-settings-message warning" role="status">
          出荷成績書の読取りには対応する
          {firmwareRequirement.needsEsp32 && firmwareRequirement.needsStm32 ? 'ESP32・STM32'
            : firmwareRequirement.needsEsp32 ? 'ESP32' : 'STM32'}ファームウェアが必要です。通常計測は継続できます。
        </p>
        {firmwareRequirement.needsEsp32ForStm32Update && <p className="ble-settings-note">
          アプリからSTM32を更新するには、先にSTM32更新機能に対応するESP32ファームウェアが必要です。
        </p>}
      </>}
      {(showRequirement || state.status === 'unsupported') && onOpenFirmware &&
        <NativeControlButton className="ble-settings-action-button outline" controlSize="M44" controlVariant="secondary" onClick={onOpenFirmware}>FW更新で対応版を確認</NativeControlButton>}
      {state.message && state.message !== STATUS_TEXT[state.status] &&
        <details className="ble-settings-advanced"><summary>詳細情報</summary>{state.message}</details>}
      {!showRequirement && (state.status === 'idle' || loading || retry) && (
        <NativeControlButton
          controlSize="M44"
          controlVariant="primary"
          tone="accent"
          className="ble-settings-action-button primary"
          operationalState={{ kind: loading ? 'busy' : 'idle' }}
          onClick={onLoad}
        >
          {retry ? '再試行' : '本体から読み取る'}
        </NativeControlButton>
      )}
      {report && !manualCheck && match !== 'same' && <p role="status" className="ble-settings-message warning">
        {match === 'different' ? '本体と成績書のS/Nが異なります。接続先を確認し、再接続して読み直してください。'
          : match === 'route' ? 'NFC指定先と接続中の本体が異なります。' : '本体と成績書のS/Nを照合できません。'}
      </p>}
      {report && <InfoGrid rows={[
        { label: '製品', value: report.productCode === 4 ? 'ULSA EVO' : `製品コード ${report.productCode}` },
        { label: '型番', value: report.productCode === 4 && [66, 72].includes(report.modelCode)
          ? `SVN-ULEV-${String.fromCharCode(report.modelCode)}${shippingDestinationCode(report.destinationCode)}-${String(report.hardwareRevision).padStart(2, '0')}`
          : `型式不明 (製品 ${report.productCode} / モデル ${report.modelCode})` },
        { label: 'S/N', value: report.serialNumber ?? '未登録' },
        ...(manualCheck ? [{ label: '個体照合', value: 'Web版では本体のS/Nを取得できません。本体または箱のS/Nと照合してください。' }] : []),
        ...(match === 'same' ? [{ label: '個体照合', value: '接続中の本体とS/N一致' }] : []),
        { label: '出荷登録日時', value: report.registeredAt ?? '未登録' },
      ]} />}
    </SectionCard>
    {report && identityConfirmed && report.productCode === 4 &&
      state.status === 'ready' && report.recordStatus === 0 && <ReportCopy key={report.serialNumber} report={report} />}
    {report && <>
      <SectionCard title="初期較正">
        <p className="ble-settings-note">風速の基準値は、ピトー管で校正した風洞ノズルの差圧から換算した値です。風速の実測値は、較正後にリファレンスモードで測った平均値です。音仮温度の基準値は、風洞の気温・湿度・気圧から理論的な音速を求め、温度に換算した値です。</p>
        <p className="ble-settings-note">風向誤差RMS（二乗平均平方根）は、各風向における基準風向と実測風向のずれを総合的に評価した値です。0°に近いほど風向の測定精度が高いことを示します。</p>
        <div className="shipping-report-table-scroll" tabIndex={0} aria-label="初期較正結果">
          <table><thead><tr><th>項目</th><th>基準</th><th>実測</th><th>許容範囲</th><th>工場判定</th></tr></thead>
            <tbody>{report.initialTests.map((test, index) => <tr key={index}>
              <th scope="row">{['較正後の平均風速 [m/s]', '音仮温度 [°C]', '風向誤差RMS [°]'][index]}</th>
              <td>{formatShippingNumber(test.reference)}</td><td>{formatShippingNumber(test.measured)}</td>
              <td>{index === 0 ? '製品仕様 ' : '検査基準 '}{index === 2 ? '≤' : '±'}{formatShippingNumber(test.tolerance)}</td>
              <td data-factory-result={report.recordStatus === 2 ? undefined : test.factoryResult}>
                {report.recordStatus === 2 ? '判定不可（記録不整合）' : shippingFactoryResultLabel(test.factoryResult)}
              </td>
            </tr>)}</tbody></table>
        </div>
      </SectionCard>
      <SectionCard title="風速検査">
        {identityConfirmed && outside > 0 && <p className="ble-settings-message danger">
          公表製品仕様の範囲外 {outside}点
        </p>}
        {identityConfirmed && state.status === 'ready' && report.recordStatus === 0 && allInside &&
          <strong>9点すべて公表製品仕様の範囲内</strong>}
        <p className="ble-settings-note">本体が測った平均風速を基準風速と比べています。誤差がプラスなら基準より高く、マイナスなら低く測定したことを示します。</p>
        {!known && <p role="note">この型式の公表製品仕様を特定できないため、数値のみ表示し適合判定は行いません。</p>}
        <ShippingReportChart report={report} themeIndex={themeIndex} />
        <div className="shipping-report-table-scroll" tabIndex={0} aria-label="風速検査結果の数値表">
          <table><thead><tr><th>検査点</th><th>基準 [m/s]</th><th>ULSA [m/s]</th><th>誤差 [m/s]</th><th>製品仕様との比較</th></tr></thead>
            <tbody>{report.points.map((point, index) => {
              const assessment = assessments[index];
              return <tr key={index} data-assessment={assessment}>
                <th scope="row">{shippingReportPointLabel(point)}</th>
                <td>{formatShippingNumber(point.reference)}</td><td>{formatShippingNumber(point.measured)}</td>
                <td>{formatShippingNumber(point.reference === null || point.measured === null ? null : point.measured - point.reference)}</td>
                <td>{report.recordStatus === 2 ? '判定不可（記録不整合）' : SHIPPING_REPORT_ASSESSMENT_LABELS[assessment]}</td>
              </tr>;
            })}</tbody></table>
        </div>
        <p className="ble-settings-note">出荷時の風洞校正の結果です。現在の値の精度や任意の風洞環境における精度を保証するものではありません。</p>
        {report.recordStatus !== 2 && report.points.map((point, index) => point.factoryResult === 2 &&
          <p className="ble-settings-message danger" data-factory-result={point.factoryResult} key={index}>{shippingReportPointLabel(point)}：工場判定 不合格</p>)}
        <AdvancedDetails key={report.crc32} title="風洞検査の設備">
          <InfoGrid rows={[
            { label: '風洞', value: report.equipmentId === 1 ? 'High Speed Wind Tunnel - SVN-WT50' : '不明' },
            { label: '差圧計', value: report.equipmentId === 1 ? '横河電機株式会社 MT210' : '不明' },
            { label: 'ピトー管', value: report.equipmentId === 1 ? 'L-type Pitot-static tube' : '不明' },
            { label: '基準設備の校正', value: report.equipmentId === 1 ? 'JQA（一般財団法人日本品質保証機構）' : '不明' },
          ]} />
          <p className="ble-settings-note">設備情報は共通の参考情報です。個別の校正証明や有効期限は含みません。</p>
        </AdvancedDetails>
      </SectionCard>
    </>}
    <DirectionalSensitivityReferencePanel themeIndex={themeIndex} />
  </section>;
};
