import * as React from 'react';
import { Animated, Easing, FlatList, Platform, type FlatListProps, type ListRenderItem } from 'react-native';
import { useMotionPreferences as useReducedMotion } from '../../hooks/useMotionPreferences';

const REVEAL_INTERVAL = 45;
const INITIAL_ANIMATED_ROWS = 10;

function ListItemEntrance({ children, animate = true, onReveal }: {
  children: React.ReactNode;
  animate?: boolean;
  onReveal?: () => number;
}) {
  const reducedMotion = useReducedMotion();
  const entrance = React.useRef({ animate, onReveal }).current;
  const progress = React.useRef(new Animated.Value(animate && !reducedMotion ? 0 : 1)).current;

  React.useEffect(() => {
    const delay = entrance.onReveal?.() ?? 0;
    if (!entrance.animate || reducedMotion) {
      progress.setValue(1);
      return;
    }
    const animation = Animated.timing(progress, {
      toValue: 1,
      duration: 260,
      delay,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
      isInteraction: false,
    });
    animation.start();
    return () => animation.stop();
  }, [entrance, progress, reducedMotion]);

  return <Animated.View style={{
    opacity: progress,
    transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) }],
  }}>{children}</Animated.View>;
}

/** Defer mounting images and rows in non-virtualized rails and short sections. */
export function ProgressiveList({ children, listKey = '', preserveOrder = false }: {
  children: React.ReactNode; listKey?: string; preserveOrder?: boolean;
}) {
  const items = React.Children.toArray(children).map((child, index) => ({
    child, key: String(React.isValidElement(child) ? child.key : index),
  }));
  const order = JSON.stringify(items.map((item) => item.key));
  const itemKeys = React.useMemo<string[]>(() => JSON.parse(order), [order]);
  const reducedMotion = useReducedMotion();
  const [reveal, setReveal] = React.useState({ key: listKey, keys: new Set(itemKeys.slice(0, 1)) });
  const visibleKeys = React.useMemo(() => {
    const retained = reveal.key === listKey ? itemKeys.filter((key) => reveal.keys.has(key)) : [];
    // Incoming Home snapshots may insert separators before already mounted sections.
    if (preserveOrder && retained.length) return new Set(itemKeys.slice(0, itemKeys.indexOf(retained.at(-1)!) + 1));
    return new Set(retained.length ? retained : itemKeys.slice(0, 1));
  }, [itemKeys, listKey, preserveOrder, reveal]);

  React.useEffect(() => {
    const pending = itemKeys.filter((key) => !visibleKeys.has(key));
    if (reducedMotion || !pending.length) return;
    const timer = setTimeout(() => {
      // Long result sets finish in small batches instead of waiting seconds per row.
      setReveal({ key: listKey, keys: new Set([...visibleKeys, ...pending.slice(0, visibleKeys.size < 12 ? 1 : 4)]) });
    }, REVEAL_INTERVAL);
    return () => clearTimeout(timer);
  }, [itemKeys, listKey, reducedMotion, visibleKeys]);

  return <>{items.filter(({ key }) => reducedMotion || visibleKeys.has(key)).map(({ child, key }) => (
    <ListItemEntrance key={`${listKey}:${key}`}>
      {child}
    </ListItemEntrance>
  ))}</>;
}

/** Stage the first viewport, then let virtualization handle the unchanged full queue. */
export function ProgressiveFlatList<Item>({ listKey = '', data, renderItem, keyExtractor, onEndReached, ListFooterComponent, ...props }:
  FlatListProps<Item> & { listKey?: string }) {
  const reducedMotion = useReducedMotion();
  const fullData = React.useMemo(() => Array.from(data || []), [data]);
  const [mount, setMount] = React.useState({ scope: listKey, count: 1 });
  const count = reducedMotion ? fullData.length : Math.min(fullData.length, mount.scope === listKey ? mount.count : 1);
  const revealing = count < fullData.length;
  React.useEffect(() => {
    if (!revealing) return;
    const timer = setTimeout(() => setMount({
      scope: listKey, count: count < INITIAL_ANIMATED_ROWS ? count + 1 : fullData.length,
    }), REVEAL_INTERVAL);
    return () => clearTimeout(timer);
  }, [count, fullData.length, listKey, revealing]);
  const mountedData = React.useMemo(() => fullData.slice(0, count), [count, fullData]);
  const revealed = React.useMemo(() => ({ scope: listKey, keys: new Set<string>(), nextStart: 0 }), [listKey]);
  const renderProgressiveItem = React.useCallback<ListRenderItem<Item>>((info) => {
    // Preserve the staged first viewport, but never allocate per-cell animations
    // when virtualization mounts rows during steady-state scrolling.
    if (info.index >= INITIAL_ANIMATED_ROWS) return renderItem?.(info) ?? null;
    const key = keyExtractor?.(info.item, info.index) ?? String(info.index);
    return <ListItemEntrance key={`${revealed.scope}:${key}`} animate={!revealed.keys.has(key)}
      onReveal={() => {
        revealed.keys.add(key);
        const now = Date.now();
        // Stagger cells mounted together, but cap the delay during fast scrolling.
        const delay = Math.min(180, Math.max(0, revealed.nextStart - now));
        revealed.nextStart = now + delay + REVEAL_INTERVAL;
        return delay;
      }}>
      {renderItem?.(info)}
    </ListItemEntrance>;
  }, [keyExtractor, renderItem, revealed]);

  return <FlatList
    initialNumToRender={reducedMotion ? 10 : 4}
    maxToRenderPerBatch={reducedMotion ? 10 : 4}
    updateCellsBatchingPeriod={REVEAL_INTERVAL}
    windowSize={5}
    {...props}
    data={mountedData}
    ListFooterComponent={revealing ? null : ListFooterComponent}
    onEndReached={revealing ? undefined : onEndReached}
    keyExtractor={keyExtractor}
    renderItem={renderProgressiveItem}
  />;
}
