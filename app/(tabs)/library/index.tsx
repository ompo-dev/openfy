import * as React from 'react';
import { StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '@config';
import { ScreenEdgeFade, HEADER_FADE_HEIGHT } from '../../../components/common/ScreenEdgeFade';

import { LibraryScreen } from '@screens';
import { Header } from '@components';

export default function Library() {
  const { top } = useSafeAreaInsets();
  const [measuredHeight, setMeasuredHeight] = React.useState(0);
  const headerHeight = measuredHeight || top + 72;
  return (
    <View style={styles.screen}>
      <LibraryScreen headerInset={headerHeight} />
      <ScreenEdgeFade edge="bottom" />
      <View testID="library-fixed-header" pointerEvents="box-none" style={styles.header}
        onLayout={({ nativeEvent }) => setMeasuredHeight(nativeEvent.layout.height)}>
        <ScreenEdgeFade edge="top" height={headerHeight + HEADER_FADE_HEIGHT} solidHeight={headerHeight - 12} />
        <View style={styles.controls}><Header /></View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: COLORS.PRIMARY },
  header: { position: 'absolute', top: 0, left: 0, right: 0, zIndex: 10 },
  controls: { zIndex: 6 },
});
