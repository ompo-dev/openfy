import * as React from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { COLORS, BOTTOM_NAVIGATION_HEIGHT } from '@config';
import { FADE_STOPS, horizontalFadeColors } from './HorizontalFadeScrollView';

export const HEADER_FADE_HEIGHT = 32;
// Keep the very bottom opaque, with a long transition behind the floating player.
export const BOTTOM_FADE_HEIGHT = BOTTOM_NAVIGATION_HEIGHT + 64;

export function ScreenEdgeFade({ edge, color = COLORS.PRIMARY, height = edge === 'top' ? HEADER_FADE_HEIGHT : BOTTOM_FADE_HEIGHT,
  solidHeight = edge === 'bottom' ? 56 : 0, style }: {
  edge: 'top' | 'bottom'; color?: string; height?: number; solidHeight?: number; style?: StyleProp<ViewStyle>;
}) {
  const solid = Math.max(0, Math.min(height, solidHeight));
  return <View pointerEvents="none" accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
    testID={`screen-fade-${edge}`} style={[S.edge, edge === 'top' ? S.top : S.bottom, { height }, style]}>
    {edge === 'top' && solid > 0 ? <View style={{ height: solid, backgroundColor: color }} /> : null}
    <LinearGradient pointerEvents="none" testID={`screen-fade-gradient-${edge}`}
      colors={horizontalFadeColors(color, edge === 'bottom')} locations={FADE_STOPS}
      start={{ x: 0, y: 0 }} end={{ x: 0, y: 1 }} style={{ flex: 1 }} />
    {edge === 'bottom' && solid > 0 ? <View style={{ height: solid, backgroundColor: color }} /> : null}
  </View>;
}

const S = StyleSheet.create({
  edge: { position: 'absolute', left: 0, right: 0, zIndex: 5 },
  top: { top: 0 },
  bottom: { bottom: 0 },
});
