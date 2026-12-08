import { View } from 'react-native';
import { spacing } from '../../../../../theme/tokens';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useMemo, useRef, useState } from 'react';
import { blankExpenseForm, canAddExpense, newExpenseId, setParticipants, tripKind, type ExpenseDraft, type TripDetails } from '@tripmate/core';
import { SlidingSegments } from '../../../../../components/SlidingSegments';
import { AppText } from '../../../../../components/AppText';
import { Banner } from '../../../../../components/Banner';
import { Button } from '../../../../../components/Button';
import { Card } from '../../../../../components/Card';
import { useUserId } from '../../../../../features/auth/AuthProvider';
import { ExpenseForm } from '../../../../../features/trips/ExpenseForm';
import { useCreateExpense, useCreatePersonalExpense, useExpenseCategories } from '../../../../../features/trips/expenseApi';
import { useTripCollaborated } from '../../../../../features/trips/budgetApi';
import { TripScope } from '../../../../../features/trips/TripScope';
import { todayIso } from '../../../../../lib/today';

/**
 * Add a shared expense. The page is only offered to people on an active trip, but that is a convenience: the database refuses the
 * expense unless the caller is an active member of an active trip, and re-checks everything else (dates, who is still on the trip).
 *
 * RETRY SAFETY: ONE expense id is made when the page opens and sent on every try. If a try fails with a connection problem the
 * expense may or may not have been saved; pressing Save again sends the same id, and the database answers "already saved" instead
 * of making a second expense.
 */
export default function NewExpenseScreen() {
  const params = useLocalSearchParams<{ tripId?: string | string[]; for?: string | string[] }>();
  const tripId = (Array.isArray(params.tripId) ? params.tripId[0] : params.tripId) ?? '';
  const forParam = (Array.isArray(params.for) ? params.for[0] : params.for) ?? '';
  return (
    <TripScope tripId={tripId} backHref={`/trips/${tripId}/expenses`} backLabel="← Back to expenses" title="Add expense">
      {(details) => <NewExpenseBody details={details} params={{ for: forParam }} />}
    </TripScope>
  );
}

function NewExpenseBody({ details, params }: { details: TripDetails; params: { for?: string } }) {
  const { trip } = details;
  const router = useRouter();
  const userId = useUserId();
  const categories = useExpenseCategories();
  const create = useCreateExpense(trip.id);
  const createPersonal = useCreatePersonalExpense(trip.id);
  const collaborated = useTripCollaborated(trip.id);
  const solo = tripKind(details, collaborated.data ?? collaborated.isError) === 'solo';
  const startsPersonal = params.for === 'me';
  const [forWho, setForWho] = useState<'trip' | 'me'>(startsPersonal ? 'me' : 'trip');
  const personal = forWho === 'me' && !solo;
  const meId = details.members.find((m) => m.userId !== null && m.userId === userId)?.id ?? null;
  const expenseId = useRef(newExpenseId());
  const initial = useMemo(() => blankExpenseForm(details, userId, todayIso()), []); // eslint-disable-line react-hooks/exhaustive-deps
  // a private expense is paid and used by the signed-in person alone
  const personalInitial = useMemo(() => (meId ? setParticipants({ ...initial, payerAmounts: { [meId]: '' } }, [meId]) : initial), [initial, meId]);
  const [error, setError] = useState<string | null>(null);
  const backToList = () => router.replace(`/trips/${trip.id}/expenses`);
  const add = canAddExpense(details, userId);

  if (!add.canAdd) {
    return (
      <Card>
        <Banner kind="info" testID="expense-new-blocked">
          {add.reason === 'archived' ? 'This trip is archived. Restore it from the trip page to add expenses.' : 'Only people on the trip can add expenses.'}
        </Banner>
        <Button testID="expense-new-blocked-back" label="Back to expenses" variant="secondary" onPress={backToList} />
      </Card>
    );
  }

  function submit(draft: ExpenseDraft) {
    setError(null);
    (personal ? createPersonal : create).mutate(
      { tripId: trip.id, expenseId: expenseId.current, draft, context: { tripStart: trip.startDate, tripEnd: trip.endDate, activeMemberIds: details.members.map((m) => m.id) } },
      {
        onSuccess: () => router.replace(`/trips/${trip.id}/expenses?notice=added`),
        onError: (e) => {
          setError(e.message);
          if (e.kind === 'taken') expenseId.current = newExpenseId(); // that id belongs to a different expense: the next try starts fresh
        },
      },
    );
  }

  return (
    <>
      {!solo && (
        <View style={{ gap: spacing.sm }}>
          <AppText variant="small" tone="secondary" style={{ fontWeight: '600' }}>
            Who is this for?
          </AppText>
          <SlidingSegments<'trip' | 'me'>
            label="Who is this expense for"
            testIDPrefix="expense-for"
            value={forWho}
            onChange={setForWho}
            options={[
              { value: 'trip', label: 'The whole trip' },
              { value: 'me', label: 'Only me (private)' },
            ]}
          />
          <AppText variant="small" tone="secondary" testID="expense-new-note">
            {personal ? 'Only you can see this. It never changes what anyone owes and never appears in the trip totals.' : 'Shared with the trip. Split between the people you choose.'}
          </AppText>
        </View>
      )}
      <ExpenseForm
        key={personal ? 'personal' : 'shared'}
        details={details}
        categories={categories.data ?? []}
        categoriesLoading={categories.isPending}
        initial={personal ? personalInitial : initial}
        personal={personal || solo}
        submitLabel={personal ? 'Save private expense' : 'Save expense'}
        busy={create.isPending || createPersonal.isPending}
        error={error}
        onSubmit={submit}
        onCancel={backToList}
      />
    </>
  );
}
