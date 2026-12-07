import { renderToString } from 'react-dom/server';
import { App } from './App.tsx';
export { META } from './meta.ts';
export const render = (path: string) => renderToString(<App path={path} />);
