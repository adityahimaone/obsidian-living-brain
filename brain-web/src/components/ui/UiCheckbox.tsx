import * as React from 'react';
import {
  Checkbox as SdkCheckbox,
  CheckboxIndicator as SdkCheckboxIndicator,
  type CheckedState,
} from '@ui-sdk/react/checkbox';
import { mergeClassName } from '@/lib/utils';

export type { CheckedState };

export interface UiCheckboxProps
  extends Omit<React.ComponentProps<typeof SdkCheckbox>, 'checked' | 'onCheckedChange'> {
  checked?: CheckedState;
  indeterminate?: boolean;
  onCheckedChange?: (checked: CheckedState, shiftKey: boolean) => void;
}

export function UiCheckbox({
  checked = false,
  indeterminate = false,
  onCheckedChange,
  onClick,
  className,
  ...props
}: UiCheckboxProps) {
  const resolvedChecked: CheckedState = indeterminate ? 'indeterminate' : checked;
  const shiftRef = React.useRef(false);

  return (
    <SdkCheckbox
      checked={resolvedChecked}
      className={mergeClassName('ui-checkbox', className)}
      onPointerDown={(e) => {
        shiftRef.current = e.shiftKey;
      }}
      onClick={(e) => {
        shiftRef.current = e.shiftKey;
        onClick?.(e);
      }}
      onCheckedChange={(next, details) => {
        const eventShift =
          Boolean((details.event as MouseEvent | KeyboardEvent | undefined)?.shiftKey) ||
          shiftRef.current;
        shiftRef.current = false;
        onCheckedChange?.(next, eventShift);
      }}
      {...props}
    >
      <SdkCheckboxIndicator className="ui-checkbox-indicator" keepMounted>
        {resolvedChecked === 'indeterminate' ? (
          <svg
            width="10"
            height="10"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            aria-hidden="true"
            className="ui-checkbox-svg is-indeterminate"
          >
            <path d="M2.5 6h7" />
          </svg>
        ) : (
          <svg
            width="10"
            height="10"
            viewBox="0 0 12 12"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.1"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
            className="ui-checkbox-svg is-check"
          >
            <path d="M2.2 6.3 4.8 8.9 9.8 3.2" />
          </svg>
        )}
      </SdkCheckboxIndicator>
    </SdkCheckbox>
  );
}
