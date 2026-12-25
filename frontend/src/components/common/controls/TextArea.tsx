import { type Ref, type TextareaHTMLAttributes, useCallback, useLayoutEffect, useRef } from 'react';
import { type ControlSize, type ControlStatus, cx, useFieldStatus } from './fieldShared';
import './input.css';

export interface TextAreaProps extends Omit<TextareaHTMLAttributes<HTMLTextAreaElement>, 'value'> {
  value?: string | number | readonly string[] | null;
  /** Grow with the text between these row counts. */
  autoSize?: boolean | { minRows?: number; maxRows?: number };
  /** Accepted for parity with the other fields; a text area's height comes from its rows. */
  size?: ControlSize;
  status?: ControlStatus;
  ref?: Ref<HTMLTextAreaElement>;
}

const fitToContent = (area: HTMLTextAreaElement, minRows: number, maxRows: number) => {
  const css = getComputedStyle(area);
  const line = Number.parseFloat(css.lineHeight);
  // Hidden (or not laid out yet): keep the `rows` height until it is shown.
  if (!line || !area.offsetWidth) return;
  const padding = Number.parseFloat(css.paddingTop) + Number.parseFloat(css.paddingBottom);
  const border = area.offsetHeight - area.clientHeight;
  area.style.height = 'auto';
  const content = area.scrollHeight - padding;
  const height = Math.min(Math.max(content, minRows * line), maxRows * line);
  area.style.height = `${height + padding + border}px`;
  area.style.overflowY = content > maxRows * line + 1 ? 'auto' : 'hidden';
};

export const TextArea = (props: TextAreaProps) => {
  const { value, autoSize, size: _size, status, className, rows, ref, ...rest } = props;
  const fieldStatus = useFieldStatus(status);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);
  const setRef = useCallback(
    (node: HTMLTextAreaElement | null) => {
      areaRef.current = node;
      if (typeof ref === 'function') ref(node);
      else if (ref) ref.current = node;
    },
    [ref]
  );
  const limits = typeof autoSize === 'object' ? autoSize : {};
  const minRows = limits.minRows ?? 1;
  const maxRows = limits.maxRows ?? Number.MAX_SAFE_INTEGER;
  const grows = Boolean(autoSize);

  // `value` is listed because new text changes the height.
  useLayoutEffect(() => {
    if (grows && areaRef.current) fitToContent(areaRef.current, minRows, maxRows);
  }, [grows, minRows, maxRows, value]);

  // A width change rewraps the text; it also covers a tab or drawer that was hidden at first.
  useLayoutEffect(() => {
    const area = areaRef.current;
    if (!grows || !area || typeof ResizeObserver === 'undefined') return;
    let width = area.offsetWidth;
    const observer = new ResizeObserver(() => {
      if (area.offsetWidth === width) return;
      width = area.offsetWidth;
      fitToContent(area, minRows, maxRows);
    });
    observer.observe(area);
    return () => observer.disconnect();
  }, [grows, minRows, maxRows]);

  return (
    <textarea
      aria-invalid={fieldStatus === 'error' || undefined}
      {...rest}
      ref={setRef}
      rows={grows ? minRows : rows}
      className={cx('ui-textarea', fieldStatus === 'error' && 'ui-textarea--error', className)}
      {...('value' in props ? { value: String(value ?? '') } : {})}
    />
  );
};
