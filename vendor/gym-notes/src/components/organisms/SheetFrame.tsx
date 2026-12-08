import type { ComponentProps, ReactNode, RefObject } from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  Animated, Keyboard, KeyboardAvoidingView, Modal, PanResponder, Platform, ScrollView, StyleSheet, type KeyboardEvent, type LayoutChangeEvent, type GestureResponderHandlers, type ModalProps, type ScrollViewProps, View } from "react-native";
import Motion from 'react-native-reanimated';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaView, useSafeAreaInsets } from "react-native-safe-area-context";

import { LoggedPressable } from "@/components/atoms/Logged";

import { AppIcon } from "@/components/atoms/AppIcon";
import { AppText } from "@/components/atoms/AppText";
import { GlassSurface } from "@/components/atoms/GlassSurface";
import { Metrics, Radii, Spacing } from "@/constants/theme";
import { useColors } from "@/hooks/use-colors";
import { t } from "@/i18n";

const AnimatedSafeAreaView = Animated.createAnimatedComponent(SafeAreaView);

interface SheetFrameProps {
  testID?: string;
  chrome?: boolean;
  /** The cover and player surface share a single animation clock. */
  transition?: {
    surfaceStyle: ComponentProps<typeof Motion.View>['style'];
    backdropStyle: ComponentProps<typeof Motion.View>['style'];
    panHandlers: GestureResponderHandlers;
    surfaceRef: RefObject<View | null>;
    onSurfaceLayout: (event: LayoutChangeEvent) => void;
    overlay?: ReactNode;
    overlayRef?: RefObject<View | null>;
  };
  visible: boolean;
  title: string;
  onClose: () => void;
  onDismiss?: () => void;
  onShow?: ModalProps['onShow'];
  allowSwipeDismissal?: boolean;
  persistentHeaderGlass?: boolean;
  /** Optional host-provided decorative header treatment. */
  renderHeaderBackdrop?: (height: number, color: string) => ReactNode;
  /** Optional host-provided bottom fade for full-page scrollable content. */
  renderBottomBackdrop?: (color: string, safeArea: number) => ReactNode;
  bottomBackdropClearance?: number;
  dimBackdrop?: boolean;
  children: ReactNode;
  headerLeading?: ReactNode;
  headerTrailing?: ReactNode;
  hideDefaultClose?: boolean;
  centerTitle?: boolean;
  overlay?: ReactNode;
  /**
   * A sheet that stacks ON TOP of this one — the fridge behaviour: the parent
   * stays presented underneath while its child slides over it.
   *
   * It has to render *inside* this Modal's own view tree: RN presents a Modal
   * from `[self reactViewController]`, i.e. the closest view controller above
   * its host view. A sibling Modal resolves to the root VC, which is already
   * presenting this one, so UIKit refuses it and the child never appears.
   * Nested here, it resolves to this sheet's VC and stacks properly.
   */
  nested?: ReactNode;
  scroll?: boolean;
  /** Virtualized lists own scrolling, but share the page's insets and glass header. */
  renderScrollContent?: (props: ScrollViewProps) => ReactNode;
  keyboardAwareScroll?: boolean;
  contentBottomInset?: number;
  /** 'sheet' = glass bottom card (default), 'full' = native iOS page sheet. */
  size?: "sheet" | "full";
}

