import { type DateValue, formatDateTimeWithSeconds, formatRelative } from '../../utils/format';

/** How long ago something happened, with the exact time as a tooltip. For lists where age matters most. */
export const RelativeTime = ({ value }: { value: DateValue }) => (
  <time title={formatDateTimeWithSeconds(value)}>{formatRelative(value)}</time>
);
