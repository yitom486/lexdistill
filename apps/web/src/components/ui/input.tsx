// beui.dev/components/motion/input

// CLI component adapted to the desktop theme. Keep the controlled label and field without motion or icons.
import { forwardRef, useId, type InputHTMLAttributes } from 'react';
import { cn } from '../../lib/utils.js';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'defaultValue' | 'onChange'> {
  label: string;
  value: string;
  onChange: (value: string) => void;
}

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label, value, onChange, className, disabled, id: idProp, type, ...rest
  },
  ref,
) {
  const reactId = useId();
  const id = idProp ?? reactId;
  return (
    <div className={cn('flex flex-col gap-1.5', className)}>
      <label htmlFor={id} className="text-xs font-medium text-ink-muted">{label}</label>
      <input
        ref={ref}
        id={id}
        type={type}
        value={value}
        disabled={disabled}
        {...rest}
        onChange={(e) => onChange(e.target.value)}
        className="h-10 w-full rounded-xl border border-line bg-surface px-3 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-focus-ring disabled:opacity-50"
      />
    </div>
  );
});
