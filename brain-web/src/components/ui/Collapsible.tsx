import type * as React from 'react';
import {
  Collapsible as SdkCollapsible,
  CollapsiblePanel as SdkCollapsiblePanel,
  CollapsibleTrigger as SdkCollapsibleTrigger,
} from '@ui-sdk/react/collapsible';
import { mergeClassName } from '@/lib/utils';

export function UiCollapsible({
  className,
  ...props
}: React.ComponentProps<typeof SdkCollapsible>) {
  return <SdkCollapsible className={mergeClassName('ui-collapsible', className)} {...props} />;
}

export function UiCollapsibleTrigger({
  className,
  ...props
}: React.ComponentProps<typeof SdkCollapsibleTrigger>) {
  return (
    <SdkCollapsibleTrigger
      className={mergeClassName('ui-collapsible-trigger', className)}
      {...props}
    />
  );
}

export function UiCollapsiblePanel({
  className,
  ...props
}: React.ComponentProps<typeof SdkCollapsiblePanel>) {
  return (
    <SdkCollapsiblePanel className={mergeClassName('ui-collapsible-panel', className)} {...props} />
  );
}
