import * as React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS, BOTTOM_NAVIGATION_HEIGHT } from '@config';
import { FADE_STOPS, horizontalFadeColors } from './HorizontalFadeScrollView';

export const HEADER_FADE_HEIGHT = 32;
// Use the whole overlay for the transition, ending opaque at the screen edge.
export const BOTTOM_FADE_HEIGHT = BOTTOM_NAVIGATION_HEIGHT + 64;

export function ScreenEdgeFade({ edge, color = COLORS.PRIMARY, height = edge === 'top' ? HEADER_FADE_HEIGHT : BOTTOM_FADE_HEIGHT,
  style, testID }: {
  edge: 'top' | 'bottom'; color?: string; height?: number; style?: StyleProp<ViewStyle>; testID?: string;
}) {
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    testID={testID ?? `screen-fade-${edge}`} style={[S.edge, edge === 'top' ? S.top : S.bottom, { height }, style]}>
    <LinearGradient pointerEvents="none" testID={`screen-fade-gradient-${edge}`}
      colors={horizontalFadeColors(color, edge === 'bottom')} locations={FADE_STOPS}
      start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }} style={S.gradient} />
  </View>;
}

const S = StyleSheet.create({
  gradient: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 },
  edge: { position: 'absolute', left: 0, right: 0, zIndex: 5 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
