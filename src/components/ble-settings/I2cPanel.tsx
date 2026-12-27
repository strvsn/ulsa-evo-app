import { Numeric } from '../controls/FlipInput';
import { IonIcon, IonInput, IonList, IonSelect, IonSelectOption, } from '@ionic/react';
import { refreshCircle, save, settings } from 'ionicons/icons';
import { I2C_CONFIG_FLAG_DIRTY } from '../../services/ble';
import type { I2cConfigStatus, I2cConfigWriteRequest } from '../../types/ble';
import { getI2cResultLabel, getI2cBootFaultMessage, parseI2cAddressInput, } from './formatters';
import { InfoGrid, SectionCard, StatusItem, StatusSummary } from './primitives';
import { getControlOperationalState, IonicControlButton } from '../controls';
const SHOW_I2C_ADDRESS_EDITOR = false;
type I2cPanelProps = {
    status: I2cConfigStatus | null;
    busy: boolean;
    writable: boolean;
    draftNodeId: string;
    draftAvgCycle: number;
    draftWindMode: number;
    draftI2cAddress: string;
    onDraftNodeIdChange: (value: string) => void;
    onDraftAvgCycleChange: (value: number) => void;
    onDraftWindModeChange: (value: number) => void;
    onDraftI2cAddressChange: (value: string) => void;
    onSetAndSave: (request: I2cConfigWriteRequest) => void;
    onWrite: (request: I2cConfigWriteRequest) => void;
    onRestoreDefaultsClick: () => void;
};
const submitNumberConfig = (onWrite: (request: I2cConfigWriteRequest) => void, op: I2cConfigWriteRequest['op'], value: number | null) => {
    if (value === null || Number.isNaN(value))
        return;
    onWrite({ op, value });
};
export const I2cPanel = ({ status, busy, writable, draftNodeId, draftAvgCycle, draftWindMode, draftI2cAddress, onDraftNodeIdChange, onDraftAvgCycleChange, onDraftWindModeChange, onDraftI2cAddressChange, onSetAndSave, onWrite, onRestoreDefaultsClick, }: I2cPanelProps) => {
    const nodeId = /^\d+$/.test(draftNodeId) && Number(draftNodeId) <= 255 ? Number(draftNodeId) : null;
    const bootFaultMessage = status ? getI2cBootFaultMessage(status.remoteRegisterVersion, status.remoteLastError) : null;
    const supportMessage = bootFaultMessage ?? (!status ? '本体に接続して、設定を読み込んでください。'
        : !status.detected ? '本体の計測部と通信できません。電源を入れ直してから再接続してください。'
            : !status.configWriteSupported ? 'このファームウェアでは設定を変更できません。本体の更新をご確認ください。' : null);
    const writeOperationalState = getControlOperationalState({
        busy,
        disabled: !writable || bootFaultMessage !== null,
        disabledReason: 'BLE未接続またはI2C設定の書き込みに未対応です',
    });
    return (<SectionCard title={'計測設定'} icon={settings}>
      {supportMessage && (<p className={bootFaultMessage || (status && !status.detected) ? 'ble-settings-message danger'
                : status && !status.configWriteSupported ? 'ble-settings-message warning' : 'i2c-config-support-message'} role={bootFaultMessage ? 'alert' : undefined}>{supportMessage}</p>)}
      {status ? (<>
          <StatusSummary>
            <StatusItem tone={bootFaultMessage || !status.detected ? 'critical' : 'neutral'}>
              {bootFaultMessage ? '計測部起動異常' : status.detected ? '本体と接続済み' : '本体の接続を確認'}
            </StatusItem>
            <StatusItem tone={!bootFaultMessage && status.configWriteSupported ? 'neutral' : 'attention'}>
              {!bootFaultMessage && status.configWriteSupported ? '設定可' : '設定不可'}
            </StatusItem>
            {status.rebootRequired && <StatusItem tone="attention">再起動待ち</StatusItem>}
            {(status.configFlags & I2C_CONFIG_FLAG_DIRTY) !== 0 && <StatusItem tone="attention">未保存</StatusItem>}
          </StatusSummary>
          <InfoGrid rows={[
                { label: '状態', value: getI2cResultLabel(status) }
            ]}/>
          {false}
          <IonList lines="full" className="i2c-config-list">
            <div className="i2c-config-row">
              <label className="i2c-config-control">
                <span>本体の識別番号（Node ID）</span>
                <Numeric label="本体の識別番号（Node ID）" value={draftNodeId} change={onDraftNodeIdChange} min={0} max={255} step={1}>
                  <IonInput aria-label="本体の識別番号（Node ID）" data-testid="i2c-node-id-input" type="text" inputmode="numeric" aria-invalid={nodeId === null} aria-describedby="node-id-help" value={draftNodeId} onIonInput={(event) => onDraftNodeIdChange(String(event.detail.value ?? ''))}/>
                </Numeric>
              </label>
              <IonicControlButton controlSize="M44" fill="solid" className="i2c-config-apply device-setting-save" operationalState={writeOperationalState} data-testid="i2c-node-id-set" disabled={nodeId === null} onClick={() => submitNumberConfig(onSetAndSave, 'setNodeId', nodeId)}>
                <IonIcon icon={save} slot="start"/>
                保存
              </IonicControlButton>
            </div>
            <p id="node-id-help" className="i2c-node-id-help" aria-live="polite">
              {nodeId === null ? '0〜255の整数を入力してください。' : '0〜255の番号で本体を区別します。保存するとすぐ反映されます。'}
            </p>
            <div className="i2c-config-row">
              <label className="i2c-config-control">
                <span>平均回数</span>
                <IonSelect aria-label="平均回数" interface="popover" value={draftAvgCycle} onIonChange={(event) => onDraftAvgCycleChange(Number(event.detail.value))}>
                  {[1, 4, 8, 16, 32, 64].map((value) => (<IonSelectOption key={value} value={value}>{value === 1 ? '1（平均化なし）' : value}</IonSelectOption>))}
                </IonSelect>
              </label>
              <IonicControlButton controlSize="M44" fill="solid" className="i2c-config-apply device-setting-save" operationalState={writeOperationalState} onClick={() => submitNumberConfig(onSetAndSave, 'setAvgCycle', draftAvgCycle)}>
                <IonIcon icon={save} slot="start"/>
                保存
              </IonicControlButton>
            </div>
            <p className="i2c-node-id-help">回数を増やすと風速の表示は安定しますが、変化の反映が遅くなります。</p>
            <div className="i2c-config-row">
              <label className="i2c-config-control">
                <span>取付方向</span>
                <IonSelect aria-label="取付方向" interface="popover" value={draftWindMode} onIonChange={(event) => onDraftWindModeChange(Number(event.detail.value))}>
                  <IonSelectOption value={0}>通常</IonSelectOption>
                  <IonSelectOption value={1}>上下反転</IonSelectOption>
                </IonSelect>
              </label>
              <IonicControlButton controlSize="M44" fill="solid" className="i2c-config-apply device-setting-save" operationalState={writeOperationalState} onClick={() => submitNumberConfig(onSetAndSave, 'setWindDirInstallMode', draftWindMode)}>
                <IonIcon icon={save} slot="start"/>
                保存
              </IonicControlButton>
            </div>
            <p className="i2c-node-id-help">天面を下にして設置する場合は「上下反転」で風向を補正します。変更は本体の再起動後に反映されます。</p>
            {SHOW_I2C_ADDRESS_EDITOR && (<div className="i2c-config-row">
                <label className="i2c-config-control">
                  <span>I2C Address</span>
                  <IonInput aria-label="I2C Address" data-testid="i2c-address-input" value={draftI2cAddress} onIonInput={(event) => onDraftI2cAddressChange(String(event.detail.value ?? ''))}/>
                </label>
                <IonicControlButton controlSize="M44" fill="solid" className="i2c-config-apply device-setting-save" operationalState={writeOperationalState} onClick={() => submitNumberConfig(onSetAndSave, 'setI2cAddress', parseI2cAddressInput(draftI2cAddress))}>
                  <IonIcon icon={save} slot="start"/>
                  保存
                </IonicControlButton>
              </div>)}
          </IonList>

        </>) : (<p>I2C設定値は未取得です。</p>)}
      <div className="i2c-config-actions">
        <IonicControlButton fill="outline" controlSize="M44" controlVariant="destructive" tone="danger" operationalState={writeOperationalState} onClick={onRestoreDefaultsClick}>
          <IonIcon icon={refreshCircle} slot="start"/>
          デフォルトに復元
        </IonicControlButton>
        <IonicControlButton fill="clear" controlSize="C36" controlVariant="ghost" operationalState={writeOperationalState} onClick={() => onWrite({ op: 'clearError' })}>
          エラークリア
        </IonicControlButton>
      </div>
    </SectionCard>);
};
