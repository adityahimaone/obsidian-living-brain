import type * as React from 'react';
import {
  Tabs as SdkTabs,
  TabsIndicator as SdkTabsIndicator,
  TabsList as SdkTabsList,
  TabsPanel as SdkTabsPanel,
  TabsTab as SdkTabsTab,
} from '@ui-sdk/react/tabs';
import { cn, mergeClassName } from '@/lib/utils';

export function UiTabs({
  className,
  ...props
}: React.ComponentProps<typeof SdkTabs>) {
  return <SdkTabs className={mergeClassName('ui-tabs', className)} {...props} />;
}

export function UiTabsList({
  compact = false,
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkTabsList>, 'children'> & {
  compact?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <SdkTabsList
      className={mergeClassName(cn('ui-tabs-list', compact && 'ui-tabs-list-compact'), className)}
      {...props}
    >
      {children}
      <SdkTabsIndicator className="ui-tabs-indicator" />
    </SdkTabsList>
  );
}

export function UiTabsTab({
  className,
  ...props
}: React.ComponentProps<typeof SdkTabsTab>) {
  return <SdkTabsTab className={mergeClassName('ui-tabs-tab', className)} {...props} />;
}

export function UiTabsPanel({
  className,
  ...props
}: React.ComponentProps<typeof SdkTabsPanel>) {
  return <SdkTabsPanel className={mergeClassName('ui-tabs-panel', className)} {...props} />;
}
