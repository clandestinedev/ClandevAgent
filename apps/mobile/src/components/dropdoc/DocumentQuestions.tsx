import React, { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';

import { AppText } from '@/components/ui/AppText';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { useI18n } from '@/i18n';
import { dropDocApi } from '@/lib/api';
import { describeError } from '@/lib/errors';
import { colors } from '@/theme';
import type { DocumentQuestion, DocumentReference, DropDocJob } from '@/types/api';

export function DocumentReferences({ references }: { references: DocumentReference[] }) {
  const { t } = useI18n();
  const [expanded, setExpanded] = useState(false);
  if (!references.length) return null;
  const listed = expanded ? references : references.slice(0, 6);
  return (
    <View style={{ gap: 5 }}>
      <AppText variant="smallMedium">{t('dropDoc.contextReferences')}</AppText>
      {listed.map(item => (
        <AppText key={item.id} variant="small" color={colors.textSecondary}>
          [{item.id}] {item.reference}
        </AppText>
      ))}
      {references.length > 6 ? (
        <Button size="sm" variant="ghost" label={t(expanded ? 'dropDoc.fewerReferences' : 'dropDoc.allReferences')}
          onPress={() => setExpanded(!expanded)} />
      ) : null}
    </View>
  );
}

export function DocumentQuestions({ job, onAnswer }: { job: DropDocJob; onAnswer: (answer: DocumentQuestion) => void }) {
  const { t } = useI18n();
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [waiting, setWaiting] = useState(false);
  const running = useRef<AbortController | null>(null);

  useEffect(() => () => running.current?.abort(), []);

  async function ask() {
    const question = value.trim();
    if (!question || running.current) return;
    const controller = new AbortController();
    running.current = controller;
    setWaiting(true);
    setError(null);
    try {
      const answer = await dropDocApi.askQuestion(job.id, question, controller.signal);
      if (!controller.signal.aborted) {
        onAnswer(answer);
        setValue('');
      }
    } catch (caught) {
      if (!controller.signal.aborted) setError(describeError(caught, t, 'dropDoc.questionFailed'));
    } finally {
      running.current = null;
      if (!controller.signal.aborted) setWaiting(false);
    }
  }

  return (
    <Card style={{ gap: 12, marginTop: 8 }} testID="dropdoc-questions">
      <AppText variant="h3">{t('dropDoc.questionsTitle')}</AppText>
      {(job.questions || []).map(item => (
        <View key={item.id} style={{ gap: 5, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: 10 }}>
          <AppText variant="bodyMedium">{item.question}</AppText>
          <AppText selectable>{item.answer}</AppText>
          {item.coverage.selected < item.coverage.total ? (
            <AppText variant="small" color={colors.textSecondary}>
              {t('dropDoc.partialContext', item.coverage)}
            </AppText>
          ) : null}
          <DocumentReferences references={item.references} />
        </View>
      ))}
      <Input label={t('dropDoc.questionLabel')} value={value} onChangeText={setValue} multiline maxLength={2000}
        editable={!waiting} error={error} testID="dropdoc-question-input" />
      <Button label={t(waiting ? 'dropDoc.questionWaiting' : 'dropDoc.questionSend')} icon="chatbubble-ellipses-outline"
        loading={waiting} disabled={!value.trim()} onPress={() => void ask()} />
    </Card>
  );
}
