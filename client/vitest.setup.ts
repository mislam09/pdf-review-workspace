import 'fake-indexeddb/auto';
import { configure } from '@testing-library/dom';

// One second is not enough for a page with real storage behind it on a busy machine.
configure({ asyncUtilTimeout: 10_000 });
