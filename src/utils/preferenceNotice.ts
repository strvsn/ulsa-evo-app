export const preferenceEvent = 'evo:preference-write';
export function reportPreferenceWrite(key: string, saved: boolean) {
  // Preference setters may run inside a React state update.
  queueMicrotask(() => window.dispatchEvent(new CustomEvent(preferenceEvent, { detail: { key, saved } })));
}
