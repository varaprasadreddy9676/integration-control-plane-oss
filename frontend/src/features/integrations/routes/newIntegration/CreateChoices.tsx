import { Button } from '@astryxdesign/core/Button';
import { HStack, VStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { Link } from 'react-router-dom';
import { buildUrlWithOrgId } from '../../../../utils/navigation';

export function CreateChoices({ onEvent }: { onEvent: () => void }) {
  return (
    <VStack gap={4} className="create-choices console-margin-bottom-4">
      <HStack align="center" gap={4} wrap="wrap">
        <Text>What starts this?</Text>
        <Button size="sm" variant="primary" label="An event" aria-pressed="true" onClick={onEvent} />
        <Link to={buildUrlWithOrgId('/inbound-integrations/new?fullForm=1')}>A request from another system</Link>
        <Link to={buildUrlWithOrgId('/scheduled-jobs/new?fullForm=1')}>A schedule</Link>
      </HStack>
      <HStack gap={4} wrap="wrap">
        <Link to={buildUrlWithOrgId('/integrations/new?start=template')}>Start from a template</Link>
        <Link to={buildUrlWithOrgId('/integrations/new?start=duplicate')}>Duplicate an existing one</Link>
        <Link to={buildUrlWithOrgId('/integrations/new?guided=1')}>Guided setup</Link>
      </HStack>
      <Text color="secondary">Create saves this integration as inactive. You can test and activate it next.</Text>
    </VStack>
  );
}
