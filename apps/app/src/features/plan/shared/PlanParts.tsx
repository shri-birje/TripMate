import type { ReactNode } from 'react';
import { View } from 'react-native';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Card } from '../../../components/Card';
import { spacing } from '../../../theme/tokens';

/**
 * Small shared pieces of the Plan screens (importable by Packing, Tasks and Polls too).
 *  - ArchivedNote: the read-only note for an archived trip.
 *  - EmptyCard: a calm empty state with a title, a sentence and an optional action.
 */
export function ArchivedNote({ testID = 'plan-archived' }: { testID?: string }) {
  return <Banner kind="info" testID={testID}>This trip is archived, so its plan is read-only. Restore the trip to make changes.</Banner>;
}

export function EmptyCard({ title, text, children, testID }: { title: string; text: string; children?: ReactNode; testID?: string }) {
  return (
    <Card testID={testID}>
      <View style={{ gap: spacing.xs }}>
        <AppText variant="heading">{title}</AppText>
        <AppText tone="secondary">{text}</AppText>
      </View>
      {children}
    </Card>
  );
}
