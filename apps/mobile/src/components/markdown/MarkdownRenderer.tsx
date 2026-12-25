import { Ionicons } from '@expo/vector-icons';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Linking,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import { useI18n } from '@/i18n';
import { colors, fonts, radii } from '@/theme';

type Segment =
  | { type: 'code'; lang: string; content: string }
  | { type: 'text'; content: string };

function splitSegments(markdown: string): Segment[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const out: Segment[] = [];
  let buffer: string[] = [];
  let code: string[] | null = null;
  let lang = '';

  const flushText = () => {
    if (buffer.length) {
      out.push({ type: 'text', content: buffer.join('\n') });
      buffer = [];
    }
  };

  for (const line of lines) {
    const fence = line.match(/^\s*```([\w+-]*)\s*$/);
    if (fence) {
      if (code === null) {
        flushText();
        code = [];
        lang = fence[1] || 'text';
      } else {
        out.push({ type: 'code', lang, content: code.join('\n') });
        code = null;
        lang = '';
      }
      continue;
    }
    if (code !== null) code.push(line);
    else buffer.push(line);
  }
  if (code !== null) out.push({ type: 'code', lang: lang || 'text', content: code.join('\n') });
  flushText();
  return out;
}

const INLINE_RE =
  /(\*\*[^*\n]+\*\*|__[^_\n]+__|`[^`\n]+`|\[[^\]\n]+\]\((?:https?:\/\/|mailto:)[^)\s]+\)|\*[^*\n]+\*|_[^_\n]+_|(?:https?:\/\/)[^\s<)]+)/g;

function openLink(url: string) {
  if (/^(https?:\/\/|mailto:)/i.test(url)) {
    void Linking.openURL(url).catch(() => undefined);
  }
}

function renderInline(
  text: string,
  baseStyle: object,
  keyPrefix: string,
  linkColor: string = colors.primaryGlow,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  INLINE_RE.lastIndex = 0;
  let idx = 0;
  while ((match = INLINE_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(
        <Text key={`${keyPrefix}-t${idx++}`} style={baseStyle}>
          {text.slice(lastIndex, match.index)}
        </Text>,
      );
    }
    const token = match[0];
    const key = `${keyPrefix}-m${idx++}`;
    if (token.startsWith('**') || token.startsWith('__')) {
      nodes.push(
        <Text key={key} style={[baseStyle, { fontFamily: fonts.semibold }]}>
          {token.slice(2, -2)}
        </Text>,
      );
    } else if (token.startsWith('`')) {
      nodes.push(
        <Text
          key={key}
          style={[
            baseStyle,
            {
              fontFamily: fonts.mono,
              fontSize: 12.5,
              color: colors.primaryGlow,
              backgroundColor: colors.elevated,
            },
          ]}
        >
          {` ${token.slice(1, -1)} `}
        </Text>,
      );
    } else if (token.startsWith('[')) {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      if (link) {
        nodes.push(
          <Text
            key={key}
            style={[baseStyle, { color: linkColor, textDecorationLine: 'underline' }]}
            onPress={() => openLink(link[2])}
          >
            {link[1]}
          </Text>,
        );
      }
    } else if (token.startsWith('http')) {
      nodes.push(
        <Text
          key={key}
          style={[baseStyle, { color: linkColor, textDecorationLine: 'underline' }]}
          onPress={() => openLink(token)}
        >
          {token}
        </Text>,
      );
    } else {
      nodes.push(
        <Text key={key} style={[baseStyle, { fontStyle: 'italic' }]}>
          {token.slice(1, -1)}
        </Text>,
      );
    }
    lastIndex = match.index + token.length;
  }
  if (lastIndex < text.length) {
    nodes.push(
      <Text key={`${keyPrefix}-t${idx++}`} style={baseStyle}>
        {text.slice(lastIndex)}
      </Text>,
    );
  }
  return nodes;
}

