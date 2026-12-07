import type * as React from 'react';
import {
  Menu as SdkMenu,
  MenuContent as SdkMenuContent,
  MenuGroup as SdkMenuGroup,
  MenuGroupLabel as SdkMenuGroupLabel,
  MenuItem as SdkMenuItem,
  MenuItemIcon as SdkMenuItemIcon,
  MenuItemIndicator as SdkMenuItemIndicator,
  MenuSeparator as SdkMenuSeparator,
  MenuShortcut as SdkMenuShortcut,
  MenuTrigger as SdkMenuTrigger,
} from '@ui-sdk/react/menu';
import { cn, mergeClassName } from '@/lib/utils';

export const UiMenu = SdkMenu;
export const UiMenuGroup = SdkMenuGroup;
export const UiMenuItemIndicator = SdkMenuItemIndicator;

export function UiMenuTrigger({
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuTrigger>) {
  return (
    <SdkMenuTrigger
      className={mergeClassName('ui-menu-trigger', className)}
      {...props}
    />
  );
}

export function UiMenuContent({
  className,
  sideOffset = 6,
  collisionPadding = 12,
  ...props
}: React.ComponentProps<typeof SdkMenuContent>) {
  return (
    <SdkMenuContent
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={mergeClassName('ui-menu-content', className)}
      {...props}
    />
  );
}

export function UiMenuItem({
  destructive = false,
  active = false,
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuItem> & { active?: boolean }) {
  return (
    <SdkMenuItem
      destructive={destructive}
      data-active={active ? '' : undefined}
      className={mergeClassName(
        cn('ui-menu-item', destructive && 'is-danger', active && 'is-active'),
        className,
      )}
      {...props}
    />
  );
}

export function UiMenuItemIcon({
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuItemIcon>) {
  return (
    <SdkMenuItemIcon
      className={mergeClassName('ui-menu-item-icon', className)}
      {...props}
    />
  );
}

export function UiMenuGroupLabel({
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuGroupLabel>) {
  return (
    <SdkMenuGroupLabel
      className={mergeClassName('ui-menu-group-label', className)}
      {...props}
    />
  );
}

export function UiMenuSeparator({
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuSeparator>) {
  return (
    <SdkMenuSeparator
      className={mergeClassName('ui-menu-separator', className)}
      {...props}
    />
  );
}

export function UiMenuShortcut({
  className,
  ...props
}: React.ComponentProps<typeof SdkMenuShortcut>) {
  return (
    <SdkMenuShortcut
      className={mergeClassName('ui-menu-shortcut', className)}
      {...props}
    />
  );
}
