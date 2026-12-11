import { useRef, useState } from 'react';
import { View, useWindowDimensions } from 'react-native';
import { myRole, type TripDetails } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { ConfirmDialog } from '../../../components/ConfirmDialog';
import { LoadState, PollSkeleton } from '../../../components/skeletons';
import { spacing } from '../../../theme/tokens';
import { useUserId } from '../../auth/AuthProvider';
import { CreatePollForm } from './CreatePollForm';
import { PollCard } from './PollCard';
import { useCastVote, useClosePoll, useCreatePoll, usePolls } from './pollsApi';
import { POLL_MESSAGES, PollsError } from './pollsService';

/** The Group polls screen body (inside TripScope). Voting is always as the signed-in person; the database decides everything else. */
export function PollsScreen({ details }: { details: TripDetails }) {
  const tripId = details.trip.id;
  const uid = useUserId() ?? '';
  const archived = details.trip.status === 'archived';
  const me = details.members.find((m) => m.userId === uid) ?? null;
  const role = myRole(details, uid) ?? 'member';
  const { width } = useWindowDimensions();
  const wide = width >= 960;

  const polls = usePolls(tripId);
  const create = useCreatePoll(tripId);
  const vote = useCastVote(tripId);
  const close = useClosePoll(tripId);

  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);
  const [pending, setPending] = useState<{ pollId: string; optionId: string } | null>(null);
  const [notices, setNotices] = useState<Record<string, string>>({});
  const [confirmId, setConfirmId] = useState<string | null>(null);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [closingId, setClosingId] = useState<string | null>(null);
  const voting = useRef(false);

  const names = new Map(details.members.filter((m) => m.userId).map((m) => [m.userId as string, m.displayName]));
  const note = (pollId: string, text: string | null) => setNotices((n) => { const { [pollId]: _x, ...rest } = n; return text ? { ...rest, [pollId]: text } : rest; });
  const errText = (e: unknown) => (e instanceof PollsError ? e.message : POLL_MESSAGES.unknown);

  const onVote = async (pollId: string, optionId: string) => {
    if (voting.current) return; // one vote at a time: no double-submit
    voting.current = true;
    setPending({ pollId, optionId });
    note(pollId, null);
    try {
      await vote.mutateAsync({ pollId, optionId });
    } catch (e) {
      note(pollId, errText(e));
    } finally {
      voting.current = false;
      setPending(null);
    }
  };

  const onConfirmClose = async () => {
    if (!confirmId || closingId) return;
    setClosingId(confirmId);
    setCloseError(null);
    try {
      await close.mutateAsync({ pollId: confirmId });
      setConfirmId(null);
    } catch (e) {
      if (e instanceof PollsError && (e.kind === 'not_found' || e.kind === 'archived')) {
        note(confirmId, e.message);
        setConfirmId(null);
      } else setCloseError(errText(e));
    } finally {
      setClosingId(null);
    }
  };

  const onCreate = async (question: string, options: string[]) => {
    setCreateError(null);
    try {
      await create.mutateAsync({ question, options });
      setCreating(false);
    } catch (e) {
      setCreateError(errText(e));
    }
  };

  const data = polls.data;
  const list = data ?? [];
  const confirmPoll = list.find((p) => p.poll_id === confirmId);

  return (
    <View style={{ gap: spacing.md }} testID="polls-screen">
      {archived ? <Banner kind="info" testID="polls-archived-note">This trip is archived, so polls are read-only. Restore the trip to create polls or vote.</Banner> : null}

      {!archived && !creating ? (
        <View style={{ flexDirection: 'row' }}>
          <Button testID="polls-create-open" label="New poll" size="sm" onPress={() => { setCreateError(null); setCreating(true); }} />
        </View>
      ) : null}
      {!archived && creating ? <CreatePollForm busy={create.isPending} error={createError} onCreate={(q, o) => void onCreate(q, o)} onCancel={() => setCreating(false)} /> : null}

      {data && polls.isError ? (
        <Banner kind="error" testID="polls-refresh-error">
          {polls.error.message}
        </Banner>
      ) : null}

      <LoadState
        pending={polls.isPending}
        error={polls.error && !data ? polls.error.message : null}
        onRetry={() => void polls.refetch()}
        retrying={polls.isFetching}
        skeleton={<PollSkeleton testID="polls-loading" />}
        testIDPrefix="polls"
        empty={
          data && data.length === 0 ? (
            <Card testID="polls-empty">
              <AppText variant="heading">No polls yet</AppText>
              <AppText tone="secondary">{archived ? 'Nobody created a poll for this trip.' : 'Ask the group a question, like where to eat or which day to leave, and everyone can vote.'}</AppText>
            </Card>
          ) : null
        }
      >
        <View testID="polls-list" style={{ gap: spacing.md, flexDirection: wide ? 'row' : 'column', flexWrap: 'wrap', alignItems: 'flex-start' }}>
          {list.map((p) => (
            <View key={p.poll_id} style={wide ? { width: '48.5%' } : { width: '100%' }}>
              <PollCard
                poll={p}
                creatorName={names.get(p.created_by) ?? 'a former member'}
                me={me}
                uid={uid}
                role={role}
                archived={archived}
                pendingOption={pending?.pollId === p.poll_id ? pending.optionId : null}
                notice={notices[p.poll_id] ?? null}
                closing={closingId === p.poll_id}
                onVote={(o) => void onVote(p.poll_id, o)}
                onClose={() => { setCloseError(null); setConfirmId(p.poll_id); }}
              />
            </View>
          ))}
        </View>
      </LoadState>

      <ConfirmDialog
        visible={confirmId !== null}
        title="Close this poll?"
        message={`Voting on "${confirmPoll?.question ?? 'this poll'}" will stop and the results will be final. A closed poll can't be reopened.`}
        confirmLabel="Close poll"
        busy={closingId !== null}
        error={closeError}
        onConfirm={() => void onConfirmClose()}
        onCancel={() => setConfirmId(null)}
      />
    </View>
  );
}
