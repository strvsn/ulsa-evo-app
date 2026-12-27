import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { InputMode } from './inputMode';
import { Numeric } from './FlipInput';

afterEach(cleanup);
const button = (name: string) => screen.getByRole('button', { name });
const click = (name: string) => fireEvent.click(button(name));

it('keeps the native editor upright and cancels a draft when returning upright', () => {
  const change = vi.fn();
  const ui = (flipped: boolean) => <InputMode.Provider value={{ flipped, light: true }}>
    <Numeric label="ログ周期" value="5" min={1} max={600} step={1} change={change}>
      <input aria-label="通常の入力欄" />
    </Numeric>
  </InputMode.Provider>;
  const view = render(ui(false));
  expect(screen.getByLabelText('通常の入力欄')).toBeVisible();
  view.rerender(ui(true));
  click('ログ周期'); click('0');
  expect(button('決定')).toBeDisabled();
  click('クリア'); click('6'); click('0'); click('1');
  expect(button('決定')).toBeDisabled();
  click('一文字削除'); click('0'); click('決定');
  expect(change).toHaveBeenCalledWith('600');
  click('ログ周期'); click('3');
  view.rerender(ui(false));
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(change).toHaveBeenCalledTimes(1);
});

it('validates log review precision and retains empty optional values without media access', () => {
  const change = vi.fn();
  render(<InputMode.Provider value={{flipped: true, light: false}}>
    <Numeric label="区間" name="from" min={0} max={5} step={0.001} value="0" change={change}/>
    <Numeric label="風速" optional min={0} step={0.001} value="1" change={change}/>
  </InputMode.Provider>);
  click('区間'); click('.'); click('0'); click('0'); click('1'); click('1');
  expect(button('決定')).toBeDisabled();
  click('一文字削除'); click('決定');
  expect(change).toHaveBeenCalledWith('0.001');
  click('風速'); click('クリア'); click('決定');
  expect(change).toHaveBeenCalledWith('');
  click('区間'); click('4'); click('キャンセル');
  expect(change).toHaveBeenCalledTimes(2);
});
