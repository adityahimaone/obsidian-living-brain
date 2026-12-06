import type * as React from 'react';
import {
  Popover as SdkPopover,
  PopoverClose as SdkPopoverClose,
  PopoverContent as SdkPopoverContent,
  PopoverDescription as SdkPopoverDescription,
  PopoverTitle as SdkPopoverTitle,
  PopoverTrigger as SdkPopoverTrigger,
} from '@ui-sdk/react/popover';
import { mergeClassName } from '@/lib/utils';

export const UiPopover = SdkPopover;
export const UiPopoverTrigger = SdkPopoverTrigger;
export const UiPopoverClose = SdkPopoverClose;

export function UiPopoverContent({
  className,
  sideOffset = 8,
  collisionPadding = 12,
  ...props
}: React.ComponentProps<typeof SdkPopoverContent>) {
  return (
    <SdkPopoverContent
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={mergeClassName('ui-popover-content', className)}
      {...props}
    />
  );
}

export function UiPopoverTitle({
  className,
  ...props
}: React.ComponentProps<typeof SdkPopoverTitle>) {
  return <SdkPopoverTitle className={mergeClassName('ui-popover-title', className)} {...props} />;
}

export function UiPopoverDescription({
  className,
  ...props
}: React.ComponentProps<typeof SdkPopoverDescription>) {
  return <SdkPopoverDescription className={mergeClassName('ui-popover-desc', className)} {...props} />;
}
