import 'fake-indexeddb/auto';
import { configure } from '@testing-library/dom';

// Finding an element by its role alone can take a second while the machine is busy.
configure({ asyncUtilTimeout: 5000 });
