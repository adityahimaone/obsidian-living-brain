import type * as React from 'react';
import { Switch as SdkSwitch, SwitchThumb as SdkSwitchThumb } from '@ui-sdk/react/switch';
import { mergeClassName } from '@/lib/utils';

export interface UiSwitchProps
  extends Omit<React.ComponentProps<typeof SdkSwitch>, 'onCheckedChange'> {
  onCheckedChange?: (checked: boolean) => void;
}

export function UiSwitch({
  checked = false,
  onCheckedChange,
  className,
  ...props
}: UiSwitchProps) {
  return (
    <SdkSwitch
      checked={checked}
      onCheckedChange={(next) => onCheckedChange?.(Boolean(next))}
      className={mergeClassName('ui-switch', className)}
      {...props}
    >
      <SdkSwitchThumb className="ui-switch-thumb" />
    </SdkSwitch>
  );
}
