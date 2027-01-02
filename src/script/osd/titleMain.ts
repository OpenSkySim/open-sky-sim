/** title.js: puts the title scene up at once, while the game (bundle.js) is still loading. */

import { TITLE_END_EVENT } from './titleEnd';
import { endTitleSplash, startTitleSplash } from './titleSplash';

startTitleSplash();
document.addEventListener(TITLE_END_EVENT, endTitleSplash, { once: true });
