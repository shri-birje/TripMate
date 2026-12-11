import { useState } from 'react';
import { View } from 'react-native';
import { PACKING_TEMPLATES, getPackingTemplate, missingTemplateItems, type PackingTemplateKey } from '@tripmate/core';
import { AppText } from '../../../components/AppText';
import { Banner } from '../../../components/Banner';
import { Button } from '../../../components/Button';
import { Card } from '../../../components/Card';
import { CheckRow } from '../../../components/CheckRow';
import { spacing } from '../../../theme/tokens';
import { Chip } from './MemberPicker';
import { useApplyStarter } from './packingApi';
import { applyNotice, type PackingScope } from './packingService';

/**
 * "Add starter items": pick a template, see exactly what it would add (all ticked, untick what you do not want),
 * and nothing is added until you confirm. Items already on the list are shown as such and are never added twice.
 */
export function StarterItems({ tripId, scope, existing, onDone, onCancel }: { tripId: string; scope: PackingScope; existing: readonly { template_key: string | null }[]; onDone: (notice: string) => void; onCancel: () => void }) {
  const [templateKey, setTemplateKey] = useState<PackingTemplateKey>('general');
  const [unticked, setUnticked] = useState<Set<string>>(new Set());
  const apply = useApplyStarter(tripId, scope);
  const template = getPackingTemplate(templateKey)!;
  const missing = new Set(missingTemplateItems(template, existing).map((i) => i.key));
  const chosen = template.items.filter((i) => missing.has(i.key) && !unticked.has(i.key));

  function toggle(key: string) {
    setUnticked((s) => {
      const n = new Set(s);
      if (n.has(key)) n.delete(key);
      else n.add(key);
      return n;
    });
  }

  return (
    <Card testID="starter-panel">
      <AppText variant="heading">Add starter items</AppText>
      <AppText tone="secondary">Choose a starting list, untick anything you do not need, then add. Nothing is added until you confirm.</AppText>
      <View role="radiogroup" aria-label="Starter list" style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        {PACKING_TEMPLATES.map((t) => (
          <Chip key={t.key} testID={`starter-template-${t.key}`} label={t.label} selected={t.key === templateKey} onPress={() => { setTemplateKey(t.key); setUnticked(new Set()); apply.reset(); }} />
        ))}
      </View>
      <View testID="starter-items" style={{ gap: 0 }}>
        {template.items.map((i) => {
          const there = !missing.has(i.key);
          return (
            <CheckRow
              key={i.key}
              testID={`starter-item-${i.key}`}
              label={`${i.name}${i.quantity > 1 ? ` × ${i.quantity}` : ''}`}
              note={there ? 'Already on your list' : i.category}
              checked={!there && !unticked.has(i.key)}
              disabled={there}
              onToggle={() => toggle(i.key)}
            />
          );
        })}
      </View>
      {apply.error && <Banner kind="error" testID="starter-error">{apply.error.message}</Banner>}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: spacing.sm }}>
        <Button
          testID="starter-confirm"
          label={chosen.length === 0 ? 'Nothing to add' : `Add ${chosen.length} ${chosen.length === 1 ? 'item' : 'items'}`}
          disabled={chosen.length === 0}
          loading={apply.isPending}
          onPress={() => apply.mutate({ templateKey, selectedKeys: chosen.map((i) => i.key) }, { onSuccess: (r) => onDone(applyNotice(r)) })}
        />
        <Button testID="starter-cancel" label="Cancel" variant="secondary" onPress={onCancel} disabled={apply.isPending} />
      </View>
    </Card>
  );
}
