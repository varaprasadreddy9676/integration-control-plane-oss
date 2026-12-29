import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from '@astryxdesign/core/Button';
import { Card } from '@astryxdesign/core/Card';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Heading, Text } from '@astryxdesign/core/Text';

const ITEMS = [
  { label: 'Add alerts email', href: '/settings' },
  { label: 'Invite teammates', href: '/admin/users' },
];

/** What is left after the first integration exists. Before that the dashboard shows GettingStartedCard instead. */
export function FirstRunChecklist() {
  const [visible, setVisible] = useState(() => localStorage.getItem('show_first_run_checklist') === 'true');
  if (!visible) return null;
  return <Card>
    <VStack gap={3}>
      <HStack gap={3} vAlign="center">
        <VStack gap={1}>
          <Heading level={2}>A few next steps</Heading>
          <Text color="secondary">Your setup is complete. Continue when you’re ready.</Text>
        </VStack>
        <Button label="Dismiss checklist" variant="ghost" onClick={() => { localStorage.removeItem('show_first_run_checklist'); setVisible(false); }} />
      </HStack>
      <HStack gap={2} wrap="wrap">
        {ITEMS.map((item) => <Button key={item.href} label={item.label} variant="secondary" href={item.href} as={Link} />)}
      </HStack>
    </VStack>
  </Card>;
}
