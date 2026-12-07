import * as React from 'react';
import { render } from '@testing-library/react-native';
import { ScreenEdgeFade, BOTTOM_FADE_HEIGHT } from '../ScreenEdgeFade';
import { FADE_STOPS, horizontalFadeColors } from '../HorizontalFadeScrollView';

it('uses the existing seven-stop surface gradient in both vertical directions without blocking touches', async () => {
  const screen = await render(<><ScreenEdgeFade edge="top" height={112} solidHeight={80} /><ScreenEdgeFade edge="bottom" /></>);
  const top = screen.getByTestId('screen-fade-top');
  const bottom = screen.getByTestId('screen-fade-bottom');
  expect(top.props.pointerEvents).toBe('none');
  expect(bottom.props.pointerEvents).toBe('none');
  expect(top).toHaveStyle({ top: 0, height: 112 });
  expect(bottom).toHaveStyle({ bottom: 0, height: BOTTOM_FADE_HEIGHT });
  expect(screen.getByTestId('screen-fade-gradient-top').props.colors).toEqual(horizontalFadeColors('#121212'));
  expect(screen.getByTestId('screen-fade-gradient-bottom').props.colors).toEqual(horizontalFadeColors('#121212', true));
  expect(screen.getByTestId('screen-fade-gradient-bottom').props.locations).toEqual(FADE_STOPS);
});
