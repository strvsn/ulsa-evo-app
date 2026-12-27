import { Share } from 'lucide-react';
import type { useLongPressSlideImageShare } from '../../hooks/useLongPressSlideImageShare';
import { ControlIconButton } from '../controls';

export function SlideShareAction({ imageShare, className }: { className: string; imageShare: ReturnType<typeof useLongPressSlideImageShare> }) {
  if (!imageShare.enabled) return null;
  return <ControlIconButton className={`slide-image-share-action ${className}`} aria-label="画像を共有" title="画像を共有"
    onClick={event => imageShare.shareFromButton(event.currentTarget)}>
    <Share aria-hidden="true" size={21} strokeWidth={2.1} />
  </ControlIconButton>;
}