export function CodeBlock({ code, lang }: { code: string; lang: string }) {
  const { t } = useI18n();
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const copy = async () => {
    await Clipboard.setStringAsync(code);
    if (Platform.OS !== 'web') void Haptics.selectionAsync().catch(() => undefined);
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1600);
  };

  return (
    <View style={styles.codeCard}>
      <View style={styles.codeHeader}>
        <View style={styles.codeDots}>
          <View style={[styles.codeDot, { backgroundColor: colors.border }]} />
          <View style={[styles.codeDot, { backgroundColor: colors.border }]} />
          <View style={[styles.codeDot, { backgroundColor: colors.primary }]} />
          <Text style={styles.codeLang}>{lang.toUpperCase()}</Text>
        </View>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={copied ? t('common.copied') : t('common.copy')}
          onPress={copy}
          hitSlop={8}
          style={({ pressed }) => [styles.copyBtn, pressed && { opacity: 0.7 }]}
        >
          <Ionicons
            name={copied ? 'checkmark' : 'copy-outline'}
            size={14}
            color={copied ? colors.success : colors.textSecondary}
          />
          <Text style={[styles.copyText, copied && { color: colors.success }]}>
            {copied ? t('common.copied') : t('common.copy')}
          </Text>
        </Pressable>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ maxWidth: '100%' }}>
        <Text selectable style={styles.codeText}>
          {code || ' '}
        </Text>
      </ScrollView>
    </View>
  );
}

function parseTable(lines: string[]): { header: string[]; rows: string[][] } | null {
  if (lines.length < 2) return null;
  const splitRow = (line: string) =>
    line
      .trim()
      .replace(/^\|/, '')
      .replace(/\|$/, '')
      .split('|')
      .map((c) => c.trim());
  const divider = splitRow(lines[1]);
  if (!divider.length || !divider.every((cell) => /^:?-{2,}:?$/.test(cell))) return null;
  const header = splitRow(lines[0]);
  const rows = lines.slice(2).map(splitRow);
  return { header, rows };
}

