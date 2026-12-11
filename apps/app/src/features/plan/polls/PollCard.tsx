import { useEffect, useRef } from 'react';
import { Animated, Easing, Pressable, View } from 'react-native';
import { canClosePoll, canVote, pollView, type PollResultRow, type TripMember } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { Icon } from '../../../components/Icon';
import { duration, useReducedMotion } from '../../../theme/motion';
import { radius, spacing } from '../../../theme/tokens';
import { useTheme } from '../../../theme/ThemeProvider';

/** A bar that grows to its percentage (no animation with reduced motion). */
function Bar({ percent, color, testID }: { percent: number; color: string; testID: string }) {
  const reduced = useReducedMotion();
  const v = useRef(new Animated.Value(reduced ? percent : 0)).current;
  useEffect(() => {
    if (reduced) {
      v.setValue(percent);
      return;
    }
    Animated.timing(v, { toValue: percent, duration: duration('tab', false) + 200, easing: Easing.out(Easing.cubic), useNativeDriver: false }).start();
  }, [percent, reduced, v]);
  const width = v.interpolate({ inputRange: [0, 100], outputRange: ['0%', '100%'], extrapolate: 'clamp' });
  return <Animated.View testID={testID} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width, backgroundColor: color }} />;
}

const dateText = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
};

interface Props {
  poll: PollResultRow;
  creatorName: string;
  me: TripMember | null;
  uid: string;
  role: 'admin' | 'member';
  archived: boolean;
  /** The option being saved for this poll, if any. */
  pendingOption: string | null;
  notice: string | null;
  closing: boolean;
  onVote: (optionId: string) => void;
  onClose: () => void;
}

export function PollCard({ poll, creatorName, me, uid, role, archived, pendingOption, notice, closing, onVote, onClose }: Props) {
  const { colors, scheme } = useTheme();
  const view = pollView(poll);
  const tied = view.options.filter((x) => x.isLeading).length > 1;
  const open = poll.status === 'open';
  const mayVote = canVote(poll, archived, me ? { user_id: me.userId, status: me.status } : null);
  const mayClose = canClosePoll(poll, archived, uid, role);
  const busy = pendingOption !== null;
  const id = poll.poll_id;
  return (
    <Card testID={`poll-card-${id}`}>
      <View style={{ gap: 2 }}>
        <AppText variant="heading" testID={`poll-question-${id}`}>{poll.question}</AppText>
        <AppText variant="small" tone="secondary" testID={`poll-meta-${id}`}>{`By ${creatorName}${dateText(poll.created_at) ? ` · ${dateText(poll.created_at)}` : ''}`}</AppText>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: spacing.sm, marginTop: spacing.xs }}>
          <View style={{ paddingHorizontal: 10, paddingVertical: 3, borderRadius: 999, backgroundColor: open ? colors.sage : colors.border }}>
            <AppText variant="eyebrow" testID={`poll-status-${id}`} style={{ color: colors.textPrimary }}>{open ? 'Open' : 'Closed'}</AppText>
          </View>
          {open && poll.my_option_id === null && mayVote ? <AppText variant="small" tone="warn">You haven't voted yet</AppText> : null}
        </View>
      </View>

      <View style={{ gap: spacing.sm }} accessibilityRole="radiogroup">
        {view.options.map((o) => {
          const tappable = open && mayVote;
          const saving = pendingOption === o.option_id;
          const content = (
            <View
              style={{
                minHeight: 48, borderRadius: radius.md, overflow: 'hidden', justifyContent: 'center',
                backgroundColor: colors.background,
                borderWidth: o.isMine ? 2 : 1, borderColor: o.isMine ? colors.primaryText : colors.border,
              }}
            >
              <Bar testID={`poll-bar-${id}-${o.option_id}`} percent={o.percent} color={o.isMine ? (scheme === 'dark' ? colors.primary : colors.sage) : colors.border} />
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 10, paddingHorizontal: spacing.sm + 4, gap: spacing.sm }}>
                {o.isMine ? <Icon name="check" color={colors.primaryText} size={18} /> : null}
                <View style={{ flex: 1, gap: 1 }}>
                  <AppText style={{ fontWeight: o.isLeading ? '700' : '500', color: colors.textPrimary }}>{o.label}</AppText>
                  {o.isMine || o.isLeading || saving ? (
                    <AppText variant="small" style={{ color: colors.textPrimary }} testID={`poll-tags-${id}-${o.option_id}`}>
                      {[saving ? 'Saving…' : null, o.isMine ? 'Your vote' : null, o.isLeading ? (tied ? (open ? 'Tied for the lead' : 'Tied') : open ? 'Leading' : 'Winner') : null].filter(Boolean).join(' · ')}
                    </AppText>
                  ) : null}
                </View>
                <View style={{ alignItems: 'flex-end' }}>
                  <AppText style={{ fontWeight: '700', color: colors.textPrimary }} testID={`poll-pct-${id}-${o.option_id}`}>{`${o.percent}%`}</AppText>
                  <AppText variant="small" style={{ color: colors.textPrimary }} testID={`poll-count-${id}-${o.option_id}`}>{`${o.votes} ${o.votes === 1 ? 'vote' : 'votes'}`}</AppText>
                </View>
              </View>
            </View>
          );
          return tappable ? (
            <Pressable
              key={o.option_id}
              testID={`poll-option-${id}-${o.option_id}`}
              accessibilityRole="radio"
              accessibilityState={{ checked: o.isMine, disabled: busy }}
              accessibilityLabel={`${o.label}${o.isMine ? ', your vote' : ''}`}
              disabled={busy}
              onPress={() => { if (!o.isMine && !busy) onVote(o.option_id); }}
            >
              {content}
            </Pressable>
          ) : (
            <View key={o.option_id} testID={`poll-result-${id}-${o.option_id}`}>{content}</View>
          );
        })}
      </View>

      <View style={{ gap: 2 }}>
        <AppText variant="small" tone="secondary" testID={`poll-total-${id}`}>{`${view.totalVotes} ${view.totalVotes === 1 ? 'vote' : 'votes'} in total`}</AppText>
        <AppText variant="small" tone="secondary" testID={`poll-participation-${id}`}>{`${poll.eligible_voted} of ${poll.eligible_voters} ${poll.eligible_voters === 1 ? 'member' : 'members'} voted`}</AppText>
      </View>

      {open && !mayVote && !archived ? <AppText variant="small" tone="secondary" testID={`poll-cannot-vote-${id}`}>Only members with an account can vote.</AppText> : null}
      {notice ? <Banner kind="info" testID={`poll-notice-${id}`}>{notice}</Banner> : null}
      {mayClose ? <Button testID={`poll-close-${id}`} label="Close poll" variant="secondary" size="sm" loading={closing} onPress={onClose} /> : null}
    </Card>
  );
}