export function SheetFrame({
  testID = 'gym-sheet-modal',
  chrome = true,
  transition,
  visible,
  title,
  onClose,
  onDismiss,
  onShow,
  allowSwipeDismissal = true,
  persistentHeaderGlass = false,
  renderHeaderBackdrop,
  renderBottomBackdrop,
  bottomBackdropClearance = 0,
  dimBackdrop = true,
  children,
  headerLeading,
  headerTrailing,
  hideDefaultClose = false,
  centerTitle = false,
  overlay,
  nested,
  scroll = true,
  renderScrollContent,
  keyboardAwareScroll = false,
  contentBottomInset = 0,
  size = "sheet",
}: SheetFrameProps) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const isFull = size === "full";
  const [headerHeight, setHeaderHeight] = useState(0);
  const [keyboardInset, setKeyboardInset] = useState(0);
  const [scrolled, setScrolled] = useState(false);
  const [sideWidths, setSideWidths] = useState({ leading: 44, trailing: 44 });
  const dragY = useRef(new Animated.Value(0)).current;
  const sheetRef = useRef<View>(null);
  const sheetTop = useRef(0);
  const scrollY = useRef(0);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => { if (visible) { dragY.setValue(0); scrollY.current = 0; setScrolled(false); } }, [visible, dragY]);
  const drag = useMemo(() => PanResponder.create({
    onMoveShouldSetPanResponderCapture: (_, gesture) => !isFull &&
      gesture.y0 < sheetTop.current + 100 &&
      gesture.dy > 8 && gesture.dy > Math.abs(gesture.dx) * 1.4,
    onPanResponderMove: (_, gesture) => dragY.setValue(Math.max(0, gesture.dy)),
    onPanResponderRelease: (_, gesture) => {
      if (gesture.dy > 96 || (gesture.dy > 24 && gesture.vy > 0.65)) closeRef.current();
      else Animated.spring(dragY, { toValue: 0, useNativeDriver: Platform.OS !== 'web', damping: 24, stiffness: 260 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(dragY, { toValue: 0, useNativeDriver: Platform.OS !== 'web' }).start(),
  }), [dragY, isFull]);
  const scrollBottomInset = Math.max(
    contentBottomInset,
    keyboardInset > 0 ? keyboardInset + Spacing.five : 0,
  );

  useEffect(() => {
    if (!visible || !keyboardAwareScroll) {
      setKeyboardInset(0);
      return undefined;
    }

    const show = ({ endCoordinates }: KeyboardEvent) => setKeyboardInset(endCoordinates.height);
    const willShow = Keyboard.addListener("keyboardWillShow", show);
    const didShow = Keyboard.addListener("keyboardDidShow", show);
    const willHide = Keyboard.addListener("keyboardWillHide", () => setKeyboardInset(0));
    const hide = Keyboard.addListener("keyboardDidHide", () => setKeyboardInset(0));

    return () => {
      willShow.remove();
      didShow.remove();
      willHide.remove();
      hide.remove();
    };
  }, [keyboardAwareScroll, visible]);

  const handle = (
    <View style={[styles.handle, { backgroundColor: colors.border }]} />
  );

  const closeButton = (
    <LoggedPressable
      onPress={onClose}
      hitSlop={10}
      accessibilityRole="button"
      accessibilityLabel={t("common.close")}
    >
      <GlassSurface glass="regular" isInteractive style={styles.iconButton}>
        <AppIcon name="x" color={colors.textSecondary} size={18} />
      </GlassSurface>
    </LoggedPressable>
  );

  const leadingAction = headerLeading || (!hideDefaultClose ? closeButton : null);
  const trailingAction = <>{headerTrailing}{headerLeading && !hideDefaultClose ? closeButton : null}</>;
  const sideWidth = Math.max(sideWidths.leading, sideWidths.trailing, 44);
  const header = centerTitle ? (
    <View style={styles.centerHeader}>
      <View testID="sheet-header-leading" style={[styles.headerSide, { width: sideWidth }]}>
        <View style={styles.actions} onLayout={({ nativeEvent }) => {
          const width = nativeEvent.layout.width;
          setSideWidths((current) => current.leading === width ? current : { ...current, leading: width });
        }}>
          {leadingAction}
        </View>
      </View>
      <AppText variant="heading" numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.8} style={styles.centerTitle}>
        {title}
      </AppText>
      <View testID="sheet-header-trailing" style={[styles.headerSide, styles.headerSideEnd, { width: sideWidth }]}>
        <View style={styles.actions} onLayout={({ nativeEvent }) => {
          const width = nativeEvent.layout.width;
          setSideWidths((current) => current.trailing === width ? current : { ...current, trailing: width });
        }}>
          {trailingAction}
        </View>
      </View>
    </View>
  ) : (
    <View style={styles.header}>
      <AppText variant="heading">{title}</AppText>

      <View style={styles.actions}>
        {headerTrailing}
        {hideDefaultClose ? null : closeButton}
      </View>
    </View>
  );

  // Native iOS page sheet with a glass header that frosts content scrolling under it.
  if (isFull) {
    const pageScrollProps: ScrollViewProps = {
      style: styles.fill,
      contentContainerStyle: [styles.contentFull, {
        paddingTop: headerHeight + Spacing.four,
        paddingBottom: Spacing.four + insets.bottom + scrollBottomInset + (renderBottomBackdrop ? bottomBackdropClearance : 0),
      }],
      keyboardShouldPersistTaps: 'handled',
      keyboardDismissMode: 'interactive',
      automaticallyAdjustKeyboardInsets: false,
      contentInsetAdjustmentBehavior: 'never',
      automaticallyAdjustContentInsets: false,
      scrollEventThrottle: 16,
      onScroll: ({ nativeEvent }) => setScrolled(nativeEvent.contentOffset.y > 4),
    };
    const page = (
        // Not a bottom-inset SafeAreaView: that left a fixed background band
        // under the scroll. The scroll fills edge to edge and the safe area is
        // folded into the content padding, so the last card clears the home
        // indicator without a dead bar below it.
        <View style={[styles.fill, { backgroundColor: colors.background }]}>
          {renderScrollContent ? renderScrollContent(pageScrollProps) : scroll ? (
            <ScrollView
              {...pageScrollProps}
              testID="gym-sheet-scroll"
              showsVerticalScrollIndicator={false}
            >
              {children}
            </ScrollView>
          ) : (
            // Native content (a SwiftUI Form) scrolls itself and needs bounded
            // height, so fill instead of nesting it in a ScrollView. It clears
            // the floating glass header via paddingTop.
            <View testID="gym-sheet-custom-content" style={[styles.fill, chrome && styles.contentBounds, chrome && {
              paddingTop: headerHeight + Spacing.four,
              paddingHorizontal: Spacing.four,
              paddingBottom: Spacing.four + insets.bottom + scrollBottomInset,
            }]}>{children}</View>
          )}

          {chrome && (renderScrollContent || scroll) ? renderBottomBackdrop?.(colors.background, insets.bottom) : null}
          {chrome ? <View testID="gym-sheet-header"
            style={[styles.headerBar, renderHeaderBackdrop && { overflow: 'visible' }]}
            onLayout={({ nativeEvent }) =>
              setHeaderHeight(nativeEvent.layout.height)
            }
          >
            {/* Glass only once content is behind it; keep the header tintless. */}
            {renderHeaderBackdrop ? renderHeaderBackdrop(headerHeight || 72, colors.background) : scrolled || persistentHeaderGlass ? (
              <GlassSurface
                testID="gym-sheet-header-glass"
                glass="regular"
                style={[StyleSheet.absoluteFill, styles.headerGlass]}
              />
            ) : null}
            {handle}
            {header}
          </View> : null}
          {overlay}
          {nested}
        </View>
    );

    return (
      <Modal
        visible={visible}
        animationType={transition ? 'none' : 'slide'}
        presentationStyle={transition ? 'overFullScreen' : 'pageSheet'}
        transparent={Boolean(transition)}
        allowSwipeDismissal={!transition && allowSwipeDismissal}
        testID={testID}
        onRequestClose={onClose}
        onDismiss={onDismiss}
        onShow={onShow}
      >
        <GestureHandlerRootView testID="gym-sheet-gesture-root" style={styles.fill}>
        {transition ? <View style={[styles.fill, { paddingTop: insets.top + 8 }]}>
          <Motion.View pointerEvents="none" testID="player-modal-backdrop"
            style={[StyleSheet.absoluteFill, transition.backdropStyle]} />
          <Motion.View ref={transition.surfaceRef} collapsable={false} onLayout={transition.onSurfaceLayout}
            {...transition.panHandlers} testID="player-modal-surface"
            style={[styles.fill, styles.playerSurface, transition.surfaceStyle]}>{children}</Motion.View>
          <View ref={transition.overlayRef} collapsable={false} pointerEvents="none"
            testID="player-modal-artwork-layer" style={[StyleSheet.absoluteFill, { top: insets.top + 8 }]}>
            {transition.overlay}
          </View>
          {overlay}
          {nested}
        </View> : <View testID={chrome ? undefined : 'player-modal-surface'} style={styles.fill}>{page}</View>}
        </GestureHandlerRootView>
      </Modal>
    );
  }

  const content = scroll ? (
    <ScrollView
      style={[styles.sheetScroll, chrome && renderHeaderBackdrop && { marginTop: -(headerHeight || 64) }]}
      contentContainerStyle={[
        styles.content,
        chrome && renderHeaderBackdrop && { paddingTop: (headerHeight || 64) + Spacing.four },
        scrollBottomInset > 0 && { paddingBottom: scrollBottomInset },
      ]}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets={false}
      scrollEventThrottle={16}
      onScroll={({ nativeEvent }) => { scrollY.current = nativeEvent.contentOffset.y; }}
    >
      {children}
    </ScrollView>
  ) : (
    <View style={styles.content}>{children}</View>
  );

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      onRequestClose={onClose}
      onDismiss={onDismiss}
      onShow={onShow}
      testID={testID}
    >
      <GestureHandlerRootView testID="gym-sheet-gesture-root" style={styles.fill}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        style={[styles.modal, { backgroundColor: dimBackdrop ? colors.overlay : "transparent" }]}>
        <LoggedPressable
          testID="gym-sheet-backdrop"
          style={StyleSheet.absoluteFill}
          onPress={onClose}
          accessibilityRole="button"
          accessibilityLabel={`${t("common.close")} tocando fora`}
        />
        <AnimatedSafeAreaView
          style={[styles.safe, { transform: [{ translateY: dragY }] }]}
          {...drag.panHandlers}
          edges={["left", "right", "bottom"]}
          pointerEvents="box-none">
          <GlassSurface glass="regular" style={styles.sheet} testID="gym-sheet-surface">
            <View ref={sheetRef} collapsable={false} onLayout={() => sheetRef.current?.measureInWindow((_, y) => { sheetTop.current = y; })} />
            {chrome ? <View testID="gym-sheet-fitted-header" style={styles.fittedHeader}
              onLayout={({ nativeEvent }) => setHeaderHeight(nativeEvent.layout.height)}>
              {renderHeaderBackdrop?.(headerHeight || 64, colors.background)}
              {handle}{header}
            </View> : null}
            {content}
          </GlassSurface>
          {overlay}
        </AnimatedSafeAreaView>
        {nested}
      </KeyboardAvoidingView>
      </GestureHandlerRootView>
    </Modal>
  );
}

