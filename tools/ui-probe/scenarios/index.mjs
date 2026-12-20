import a11y from './a11y.mjs';
import align from './align.mjs';
import archiving from './archiving.mjs';
import childbuttons from './childbuttons.mjs';
import deleting from './deleting.mjs';
import editing from './editing.mjs';
import helppanel from './helppanel.mjs';
import memoclick from './memoclick.mjs';
import memory from './memory.mjs';
import nesting from './nesting.mjs';
import persistence from './persistence.mjs';
import project from './project.mjs';
import readiness from './readiness.mjs';

export const SCENARIOS = [
  readiness,
  editing,
  helppanel,
  memoclick,
  childbuttons,
  nesting,
  project,
  align,
  deleting,
  archiving,
  persistence,
  a11y,
  memory,
];
