import { useState } from 'react';
import { View } from 'react-native';
import type { TripDetails } from '@tripmate/core';
import { SlidingSegments } from '../../../components/SlidingSegments';
import { spacing } from '../../../theme/tokens';
import { PackingList } from './PackingList';
import type { PackingScope } from './packingService';

/** "Things to take": your private list, or the list the whole trip shares. */
export function PackingScreen({ details }: { details: TripDetails }) {
  const [mode, setMode] = useState<PackingScope>('personal');
  return (
    <View style={{ gap: spacing.md }}>
      <SlidingSegments<PackingScope>
        label="Packing list"
        testIDPrefix="packing-mode"
        options={[
          { value: 'personal', label: 'Mine (private)' },
          { value: 'shared', label: 'Shared' },
        ]}
        value={mode}
        onChange={setMode}
      />
      <PackingList key={mode} details={details} scope={mode} />
    </View>
  );
}
