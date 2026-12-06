import type * as React from 'react';
import {
  Tooltip as SdkTooltip,
  TooltipContent as SdkTooltipContent,
  TooltipShortcut as SdkTooltipShortcut,
  TooltipTrigger as SdkTooltipTrigger,
} from '@ui-sdk/react/tooltip';
import { cn } from '@/lib/utils';

/**
 * Tooltip wrapper using @ui-sdk/react/tooltip.
 * Automatically skips initial delay and animation on subsequent hovers via built-in grouping + data-instant!
 */
export function UiTooltip({
  label,
  shortcut,
  side = 'bottom',
  delay = 360,
  children,
}: {
  label: string;
  shortcut?: string;
  side?: 'top' | 'right' | 'bottom' | 'left';
  delay?: number;
  children: React.ReactElement;
}) {
  return (
    <SdkTooltip delay={delay} shortcut={shortcut}>
      <SdkTooltipTrigger render={children} />
      <SdkTooltipContent side={side} sideOffset={6} className={cn('ui-tooltip-content')}>
        <span>{label}</span>
        {shortcut && <SdkTooltipShortcut className="ui-tooltip-kbd" />}
      </SdkTooltipContent>
    </SdkTooltip>
  );
}

export { SdkTooltip, SdkTooltipContent, SdkTooltipShortcut, SdkTooltipTrigger };
