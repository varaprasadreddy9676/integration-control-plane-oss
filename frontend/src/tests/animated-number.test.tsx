import { describe, expect, it } from 'vitest';
import { formatFigure, parseFigure } from '../components/motion/AnimatedNumber';

describe('AnimatedNumber figures', () => {
  it('keeps the formatting the screens already use', () => {
    for (const input of ['1,284', '99.0%', '284 ms', '1,271']) {
      const figure = parseFigure(input);
      expect(figure).not.toBeNull();
      expect(formatFigure(figure!.value, figure!)).toBe(input);
    }
  });

  it('never renders a negative zero', () => {
    const figure = parseFigure('0')!;
    expect(formatFigure(-0.0001, figure)).toBe('0');
    expect(formatFigure(-0, figure)).toBe('0');
    expect(formatFigure(0.4, figure)).toBe('0');
  });

  it('does not treat text or dashes as a figure', () => {
    expect(parseFigure('—')).toBeNull();
    expect(parseFigure('')).toBeNull();
    expect(parseFigure(null)).toBeNull();
  });
});