const styles = StyleSheet.create({
  playerSurface: { borderTopLeftRadius: 28, borderTopRightRadius: 28, overflow: 'hidden', minHeight: 0 },
  modal: {
    flex: 1,
    justifyContent: "flex-end",
  },
  safe: {
    // Fill the screen so the card can anchor to the bottom AND so the sheet's
    // percentage maxHeight has a definite height to resolve against. box-none in
    // the JSX lets taps on the empty area above the card fall through to the
    // backdrop that closes the sheet.
    flex: 1,
    justifyContent: "flex-end",
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.four,
  },
  // The card hugs its content (flexGrow 0) but yields (flexShrink 1) once the
  // content would push the sheet past maxHeight — that is what turns on scroll
  // instead of clipping. Only the bottom-sheet mode uses this; `size="full"`
  // has its own full-height ScrollView.
  sheetScroll: {
    flexGrow: 0,
    flexShrink: 1,
  },
  fill: {
    flex: 1,
  },
  headerBar: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.three,
    paddingBottom: Spacing.three,
    overflow: "hidden",
  },
  headerGlass: {
    backgroundColor: "transparent",
    borderWidth: 0,
  },
  fittedHeader: { position: 'relative', zIndex: 2 },
  sheet: {
    maxHeight: "88%",
    borderRadius: Radii.xl,
    paddingHorizontal: Spacing.four,
    paddingTop: Spacing.two,
    paddingBottom: Spacing.four,
    overflow: "hidden",
  },
  handle: {
    alignSelf: "center",
    width: 48,
    height: 5,
    borderRadius: Radii.pill,
    marginBottom: Spacing.three,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.three,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
  },
  iconButton: {
    width: Metrics.iconButton,
    height: Metrics.iconButton,
    borderRadius: Radii.pill,
    backgroundColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
  },
  centerHeader: {
    minHeight: Metrics.iconButton,
    flexDirection: "row",
    alignItems: "center",
  },
  centerTitle: {
    flex: 1,
    minWidth: 0,
    fontSize: 18,
    textAlign: "center",
  },
  headerSide: {
    minWidth: Metrics.iconButton,
    alignItems: "flex-start",
  },
  headerSideEnd: {
    alignItems: "flex-end",
  },
  content: {
    flexShrink: 1,
    minHeight: 0,
    paddingTop: Spacing.four,
    gap: Spacing.four,
  },
  contentFull: {
    minWidth: 0,
    paddingHorizontal: Spacing.four,
    paddingBottom: Spacing.four,
    gap: Spacing.four,
  },
  contentBounds: { minWidth: 0, overflow: 'hidden', alignItems: 'stretch' },
});
