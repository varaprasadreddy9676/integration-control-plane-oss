import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Descriptions } from './Descriptions';

const onScreen = (width: number) =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (query) =>
      ({
        matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1]),
        media: query,
        addEventListener: () => undefined,
        removeEventListener: () => undefined,
      }) as unknown as MediaQueryList
  );

const spans = () =>
  Array.from(document.querySelectorAll('tr')).map((row) => Array.from(row.cells).map((cell) => cell.colSpan));

describe('Descriptions', () => {
  afterEach(() => vi.restoreAllMocks());

  it('skips empty children and lets the last item of a row fill it', () => {
    render(
      <Descriptions column={2} size="small">
        <Descriptions.Item label="Protocol">HL7</Descriptions.Item>
        {null}
        {false}
        <Descriptions.Item label="Started">Today</Descriptions.Item>
        <Descriptions.Item label="Target">A long address</Descriptions.Item>
      </Descriptions>
    );
    expect(spans()).toEqual([[1, 1], [2]]);
    expect(screen.getByText('A long address')).toBeInTheDocument();
  });

  it('shortens a span that does not fit in what is left of the row', () => {
    render(
      <Descriptions column={2}>
        <Descriptions.Item label="Method">POST</Descriptions.Item>
        <Descriptions.Item label="Policy" span={2}>Any</Descriptions.Item>
        <Descriptions.Item label="Routing" span={2}>None</Descriptions.Item>
      </Descriptions>
    );
    expect(spans()).toEqual([[1, 1], [2]]);
  });

  it.each([
    [375, [[1], [1], [1]]],
    [600, [[1, 1], [2]]],
    [1300, [[1, 1, 1]]],
  ])('uses the column count of a %ipx screen', (width, expected) => {
    onScreen(width);
    render(
      <Descriptions column={{ xs: 1, sm: 2, md: 3, lg: 3, xl: 3, xxl: 3 }}>
        <Descriptions.Item label="A">1</Descriptions.Item>
        <Descriptions.Item label="B">2</Descriptions.Item>
        <Descriptions.Item label="C">3</Descriptions.Item>
      </Descriptions>
    );
    expect(spans()).toEqual(expected);
  });

  it('applies label styles and can leave out the colon', () => {
    render(
      <Descriptions column={1} colon={false} styles={{ label: { width: 150 } }}>
        <Descriptions.Item label="Client IP">10.0.0.1</Descriptions.Item>
      </Descriptions>
    );
    expect(screen.getByText('Client IP')).toHaveStyle({ width: '150px' });
    expect(screen.getByText('Client IP')).not.toHaveClass('ui-descriptions-item-label--colon');
  });
});
