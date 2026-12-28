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

import type { Token, Tokens } from 'marked';
import { tokensFor, safeLink, mathText } from './parser';
import { highlight } from './highlight';

const palette: Record<string,string> = {
  keyword:colors.primaryGlow, string:colors.success, number:colors.warning, comment:colors.textSecondary,
  name:'#f0abfc', attr:colors.info, title:colors.info, literal:colors.warning, built_in:colors.info,
};

const Highlighted = React.memo(function Highlighted({code,lang}:{code:string;lang:string}) {
  const spans=useMemo(()=>highlight(code,lang),[code,lang]);
  return <Text selectable style={styles.codeText}>
    {spans ? spans.map((span,i)=><Text key={i} style={{color:palette[span.scope || ''] || '#E9E4FF'}}>{span.text}</Text>) : code || ' '}
  </Text>;
});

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
          <Text numberOfLines={1} style={styles.codeLang}>{lang.toUpperCase()}</Text>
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
        <Highlighted code={code} lang={lang}/>
      </ScrollView>
    </View>
  );
}

const entities:Record<string,string> = {lt:'<',gt:'>',amp:'&',quot:'"',apos:"'",nbsp:'\u00a0'};
function prose(text:string) {
  return text.replace(/&([a-z]+|#x?[\da-f]+);/gi,(raw,name:string)=>{
    if (Object.hasOwn(entities,name)) return entities[name];
    const n = Number(name.slice(1).replace(/^x/i,'0x'));
    return name.startsWith('#') && n>0 && n<=0x10ffff ? String.fromCodePoint(n) : raw;
  }).replace(/\n/g,' ');
}

function inline(tokens:Token[], color:string, depth=0):React.ReactNode {
  return tokens.map((token,i)=>{
    if (depth>20) return token.raw;
    const nested = () => 'tokens' in token && token.tokens ? inline(token.tokens,color,depth+1) :
      prose('text' in token ? token.text : token.raw);
    switch (token.type) {
      case 'br': return '\n';
      case 'checkbox': return null;
      case 'codespan': return <Text key={i} style={styles.inlineCode}>{token.text}</Text>;
      case 'math': return <Text key={i} style={{fontStyle:'italic'}}>{mathText(token.text)}</Text>;
      case 'strong': return <Text key={i} style={{fontFamily:fonts.bold}}>{nested()}</Text>;
      case 'em': return <Text key={i} style={{fontStyle:'italic'}}>{nested()}</Text>;
      case 'del': return <Text key={i} style={{textDecorationLine:'line-through'}}>{nested()}</Text>;
      case 'link': case 'image': {
        const url=safeLink(token.href);
        return url ? <Text key={i} accessibilityRole="link" style={{color,textDecorationLine:'underline'}}
          onPress={()=>void Linking.openURL(url)}>{nested() || url}</Text> : nested();
      }
      default: return nested();
    }
  });
}

function blocks(tokens:Token[], color:string, depth=0): React.ReactNode {
  return tokens.map((token,i)=>{
    if (depth>12) return <Text key={i} style={styles.body}>{token.raw}</Text>;
    const text = () => 'tokens' in token && token.tokens ? inline(token.tokens,color) :
      'text' in token ? token.text : token.raw;
    switch(token.type) {
      case 'space': case 'def': case 'checkbox': return null;
      case 'hr': return <View key={i} style={styles.hr}/>;
      case 'heading': {
        const size = [0,23,20,18,16,15,14][token.depth];
        return <Text accessibilityRole="header" key={i} selectable
          style={[styles.body,{fontFamily:fonts.bold,fontSize:size,lineHeight:size+8,marginTop:i?5:0}]}>{text()}</Text>;
      }
      case 'code': return <CodeBlock key={i} code={token.text} lang={token.lang?.split(/\s+/)[0]?.slice(0,24) || 'text'}/>;
      case 'blockquote': return <View key={i} style={[styles.quote,styles.stack]}>{blocks(token.tokens ?? [],color,depth+1)}</View>;
      case 'list': {
        const list=token as Tokens.List;
        return <View key={i} style={{gap:list.loose?10:5}}>
          {list.items.map((item,j)=><View key={j} style={styles.listRow}>
            <Text style={[styles.body,{color:colors.primaryGlow}]}>{item.task ? (item.checked?'☑':'☐') :
              list.ordered ? Number(list.start)+j+'.' : '•'}</Text>
            <View style={{flex:1,minWidth:0,gap:5}}>{blocks(item.tokens,color,depth+1)}</View>
          </View>)}
        </View>;
      }
      case 'table': {
        const table=token as Tokens.Table;
        return <ScrollView key={i} horizontal nestedScrollEnabled style={{maxWidth:'100%'}}>
          <View style={styles.table}>{[table.header,...table.rows].map((row,r)=>
            <View key={r} style={styles.tableRow}>{row.map((cell,j)=>
              <View key={j} style={[styles.tableCell,r===0 && styles.tableHeadCell]}>
                <Text selectable style={[styles.body,{fontSize:13,textAlign:cell.align || 'left'},r===0 && {fontFamily:fonts.semibold}]}>
                  {inline(cell.tokens,color)}
                </Text>
              </View>)}</View>)}</View>
        </ScrollView>;
      }
      default: return <Text key={i} selectable style={styles.body}>{text() || token.raw}</Text>;
    }
  });
}

export const MarkdownRenderer = React.memo(function MarkdownRenderer({ content, linkColor }: { content: string; linkColor?: string }) {
  const tokens=useMemo(()=>tokensFor(content),[content]);
  return <View style={styles.stack}>{blocks(tokens,linkColor || colors.primaryGlow)}</View>;
});

const styles = StyleSheet.create({
  body: { color:colors.text,fontFamily:fonts.regular,fontSize:15,lineHeight:23,flexShrink:1,
    ...(Platform.OS==='web' ? {overflowWrap:'anywhere'} as object : {}) },
  stack: { minWidth:0,maxWidth:'100%',gap:10 },
  inlineCode: { fontFamily:fonts.mono,fontSize:13,color:colors.primaryGlow,backgroundColor:colors.elevated },
  codeCard: {
    minWidth:0,
    maxWidth:'100%',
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
    minHeight: 44,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderSoft,
    backgroundColor: colors.elevated,
  },
  codeDots: {
    flexShrink:1,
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
    flexShrink:1,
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
    width: 145,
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
