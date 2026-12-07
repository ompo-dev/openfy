import * as React from 'react';

import { Library } from '@components';

export const LibraryScreen = ({ headerInset = 0 }: { headerInset?: number }) => {
  return <Library headerInset={headerInset} />;
};
