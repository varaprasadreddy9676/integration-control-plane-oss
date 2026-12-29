import { useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { Text } from '@astryxdesign/core/Text';
import './pagination.css';

export const DEFAULT_PAGE_SIZE = 10;
const DEFAULT_SIZE_OPTIONS = [10, 20, 50, 100];
/** Longer lists offer a page-size menu unless the caller decides. */
const SIZE_MENU_THRESHOLD = 50;

export interface PaginationProps {
  current?: number;
  pageSize?: number;
  total?: number;
  size?: 'small' | 'default';
  showSizeChanger?: boolean;
  pageSizeOptions?: (string | number)[];
  showQuickJumper?: boolean;
  showTotal?: (total: number, range: [number, number]) => ReactNode;
  onChange?: (page: number, pageSize: number) => void;
  onShowSizeChange?: (current: number, pageSize: number) => void;
}

const sizeOptions = (options: (string | number)[], pageSize: number) =>
  [...new Set([...options.map(Number), pageSize])]
    .sort((a, b) => a - b)
    .map((size) => ({ value: String(size), label: `${size} per page` }));

function PageJumper({ lastPage, onJump }: { lastPage: number; onJump: (page: number) => void }) {
  const [text, setText] = useState('');
  const jump = () => {
    const page = Math.round(Number(text));
    setText('');
    if (text.trim() && Number.isFinite(page)) onJump(Math.min(Math.max(page, 1), lastPage));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter') return;
    // The table may sit inside a form.
    event.preventDefault();
    jump();
  };
  return (
    <label className="ui-pagination-jumper">
      Go to page
      <input
        inputMode="numeric"
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={onKeyDown}
        onBlur={jump}
      />
    </label>
  );
}

/** The line under a table, reading like ListPager: where you are on the left, page controls on the right. The caller owns `current` and `pageSize`. */
export function Pagination({
  current = 1,
  pageSize = DEFAULT_PAGE_SIZE,
  total = 0,
  size = 'default',
  showSizeChanger = total > SIZE_MENU_THRESHOLD,
  pageSizeOptions = DEFAULT_SIZE_OPTIONS,
  showQuickJumper,
  showTotal,
  onChange,
  onShowSizeChange,
}: PaginationProps) {
  const lastPage = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(current, 1), lastPage);
  const controlSize = size === 'small' ? 'sm' : 'md';

  const goTo = (next: number) => {
    if (next !== page) onChange?.(next, pageSize);
  };
  const changeSize = (value: string) => {
    const nextSize = Number(value);
    if (nextSize === pageSize) return;
    onShowSizeChange?.(page, nextSize);
    onChange?.(Math.min(page, Math.max(1, Math.ceil(total / nextSize))), nextSize);
  };

  return (
    <div className="ui-pagination">
      <Text color="secondary" className="ui-pagination-position">
        <span>{`Page ${page} of ${lastPage}`}</span>
        {showTotal && (
          <>
            {' · '}
            <span>{showTotal(total, [total === 0 ? 0 : (page - 1) * pageSize + 1, Math.min(page * pageSize, total)])}</span>
          </>
        )}
      </Text>
      {showSizeChanger && (
        <Selector
          label="Rows per page"
          isLabelHidden
          width="8rem"
          size={controlSize}
          options={sizeOptions(pageSizeOptions, pageSize)}
          value={String(pageSize)}
          onChange={changeSize}
        />
      )}
      {showQuickJumper && <PageJumper lastPage={lastPage} onJump={goTo} />}
      <Button label="Previous" variant="secondary" size={controlSize} isDisabled={page <= 1} onClick={() => goTo(page - 1)} />
      <Button label="Next" variant="secondary" size={controlSize} isDisabled={page >= lastPage} onClick={() => goTo(page + 1)} />
    </div>
  );
}
