import { Button } from '@astryxdesign/core/Button';
import { Selector } from '@astryxdesign/core/Selector';
import { Stack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';

interface ListPagerProps {
  page: number;
  lastPage: number;
  /** What the list holds, for example "12 integrations". */
  summary: string;
  pageSize: number;
  pageSizes: readonly (number | string)[];
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
}

/** The one line under a list: where you are on the left, page controls on the right. */
export function ListPager({ page, lastPage, summary, pageSize, pageSizes, onPage, onPageSize }: ListPagerProps) {
  return (
    <Stack direction="horizontal" gap={3} align="center" justify="between" wrap="wrap" className="list-pager">
      <Text color="secondary">{`Page ${Math.min(page, lastPage)} of ${lastPage} · ${summary}`}</Text>
      <Stack direction="horizontal" gap={2} align="center">
        <Selector
          label="Rows per page"
          isLabelHidden
          value={String(pageSize)}
          hasClear={false}
          options={pageSizes.map((size) => ({ value: String(size), label: `${size} per page` }))}
          onChange={(value) => onPageSize(Number(value ?? 20))}
        />
        <Button label="Previous" variant="secondary" size="sm" isDisabled={page <= 1} onClick={() => onPage(page - 1)} />
        <Button label="Next" variant="secondary" size="sm" isDisabled={page >= lastPage} onClick={() => onPage(page + 1)} />
      </Stack>
    </Stack>
  );
}
