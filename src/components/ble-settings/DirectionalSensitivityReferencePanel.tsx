import { useId, useMemo, useState } from 'react';
import ReactECharts from 'echarts-for-react';
import referenceData from '../../data/directionalSensitivityReference.json';
import type { DirectionalSensitivityReference } from '../../types/directionalSensitivityReference';
import { SectionCard } from './primitives';
import { buildDirectionalSensitivityChartOption, directionalSensitivityAtAngle } from './directionalSensitivityChartOptions';

const reference: DirectionalSensitivityReference = referenceData;
const chartStyle = { width: '100%', height: 320 };
const chartOpts = { renderer: 'canvas' as const };
type PointerEvent = { axesInfo?: Array<{ axisDim?: string; value?: number | string }> };

export const DirectionalSensitivityReferencePanel = ({ themeIndex }: { themeIndex: number }) => {
  const [angle, setAngle] = useState<number | null>(null);
  const [keyboard, setKeyboard] = useState(false);
  const helpId = useId();
  const option = useMemo(() => buildDirectionalSensitivityChartOption(reference, themeIndex), [themeIndex]);
  const events = useMemo(() => ({ updateAxisPointer: (event: PointerEvent) => {
    const axis = event.axesInfo?.find((entry) => entry.axisDim === 'angle');
    if (axis?.value !== undefined && Number.isFinite(Number(axis.value))) {
      setAngle(directionalSensitivityAtAngle(reference, Number(axis.value)).angle);
    }
  } }), []);
  const point = directionalSensitivityAtAngle(reference, angle ?? 0);
  return <div data-testid="directional-sensitivity-reference">
    <SectionCard title="風速感度チャート">
      <p className="ble-settings-note">超音波風速センサーは、ピラー（柱部構造）や筐体形状によって特定の風向で風速の減衰が発生します。ULSA EVOでは、全方向で均一な風速測定が行えるように補正を行っています。下記のチャートおよびデータは複数台の開発サンプルから得られたデータを基に較正された参考モデルの風速感度を掲載しています（接続中の本体の検査結果や補正後の実測値ではありません）。</p>
      <figure className="shipping-report-figure directional-sensitivity-figure">
        <p data-testid="directional-sensitivity-scale">拡大表示：径方向70〜105%（5%刻み）<br />中心は70%です（0%原点ではありません）。</p>
        <div tabIndex={0} role="group" aria-label="本体基準の相対風速感度チャート" aria-describedby={helpId}
          onBlur={() => setKeyboard(false)}
          onPointerMove={() => setKeyboard(false)}
          onPointerDown={() => setKeyboard(false)}
          onKeyDown={(event) => {
            if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return;
            event.preventDefault();
            setKeyboard(true);
            setAngle((current) => event.key === 'Home' ? 0 : event.key === 'End' ? 359
              : ((current ?? 0) + (event.key === 'ArrowRight' || event.key === 'ArrowDown' ? 1 : 359)) % 360);
          }}>
          <ReactECharts option={option} onEvents={events} notMerge style={chartStyle} opts={chartOpts} />
          {keyboard && <output className="directional-keyboard-value" aria-live="polite">
            <span>{point.angle}°</span> · <span>{point.mean.toFixed(2)}%</span>
          </output>}
        </div>
        <figcaption className="directional-sensitivity-legend">
          <span>━ 参考モデルの風速感度</span>
        </figcaption>
      </figure>
      <p className="ble-settings-note" id={helpId}>グラフをタップすると数値が表示されます。矢印キーで1°ずつ選べます。</p>
    </SectionCard>
  </div>;
};
