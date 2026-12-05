import { configure } from '@testing-library/dom';

// findBy… and waitFor give up after 1 s by default. The component tests'
// fakes answer at once, but a busy CI runner can still take longer than that
// to render; 5 s keeps a failure meaning "it never appeared".
configure({ asyncUtilTimeout: 5_000 });