function ProseBlocks({ text, segmentKey, linkColor }: { text: string; segmentKey: string; linkColor?: string }) {
  const lines = text.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;
  let blockKey = 0;
  const base = { color: colors.text, fontFamily: fonts.regular, fontSize: 14.5, lineHeight: 22 };

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }
    const key = `${segmentKey}-b${blockKey++}`;

    const heading = line.match(/^(#{1,6})\s+(.*)$/);
    if (heading) {
      const level = heading[1].length;
      const size = level === 1 ? 19 : level === 2 ? 17 : 15.5;
      blocks.push(
        <Text
          key={key}
          style={{
            color: colors.text,
            fontFamily: fonts.semibold,
            fontSize: size,
            lineHeight: size + 6,
            marginTop: blocks.length ? 6 : 1,
            marginBottom: 3,
            letterSpacing: -0.2,
          }}
        >
          {renderInline(heading[2], { fontFamily: fonts.semibold, fontSize: size, lineHeight: size + 7, color: colors.text }, key, linkColor)}
        </Text>,
      );
      i += 1;
      continue;
    }

    if (/^\s*([-*_])\1{2,}\s*$/.test(line)) {
      blocks.push(<View key={key} style={styles.hr} />);
      i += 1;
      continue;
    }

    // Table
    if (line.includes('|') && i + 1 < lines.length && /\|?\s*:?-{2,}/.test(lines[i + 1])) {
      let end = i + 2;
      while (end < lines.length && lines[end].includes('|') && lines[end].trim()) end += 1;
      const table = parseTable(lines.slice(i, end));
      if (table) {
        blocks.push(
          <ScrollView key={key} horizontal showsHorizontalScrollIndicator={false} style={{ marginVertical: 4 }}>
            <View style={styles.table}>
              <View style={styles.tableRow}>
                {table.header.map((cell, ci) => (
                  <View key={ci} style={[styles.tableCell, styles.tableHeadCell]}>
                    <Text style={[base, { fontFamily: fonts.semibold, fontSize: 12.5, lineHeight: 17 }]}>
                      {renderInline(cell, { fontFamily: fonts.semibold, fontSize: 12.5, lineHeight: 17, color: colors.text }, `${key}-h${ci}`)}
                    </Text>
                  </View>
                ))}
              </View>
              {table.rows.map((row, ri) => (
                <View key={ri} style={styles.tableRow}>
                  {table.header.map((_, ci) => (
                    <View key={ci} style={styles.tableCell}>
                      <Text style={[base, { fontSize: 13, lineHeight: 18 }]}>
                        {renderInline(row[ci] || '', { fontFamily: fonts.regular, fontSize: 12.5, lineHeight: 17, color: colors.text }, `${key}-r${ri}c${ci}`)}
                      </Text>
                    </View>
                  ))}
                </View>
              ))}
            </View>
          </ScrollView>,
        );
        i = end;
        continue;
      }
    }

    // Lists
    if (/^\s*([-*+•]|\d+[.)])\s+/.test(line)) {
      const ordered = /^\s*\d+[.)]\s+/.test(line);
      const items: string[] = [];
      while (i < lines.length) {
        const m = lines[i].match(/^\s*(?:[-*+•]|\d+[.)])\s+(.*)$/);
        if (!m) break;
        items.push(m[1]);
        i += 1;
      }
      blocks.push(
        <View key={key} style={{ gap: 4, marginVertical: 2 }}>
          {items.map((item, ii) => (
            <View key={ii} style={styles.listRow}>
              {ordered ? (
                <Text style={[base, { color: colors.primaryGlow, fontFamily: fonts.monoMedium, fontSize: 12, width: 19 }]}>
                  {ii + 1}.
                </Text>
              ) : (
                <View style={styles.bullet} />
              )}
              <Text style={[base, { flex: 1 }]}>
                {renderInline(item, base, `${key}-li${ii}`, linkColor)}
              </Text>
            </View>
          ))}
        </View>,
      );
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const quote: string[] = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        quote.push(lines[i].replace(/^\s*>\s?/, ''));
        i += 1;
      }
      blocks.push(
        <View key={key} style={styles.quote}>
          <Text style={[base, { color: colors.textSecondary }]}>
            {renderInline(quote.join('\n'), { ...base, color: colors.textSecondary }, key, linkColor)}
          </Text>
        </View>,
      );
      continue;
    }

    // Paragraph: collect until blank line or a block starter.
    const para: string[] = [line];
    i += 1;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^(#{1,6})\s+/.test(lines[i]) &&
      !/^\s*([-*+•]|\d+[.)])\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*```/.test(lines[i])
    ) {
      para.push(lines[i]);
      i += 1;
    }
    blocks.push(
      <Text key={key} style={[base, { marginVertical: 1 }]}>
        {renderInline(para.join('\n'), base, key, linkColor)}
      </Text>,
    );
  }

  const hasBlockElement = blocks.some((b) => React.isValidElement(b) && b.type !== Text);
  return <View style={{ gap: hasBlockElement ? 7 : 2 }}>{blocks}</View>;
}

export function MarkdownRenderer({ content, linkColor }: { content: string; linkColor?: string }) {
  const segments = useMemo(() => splitSegments(content), [content]);
  return (
    <View style={{ gap: 9 }}>
      {segments.map((seg, index) =>
        seg.type === 'code' ? (
          <CodeBlock key={`code-${index}`} code={seg.content} lang={seg.lang} />
        ) : (
          <ProseBlocks key={`text-${index}`} text={seg.content} segmentKey={`s${index}`} linkColor={linkColor} />
        ),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  codeCard: {
    backgroundColor: '#101017',
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.border,
    overflow: 'hidden',
  },
  codeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 10,
    height: 32,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
    backgroundColor: colors.elevated,
  },
  codeDots: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  codeDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  codeLang: {
    marginLeft: 6,
    color: colors.textSecondary,
    fontFamily: fonts.monoMedium,
    fontSize: 10,
    letterSpacing: 1.1,
  },
  copyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingLeft: 8,
  },
  copyText: {
    color: colors.textSecondary,
    fontFamily: fonts.medium,
    fontSize: 11.5,
  },
  codeText: {
    color: '#E9E4FF',
    fontFamily: fonts.mono,
    fontSize: 12,
    lineHeight: 19,
    paddingHorizontal: 11,
    paddingVertical: 9,
    minWidth: '100%',
  },
  hr: {
    height: 1,
    backgroundColor: colors.border,
    marginVertical: 6,
  },
  table: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: radii.sm,
    overflow: 'hidden',
  },
  tableRow: {
    flexDirection: 'row',
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
  },
  tableCell: {
    minWidth: 96,
    paddingHorizontal: 8,
    paddingVertical: 5,
    borderRightWidth: 1,
    borderRightColor: colors.borderSoft,
  },
  tableHeadCell: {
    backgroundColor: colors.elevated,
  },
  listRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
  },
  bullet: {
    width: 5,
    height: 5,
    borderRadius: 3,
    backgroundColor: colors.primaryGlow,
    marginTop: 8,
    marginLeft: 3,
    marginRight: 3,
  },
  quote: {
    borderLeftWidth: 2,
    borderLeftColor: colors.primary,
    paddingLeft: 9,
    paddingVertical: 1,
  },
});
