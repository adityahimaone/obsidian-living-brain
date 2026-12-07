import * as React from 'react';
import {
  Select as SdkSelect,
  SelectContent as SdkSelectContent,
  SelectGroup as SdkSelectGroup,
  SelectGroupLabel as SdkSelectGroupLabel,
  SelectItem as SdkSelectItem,
  SelectItemIndicator as SdkSelectItemIndicator,
  SelectItemText as SdkSelectItemText,
  SelectSeparator as SdkSelectSeparator,
  SelectTrigger as SdkSelectTrigger,
  SelectValue as SdkSelectValue,
} from '@ui-sdk/react/select';
import { cn, mergeClassName } from '@/lib/utils';
import { IconCheck, IconChevronDown } from '@/components/Icons';

export const UiSelectRoot = SdkSelect;
export const UiSelectGroup = SdkSelectGroup;
export const UiSelectGroupLabel = SdkSelectGroupLabel;
export const UiSelectSeparator = SdkSelectSeparator;

export function UiSelectTrigger({
  size = 'md',
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectTrigger>, 'children'> & {
  size?: 'sm' | 'md';
  children?: React.ReactNode;
}) {
  return (
    <SdkSelectTrigger
      className={mergeClassName(
        cn('ui-select-trigger', size === 'sm' && 'ui-select-trigger-sm'),
        className,
      )}
      {...props}
    >
      {children}
      <IconChevronDown size={12} className="ui-select-chevron" />
    </SdkSelectTrigger>
  );
}

export function UiSelectValue({
  className,
  ...props
}: React.ComponentProps<typeof SdkSelectValue>) {
  return (
    <SdkSelectValue
      className={mergeClassName('ui-select-value', className)}
      {...props}
    />
  );
}

export function UiSelectContent({
  className,
  sideOffset = 6,
  collisionPadding = 10,
  alignItemWithTrigger = false,
  ...props
}: React.ComponentProps<typeof SdkSelectContent>) {
  return (
    <SdkSelectContent
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      alignItemWithTrigger={alignItemWithTrigger}
      className={mergeClassName('ui-select-content', className)}
      {...props}
    />
  );
}

export function UiSelectItem<T = string>({
  className,
  children,
  ...props
}: Omit<React.ComponentProps<typeof SdkSelectItem<T>>, 'children'> & {
  children?: React.ReactNode;
}) {
  return (
    <SdkSelectItem<T>
      className={mergeClassName('ui-select-item', className)}
      {...props}
    >
      <SdkSelectItemIndicator className="ui-select-indicator">
        <IconCheck size={12} />
      </SdkSelectItemIndicator>
      <SdkSelectItemText className="ui-select-item-text">{children}</SdkSelectItemText>
    </SdkSelectItem>
  );
}

export interface UiSelectOption<T extends string = string> {
  value: T;
  label: string;
  disabled?: boolean;
}

export interface UiSelectProps<T extends string = string> {
  value: T;
  onValueChange: (value: T) => void;
  options: ReadonlyArray<UiSelectOption<T>>;
  placeholder?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  contentClassName?: string;
  align?: 'start' | 'center' | 'end';
  side?: 'top' | 'bottom' | 'left' | 'right';
  'aria-label'?: string;
  id?: string;
  name?: string;
  'data-testid'?: string;
}

export function UiSelect<T extends string = string>({
  value,
  onValueChange,
  options,
  placeholder = 'Select…',
  disabled = false,
  size = 'md',
  className,
  contentClassName,
  align = 'start',
  side = 'bottom',
  'aria-label': ariaLabel,
  id,
  name,
  'data-testid': dataTestId,
}: UiSelectProps<T>) {
  const selectedOption = options.find((opt) => opt.value === value);

  return (
    <SdkSelect<T, false>
      value={value}
      disabled={disabled}
      name={name}
      onValueChange={(next) => {
        if (next != null) {
          onValueChange(next);
        }
      }}
    >
      <UiSelectTrigger
        id={id}
        size={size}
        disabled={disabled}
        className={className}
        aria-label={ariaLabel}
        data-testid={dataTestId}
      >
        <UiSelectValue placeholder={placeholder}>
          {selectedOption ? selectedOption.label : placeholder}
        </UiSelectValue>
      </UiSelectTrigger>
      <UiSelectContent align={align} side={side} className={contentClassName}>
        {options.map((opt) => (
          <UiSelectItem<T>
            key={opt.value}
            value={opt.value}
            label={opt.label}
            disabled={opt.disabled}
          >
            {opt.label}
          </UiSelectItem>
        ))}
      </UiSelectContent>
    </SdkSelect>
  );
}
