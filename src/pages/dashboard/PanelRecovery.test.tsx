import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { storeBrowserLogIntervalPreference, storeLogRecordingModePreference } from '../../hooks/logging/logRecordingPreferences';
import { PreferenceNotice } from './PreferenceNotice';
import { recoverablePanel } from './PanelRecovery';
import { storeWindSpeedUnitPreference } from '../../utils/windSpeedConverter';

it('retries a failed panel without replacing the dashboard', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValue({ default: () => <div>loaded</div> });
  const Panel = recoverablePanel('設定', load);
  const close = vi.fn();
  render(<><input aria-label="dashboard" /><Panel active close={close}>{View => <View />}</Panel></>);
  const input = screen.getByLabelText('dashboard');
  fireEvent.click(await screen.findByText('再試行'));
  expect(await screen.findByText('loaded')).toBeInTheDocument();
  expect(screen.getByLabelText('dashboard')).toBe(input);
  expect(load).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
});

it('allows closing a stalled connection panel', async () => {
  const Panel = recoverablePanel('接続画面', () => new Promise<never>(() => {}));
  const close = vi.fn();
  render(<Panel active close={close}>{View => <View />}</Panel>);
  expect(screen.queryByText('閉じる')).toBeNull();
  fireEvent.click(await screen.findByText('閉じる', {}, { timeout: 2500 }));
  expect(close).toHaveBeenCalledOnce();
});

it('notifies once on write denial and clears on success', async () => {
  render(<PreferenceNotice />);
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  try {
    await act(async () => {
      storeWindSpeedUnitPreference('km/h');
      storeWindSpeedUnitPreference('cm/s');
    });
    expect(screen.getAllByText(/設定を保存できません/)).toHaveLength(1);
  } finally {
    storage.mockRestore();
  }
  await act(async () => storeWindSpeedUnitPreference('m/s'));
  expect(screen.queryByText(/設定を保存できません/)).toBeNull();
});

it('reports failed log preferences until both settings can be saved', async () => {
  render(<PreferenceNotice />);
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
  try {
    await act(async () => {
      storeLogRecordingModePreference('dual');
      expect(storeBrowserLogIntervalPreference(10000)).toBe(false);
    });
    expect(screen.getAllByText(/設定を保存できません/)).toHaveLength(1);
  } finally {
    storage.mockRestore();
  }
  await act(async () => storeLogRecordingModePreference('dual'));
  expect(screen.getByText(/設定を保存できません/)).toBeInTheDocument();
  await act(async () => { expect(storeBrowserLogIntervalPreference(10000)).toBe(true); });
  expect(screen.queryByText(/設定を保存できません/)).toBeNull();
});
