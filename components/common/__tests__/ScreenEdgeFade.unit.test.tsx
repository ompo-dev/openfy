import * as React from 'react';
import { render } from '@testing-library/react-native';
import { processColor } from 'react-native';
import { ScreenEdgeFade, BOTTOM_FADE_HEIGHT } from '../ScreenEdgeFade';
import { FADE_STOPS, horizontalFadeColors } from '../HorizontalFadeScrollView';

it('uses the existing seven-stop surface gradient in both vertical directions without blocking touches', async () => {
  const screen = await render(<><ScreenEdgeFade edge="top" height={112} /><ScreenEdgeFade edge="bottom" /></>);
  const options = { includeHiddenElements: true };
  const top = screen.getByTestId('screen-fade-top', options);
  const bottom = screen.getByTestId('screen-fade-bottom', options);
  expect(top.props.accessibilityElementsHidden).toBe(true);
  expect(bottom.props.importantForAccessibility).toBe('no-hide-descendants');
  expect(top.props.pointerEvents).toBe('none');
  expect(bottom.props.pointerEvents).toBe('none');
  expect(top).toHaveStyle({ top: 0, height: 112 });
  expect(bottom).toHaveStyle({ bottom: 0, height: BOTTOM_FADE_HEIGHT });
  expect(screen.getByTestId('screen-fade-gradient-top', options).props.colors).toEqual(horizontalFadeColors('#121212').map(processColor));
  expect(screen.getByTestId('screen-fade-gradient-bottom', options).props.colors).toEqual(horizontalFadeColors('#121212', true).map(processColor));
  expect(screen.getByTestId('screen-fade-gradient-bottom', options).props.locations).toEqual(FADE_STOPS);
  for (const edge of ['top', 'bottom']) {
    const gradient = screen.getByTestId(`screen-fade-gradient-${edge}`, options);
    expect(gradient).toHaveStyle({ position: 'absolute', top: 0, right: 0, bottom: 0, left: 0 });
    expect(gradient.props.startPoint).toEqual([0, 0]);
    expect(gradient.props.endPoint).toEqual([0, 1]);
  }
  expect(top.children).toHaveLength(1);
  expect(bottom.children).toHaveLength(1);
});
