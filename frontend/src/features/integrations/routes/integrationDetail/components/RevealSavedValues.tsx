import { createContext, useContext } from 'react';
import { Button } from '@astryxdesign/core/Button';
import { HStack } from '@astryxdesign/core/Stack';
import { Text } from '@astryxdesign/core/Text';
import { hasMaskedValues } from '../../../../../utils/credentials';

/** Set by a page whose user may see stored credentials; every use is recorded by the server. */
export const RevealCredentialsContext = createContext<(() => void) | undefined>(undefined);

/** Saved secrets arrive as stars, which the eye button on a field cannot turn into the value. */
export const RevealSavedValues = ({ values }: { values: unknown }) => {
  const reveal = useContext(RevealCredentialsContext);
  if (!hasMaskedValues(values as Parameters<typeof hasMaskedValues>[0])) return null;
  return (
    <HStack gap={3} vAlign="center" wrap="wrap">
      <Text type="supporting" color="secondary">
        {reveal ? 'Saved values are hidden.' : 'Saved values are hidden. Only a super administrator can see them.'}
      </Text>
      {reveal && <Button label="Show saved values" variant="secondary" size="sm" onClick={reveal} />}
    </HStack>
  );
};
